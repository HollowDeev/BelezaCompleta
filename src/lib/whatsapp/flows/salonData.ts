/**
 * Camada de consultas e mutações reais no Supabase / R2 para os fluxos do Bot WhatsApp.
 * Todas as consultas filtram por orgId para garantir isolamento multi-tenant.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { mapAppointmentRow } from "@/lib/clientPortalLookup";
import { calculateAvailableSlots } from "@/lib/scheduling/engine";
import { getServiceBlackFridayPrice, isCampaignActive } from "@/lib/services/blackFridayPricing";
import { isR2Configured, uploadToR2 } from "@/lib/storage/r2Client";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { getBrazilDateParts, normalizeBotText } from "@/lib/whatsapp/textNormalization";
import { parseHHmmToMinutes } from "@/lib/utils";
import type { ServiceItem } from "@/types/service";
import type { BlackFridayCampaign } from "@/types/blackFriday";
import type { TriageForm, TriageQuestion } from "@/types/triage";

export interface CatalogServiceSummary {
  service: ServiceItem;
  effectivePrice: number;
  originalPrice: number;
  hasPromo: boolean;
  totalDurationMin: number;
}

export class WhatsAppSalonData {
  private static getClient(client?: SupabaseClient | null): SupabaseClient | null {
    return client !== undefined ? client : createServerSupabaseClient();
  }

  public static async getActiveBlackFridayCampaign(
    orgId: string,
    client?: SupabaseClient | null
  ): Promise<BlackFridayCampaign | null> {
    const supabase = this.getClient(client);
    if (!supabase) return null;

    const { data } = await supabase
      .from("black_friday_campaigns")
      .select("*")
      .eq("org_id", orgId)
      .eq("is_active", true)
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!data) return null;

    const campaign: BlackFridayCampaign = {
      id: data.id,
      orgId: data.org_id,
      name: data.name,
      isActive: Boolean(data.is_active),
      startsAt: data.starts_at,
      endsAt: data.ends_at,
      restrictSchedule: Boolean(data.restrict_schedule),
      restrictedDates: Array.isArray(data.restricted_dates) ? data.restricted_dates : [],
      servicesConfig: Array.isArray(data.services_config) ? data.services_config : [],
      progressiveDiscount: data.progressive_discount || undefined,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    };

    return isCampaignActive(campaign, new Date()) ? campaign : null;
  }

  public static async getActiveServices(
    orgId: string,
    client?: SupabaseClient | null
  ): Promise<{ services: CatalogServiceSummary[]; campaign: BlackFridayCampaign | null }> {
    const supabase = this.getClient(client);
    if (!supabase) return { services: [], campaign: null };

    const [servicesRes, campaign] = await Promise.all([
      supabase
        .from("services")
        .select("*, service_steps(*)")
        .eq("org_id", orgId)
        .eq("is_active", true)
        .order("title", { ascending: true }),
      this.getActiveBlackFridayCampaign(orgId, supabase),
    ]);

    const rows = servicesRes.data || [];
    const now = new Date();

    const mapped: CatalogServiceSummary[] = rows.map((row: any) => {
      const steps = Array.isArray(row.service_steps)
        ? [...row.service_steps]
            .sort((a: any, b: any) => (a.step_order ?? 0) - (b.step_order ?? 0))
            .map((st: any) => {
              const stepType = (st.step_type || st.type) === "pause" ? "pause" : "active";
              return {
                id: st.id,
                order: st.step_order ?? 0,
                title: st.title,
                type: stepType as "active" | "pause",
                durationMin: Number(st.duration_min || 30),
                maxPauseDurationMin: st.max_pause_duration_min ? Number(st.max_pause_duration_min) : undefined,
                description: st.description || undefined,
                requiresExclusiveAttention:
                  typeof st.requires_exclusive_attention === "boolean"
                    ? st.requires_exclusive_attention
                    : stepType !== "pause",
              };
            })
        : [];

      const service: ServiceItem = {
        id: row.id,
        orgId: row.org_id,
        professionalId: row.professional_id,
        title: row.title,
        slug: row.slug || String(row.id),
        category: row.category || "outros",
        description: row.description || "",
        price: Number(row.price || 0),
        promotionalPrice: row.promotional_price ? Number(row.promotional_price) : undefined,
        priceType: row.price_type || "fixed",
        requiresTriage: Boolean(row.requires_triage),
        triageFormId: row.triage_form_id || undefined,
        isActive: true,
        steps:
          steps.length > 0
            ? steps
            : [
                {
                  id: "default",
                  order: 1,
                  title: row.title,
                  type: "active",
                  durationMin: 60,
                  requiresExclusiveAttention: true,
                },
              ],
      };

      const bf = getServiceBlackFridayPrice(service, campaign, { referenceDate: now });
      const effectivePrice = bf.isPromotional
        ? bf.finalPrice
        : service.promotionalPrice && service.promotionalPrice < service.price
          ? service.promotionalPrice
          : service.price;

      const totalDurationMin = service.steps.reduce((acc, s) => acc + (s.durationMin || 0), 0) || 60;

      return {
        service,
        effectivePrice,
        originalPrice: service.price,
        hasPromo: effectivePrice < service.price,
        totalDurationMin,
      };
    });

    return { services: mapped, campaign };
  }

  /**
   * Busca aproximada/determinística de serviços por nome ou palavras-chave sem acento.
   * Ex: "mechas", "loiro", "progressiva", "botox", "corte", "escova", "ruivo", "raiz".
   */
  public static async findServicesByQuery(
    orgId: string,
    rawQuery: string,
    client?: SupabaseClient | null
  ): Promise<CatalogServiceSummary[]> {
    const normalizedQuery = normalizeBotText(rawQuery);
    if (!normalizedQuery || normalizedQuery.length < 3) return [];

    const stopWords = new Set([
      "quero",
      "queria",
      "gostaria",
      "fazer",
      "agendar",
      "marcar",
      "saber",
      "sobre",
      "quanto",
      "custa",
      "preco",
      "valor",
      "para",
      "com",
      "uma",
      "uns",
      "das",
      "dos",
      "que",
      "meu",
      "cabelo",
      "procedimento",
      "servico",
      "horario",
      "tem",
      "voce",
      "voces",
      "por",
      "favor",
      "bom",
      "boa",
      "dia",
      "tarde",
      "noite",
    ]);

    const rawTokens = normalizedQuery
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ""))
      .filter((t) => t.length >= 3 && !stopWords.has(t));

    if (rawTokens.length === 0) return [];

    // Sinônimos comuns de salão -> termo do catálogo
    const expandedTokens = new Set<string>(rawTokens);
    for (const token of rawTokens) {
      if (token.startsWith("mech") || token.startsWith("luz") || token.startsWith("descol") || token.startsWith("platin")) {
        expandedTokens.add("loiros");
        expandedTokens.add("iluminado");
      }
      if (token.startsWith("moren") || token.startsWith("ilumin")) {
        expandedTokens.add("iluminado");
      }
      if (token.startsWith("loira") || token.startsWith("loiro")) {
        expandedTokens.add("loiros");
      }
      if (token.startsWith("tint") || token.startsWith("pintar") || token.startsWith("cor") || token.startsWith("color")) {
        expandedTokens.add("coloracao");
      }
      if (token.startsWith("selag") || token.startsWith("progres") || token.startsWith("botox") || token.startsWith("alisa")) {
        expandedTokens.add("alisamento");
      }
      if (token.startsWith("cach") || token.startsWith("curv")) {
        expandedTokens.add("curvaturas");
      }
      if (token.startsWith("escov") || token.startsWith("fitag") || token.startsWith("lavar") || token.startsWith("higien")) {
        expandedTokens.add("higienizacao");
      }
      if (token.startsWith("fantas") || token.startsWith("colorid")) {
        expandedTokens.add("fantasia");
      }
      if (token.startsWith("pentea") || token.startsWith("noiv") || token.startsWith("madrin")) {
        expandedTokens.add("penteado");
      }
      if (token.startsWith("ruiv")) {
        expandedTokens.add("ruivo");
      }
      if (token.startsWith("raiz") || token.startsWith("retoq")) {
        expandedTokens.add("retoque");
      }
      if (token.startsWith("marsal") || token.startsWith("cherr") || token.startsWith("vermelh")) {
        expandedTokens.add("cherry");
        expandedTokens.add("marsala");
      }
    }

    const { services } = await this.getActiveServices(orgId, client);
    const scored = services
      .map((item) => {
        const haystack = normalizeBotText(`${item.service.title} ${item.service.category} ${item.service.description}`);
        let score = 0;
        for (const token of expandedTokens) {
          if (normalizeBotText(item.service.title).includes(token)) {
            score += 3;
          } else if (haystack.includes(token)) {
            score += 1;
          }
        }
        return { item, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);

    return scored.map((e) => e.item);
  }

  public static async getOpenAvailableDays(
    orgId: string,
    limit: number = 7,
    client?: SupabaseClient | null
  ): Promise<
    Array<{
      date: string;
      startTime: string;
      endTime: string;
      breakStart?: string;
      breakEnd?: string;
      professionalId: string;
    }>
  > {
    const supabase = this.getClient(client);
    if (!supabase) return [];

    const todayISO = getBrazilDateParts().isoDate;

    const { data } = await supabase
      .from("available_days")
      .select("date, start_time, end_time, break_start, break_end, professional_id")
      .eq("org_id", orgId)
      .eq("is_open", true)
      .gte("date", todayISO)
      .order("date", { ascending: true })
      .limit(limit);

    return (data || []).map((row: any) => ({
      date: row.date,
      startTime: row.start_time || "09:00",
      endTime: row.end_time || "18:00",
      breakStart: row.break_start || undefined,
      breakEnd: row.break_end || undefined,
      professionalId: row.professional_id,
    }));
  }

  public static async getAvailableSlotsForDate(
    params: {
      orgId: string;
      service: ServiceItem;
      date: string;
      professionalId: string;
      openTime?: string;
      closeTime?: string;
      breakStart?: string;
      breakEnd?: string;
      maxParallelInPause?: number;
      campaign?: BlackFridayCampaign | null;
    },
    client?: SupabaseClient | null
  ): Promise<string[]> {
    const supabase = this.getClient(client);
    if (!supabase) return [];

    const { data: aptRows } = await supabase
      .from("appointments")
      .select("*")
      .eq("org_id", params.orgId)
      .eq("date", params.date)
      .neq("status", "cancelled");

    const busy = (aptRows || []).map(mapAppointmentRow);

    const openMinutes = parseHHmmToMinutes(params.openTime || "09:00");
    const closeMinutes = parseHHmmToMinutes(params.closeTime || "18:00");
    const breakStartMinutes = params.breakStart ? parseHHmmToMinutes(params.breakStart) : undefined;
    const breakEndMinutes = params.breakEnd ? parseHHmmToMinutes(params.breakEnd) : undefined;
    const totalDurationMin = params.service.steps.reduce(
      (sum, s) => sum + (Number(s.durationMin) || 0),
      0
    );

    // Se o serviço for longo e não couber em nenhum turno isolado antes/depois do almoço
    // (ex: Iluminado 5h05 em dia 09:00–18:00 com almoço 12:30–13:30),
    // permite atravessar o intervalo pois na prática a profissional faz o almoço durante a pausa química.
    const morningLen = breakStartMinutes !== undefined ? breakStartMinutes - openMinutes : closeMinutes - openMinutes;
    const afternoonLen = breakEndMinutes !== undefined ? closeMinutes - breakEndMinutes : closeMinutes - openMinutes;
    const cannotFitWithoutCrossingBreak =
      breakStartMinutes !== undefined &&
      breakEndMinutes !== undefined &&
      totalDurationMin > morningLen &&
      totalDurationMin > afternoonLen &&
      totalDurationMin <= closeMinutes - openMinutes;

    const slots = calculateAvailableSlots(
      params.service,
      params.date,
      params.professionalId,
      busy,
      {
        openMinutes,
        closeMinutes,
        breakStartMinutes: cannotFitWithoutCrossingBreak ? undefined : breakStartMinutes,
        breakEndMinutes: cannotFitWithoutCrossingBreak ? undefined : breakEndMinutes,
        slotIntervalMinutes: 30,
        maxParallelInPause: params.maxParallelInPause ?? 1,
        blackFridayCampaign: params.campaign ?? null,
      }
    );

    return slots.map((s) => s.time);
  }

  /**
   * Retorna APENAS os dias abertos que realmente possuem pelo menos 1 horário livre
   * para o procedimento informado (evita prometer uma data onde o serviço não cabe).
   */
  public static async getDatesWithAvailableSlots(
    params: {
      orgId: string;
      service: ServiceItem;
      defaultProfessionalId: string;
      maxParallelInPause?: number;
      campaign?: BlackFridayCampaign | null;
      limit?: number;
    },
    client?: SupabaseClient | null
  ): Promise<Array<{ date: string; slots: string[] }>> {
    const days = await this.getOpenAvailableDays(params.orgId, params.limit || 10, client);
    if (days.length === 0) return [];

    const results = await Promise.all(
      days.map(async (d) => {
        const slots = await this.getAvailableSlotsForDate(
          {
            orgId: params.orgId,
            service: params.service,
            date: d.date,
            professionalId: d.professionalId || params.defaultProfessionalId,
            openTime: d.startTime,
            closeTime: d.endTime,
            breakStart: d.breakStart,
            breakEnd: d.breakEnd,
            maxParallelInPause: params.maxParallelInPause,
            campaign: params.campaign,
          },
          client
        );
        return { date: d.date, slots };
      })
    );

    return results.filter((r) => r.slots.length > 0).slice(0, 7);
  }

  public static async getTriageForm(
    orgId: string,
    triageFormId?: string,
    client?: SupabaseClient | null,
    serviceTitleHint?: string
  ): Promise<TriageForm | null> {
    const supabase = this.getClient(client);
    if (!supabase) return null;

    let data: any = null;

    if (triageFormId) {
      const exact = await supabase
        .from("triage_forms")
        .select("*, triage_questions(*)")
        .eq("org_id", orgId)
        .eq("id", triageFormId)
        .maybeSingle();
      data = exact.data || null;
    }

    // Fallback inteligente se o serviço apontar para um ID antigo/excluído
    if (!data) {
      const allRes = await supabase
        .from("triage_forms")
        .select("*, triage_questions(*)")
        .eq("org_id", orgId);

      const forms = allRes.data || [];
      if (forms.length === 0) return null;

      if (serviceTitleHint) {
        const hint = normalizeBotText(serviceTitleHint);
        const matched = forms.find((f: any) => {
          const ft = normalizeBotText(f.title || "");
          if (hint.includes("iluminad") || hint.includes("loir") || hint.includes("mecha")) {
            return ft.includes("clareamento");
          }
          if (hint.includes("ruiv") || hint.includes("cherry") || hint.includes("marsala")) {
            return ft === "coloracao" || ft.includes("coloracao");
          }
          if (hint.includes("fantasia") || hint.includes("colorid")) {
            return ft.includes("coloridos");
          }
          if (hint.includes("raiz") || hint.includes("retoque")) {
            return ft.includes("raiz") || ft.includes("retoque");
          }
          if (hint.includes("alis") || hint.includes("botox") || hint.includes("selag") || hint.includes("progress")) {
            return ft.includes("alisamento") || ft.includes("botox");
          }
          if (hint.includes("pentead")) {
            return ft.includes("pentead");
          }
          return false;
        });
        data = matched || forms[0];
      } else {
        data = forms[0];
      }
    }

    if (!data) return null;

    const questions: TriageQuestion[] = Array.isArray(data.triage_questions)
      ? [...data.triage_questions]
          .sort((a: any, b: any) => (a.question_order ?? 0) - (b.question_order ?? 0))
          .map((q: any, i: number) => {
            const rawOpts = q.options_json ?? q.options;
            const parsedOpts = Array.isArray(rawOpts) ? rawOpts : [];
            return {
              id: q.id,
              order: q.question_order ?? i + 1,
              title: q.title || q.label || `Pergunta ${i + 1}`,
              subtitle: q.subtitle || q.helper_text || undefined,
              educationalTip: q.educational_tip || q.helper_text || "",
              type: (q.question_type || q.type || "text") as TriageQuestion["type"],
              required: Boolean(q.required),
              allowMultiple: Boolean(q.allow_multiple),
              options:
                parsedOpts.length > 0
                  ? parsedOpts.map((opt: any, idx: number) =>
                      typeof opt === "string"
                        ? { id: `opt-${idx + 1}`, label: opt }
                        : {
                            id: opt.id || `opt-${idx + 1}`,
                            label: opt.label || String(opt),
                            description: opt.description,
                            isRiskFactor: opt.isRiskFactor,
                          }
                    )
                  : undefined,
              placeholder: q.placeholder || undefined,
            };
          })
      : [];

    return {
      id: data.id,
      orgId: data.org_id,
      title: data.title,
      description: data.description || "",
      targetServiceId: data.target_service_id || undefined,
      estimatedMinutes: Number(data.estimated_minutes || 2),
      isTemplate: Boolean(data.is_template),
      createdAt: data.created_at || new Date().toISOString(),
      questions,
    };
  }

  public static async findClientNameByPhone(
    orgId: string,
    normalizedPhone: string,
    client?: SupabaseClient | null
  ): Promise<string | null> {
    const supabase = this.getClient(client);
    if (!supabase || normalizedPhone.length < 10) return null;

    const last4 = normalizedPhone.slice(-4);
    const { data } = await supabase
      .from("salon_clients")
      .select("name, phone")
      .eq("org_id", orgId)
      .ilike("phone", `%${last4}%`)
      .limit(5);

    const matched = (data || []).find((c: any) =>
      String(c.phone || "")
        .replace(/\D/g, "")
        .endsWith(normalizedPhone.slice(-8))
    );

    return matched?.name || null;
  }

  /**
   * Busca triagens em análise (aguardando proposta) e pré-reservas pendentes do telefone da cliente.
   */
  public static async getPendingTriagesByPhone(
    orgId: string,
    normalizedPhone: string,
    client?: SupabaseClient | null
  ): Promise<{
    triages: Array<{
      id: string;
      serviceTitle: string;
      preferredDate?: string;
      preferredTimeSlot?: string;
      status: string;
      submittedAt?: string;
    }>;
    preReservations: Array<{
      id: string;
      serviceName: string;
      requestedDate?: string;
      preferredPeriod?: string;
    }>;
  }> {
    const supabase = this.getClient(client);
    if (!supabase || normalizedPhone.length < 10) {
      return { triages: [], preReservations: [] };
    }

    const last4 = normalizedPhone.slice(-4);
    const last8 = normalizedPhone.slice(-8);

    const [triageRes, preRes] = await Promise.all([
      supabase
        .from("triage_submissions")
        .select("id, service_id, client_phone, preferred_date, preferred_time_slot, status, submitted_at, services(title)")
        .eq("org_id", orgId)
        .eq("status", "pending_review")
        .ilike("client_phone", `%${last4}%`)
        .order("submitted_at", { ascending: false })
        .limit(10),
      supabase
        .from("pre_reservations")
        .select("id, service_id, client_phone, requested_date, preferred_period, status, services(title)")
        .eq("org_id", orgId)
        .eq("status", "pending")
        .ilike("client_phone", `%${last4}%`)
        .order("created_at", { ascending: false })
        .limit(10),
    ]);

    const triages = (triageRes.data || [])
      .filter((r: any) => String(r.client_phone || "").replace(/\D/g, "").endsWith(last8))
      .map((r: any) => ({
        id: String(r.id),
        serviceTitle: r.services?.title || "Avaliação Capilar",
        preferredDate: r.preferred_date || undefined,
        preferredTimeSlot: r.preferred_time_slot || undefined,
        status: String(r.status || "pending_review"),
        submittedAt: r.submitted_at || undefined,
      }));

    const preReservations = (preRes.data || [])
      .filter((r: any) => String(r.client_phone || "").replace(/\D/g, "").endsWith(last8))
      .map((r: any) => ({
        id: String(r.id),
        serviceName: r.services?.title || "Atendimento",
        requestedDate: r.requested_date || undefined,
        preferredPeriod: r.preferred_period || undefined,
      }));

    return { triages, preReservations };
  }

  public static async confirmAppointmentByClient(
    orgId: string,
    appointmentId: string,
    dispatchKey?: string,
    client?: SupabaseClient | null
  ): Promise<boolean> {
    const supabase = this.getClient(client);
    if (!supabase) return true;

    const nowIso = new Date().toISOString();
    const { error } = await supabase
      .from("appointments")
      .update({
        status: "confirmed",
        client_confirmed_at: nowIso,
        client_confirmation_source: "whatsapp_bot",
      })
      .eq("id", appointmentId)
      .eq("org_id", orgId);

    if (dispatchKey) {
      await supabase
        .from("whatsapp_notification_dispatches")
        .update({
          confirmed_at: nowIso,
          confirmation_source: "whatsapp_bot",
        })
        .eq("dispatch_key", dispatchKey)
        .then(() => null, () => null);
    }

    return !error;
  }

  public static async cancelAppointmentByClient(
    orgId: string,
    appointmentId: string,
    noteSuffix: string,
    client?: SupabaseClient | null
  ): Promise<boolean> {
    const supabase = this.getClient(client);
    if (!supabase) return true;

    const { data: existing } = await supabase
      .from("appointments")
      .select("notes")
      .eq("id", appointmentId)
      .eq("org_id", orgId)
      .maybeSingle();

    const updatedNotes = existing?.notes ? `${existing.notes}\n${noteSuffix}` : noteSuffix;

    const { error } = await supabase
      .from("appointments")
      .update({
        status: "cancelled",
        notes: updatedNotes,
      })
      .eq("id", appointmentId)
      .eq("org_id", orgId);

    return !error;
  }

  public static async uploadWhatsAppPhotoToR2(
    instanceName: string,
    rawMessagePayload: Record<string, any>
  ): Promise<string | null> {
    if (!isR2Configured) return null;
    try {
      const downloaded = await EvolutionWhatsAppService.downloadMediaBase64(
        rawMessagePayload,
        instanceName
      );
      if (!downloaded.success || !downloaded.base64) return null;

      const cleanBase64 = downloaded.base64.replace(/^data:[^;]+;base64,/, "");
      const buffer = Buffer.from(cleanBase64, "base64");
      const mimetype = downloaded.mimetype || "image/jpeg";
      const ext = mimetype.includes("png") ? "png" : mimetype.includes("webp") ? "webp" : "jpg";
      const result = await uploadToR2(buffer, `whatsapp-${Date.now()}.${ext}`, mimetype, "triages");
      return result.url;
    } catch (err) {
      console.warn("[WhatsAppSalonData] Falha ao subir foto do WhatsApp para R2:", err);
      return null;
    }
  }
}
