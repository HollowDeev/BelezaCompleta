import { supabase, isSupabaseConfigured } from "./client";
import { SalonOrganization, UserProfile, DashboardMode } from "@/types/salon";
import { ServiceItem } from "@/types/service";
import { TriageForm, TriageSubmission } from "@/types/triage";
import { LuxuryProposal, ProposalTemplate } from "@/types/proposal";
import { Appointment, AppointmentProcedureItem } from "@/types/appointment";
import { SalonClient } from "@/types/client";
import { BlackFridayCampaign, BlackFridayServiceConfig, ProgressiveDiscountConfig } from "@/types/blackFriday";
import { SalonStore } from "@/lib/storage/localStore";
import { isPlaceholderBrazilianPhone, isValidBrazilianPhone, normalizeBrazilianPhone, phonesMatch } from "@/lib/phone";
import {
  AvailableDay,
  PreReservation,
  AvailabilityTemplate,
  DayAvailabilityConfig,
  PreferredPeriod,
  PreReservationStatus,
} from "@/types/availability";
import { broadcastSync } from "@/lib/sync/syncBus";


// Utilitários de Resolução de UUID para integridade com PostgreSQL
export const isUuid = (str?: string | null): boolean =>
  str ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str) : false;

export const DEFAULT_ORG_ID = "11111111-1111-4111-8111-111111111111";
export const DEFAULT_GLEICY_ID = "58f26242-1e53-432e-b924-dea25ee2068a";
export const DEFAULT_DEBORA_ID = "c88c989f-6f6d-421e-95ca-4992eaeb7ea3";
export const DEFAULT_TRIAGE_FORM_ID = "33333333-3333-4333-8333-333333333331";
export const DEFAULT_SERVICE_ID = "22222222-2222-4222-8222-222222222221";

export function resolveValidUuid(
  id?: string | null,
  fallback?: string | null
): string | null {
  if (isUuid(id)) return id!;
  if (id === "org-gleicy-ronha") return DEFAULT_ORG_ID;
  if (id === "user-gleicy-ronha") return DEFAULT_GLEICY_ID;
  if (id === "user-debora-stylist") return DEFAULT_DEBORA_ID;
  if (id === "form-triage-iluminado") return DEFAULT_TRIAGE_FORM_ID;
  if (id === "srv-custom") return DEFAULT_SERVICE_ID;
  if (fallback && isUuid(fallback)) return fallback;
  return null;
}

export class SupabaseDataService {
  // 1. Organização
  static async getOrganization(): Promise<SalonOrganization> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getOrganization();
    }
    try {
      const { data, error } = await supabase
        .from("organizations")
        .select("*")
        .limit(1)
        .single();

      if (error || !data) return SalonStore.getOrganization();

      return {
        id: data.id,
        name: data.name,
        slug: data.slug,
        tagline: data.tagline,
        phone: data.phone,
        address: data.address,
        city: data.city,
        state: data.state,
        logoUrl: data.logo_url,
        theme: data.theme || { primaryColor: "#54352a", accentColor: "#c59b27" },
        settings: data.settings || {
          isSharedMode: true,
          allowSelfRegistration: false,
          requireTriageApprovalHours: 48,
          pixDiscountPercent: 5,
          maxParallelInPause: 1,
        },
        createdAt: data.created_at,
      };
    } catch (err) {
      console.error("Error fetching organization from Supabase", err);
      return SalonStore.getOrganization();
    }
  }

  static async updateOrganization(
    org: Partial<SalonOrganization>
  ): Promise<SalonOrganization> {
    SalonStore.updateOrganization(org);
    if (!isSupabaseConfigured || !supabase) return SalonStore.getOrganization();

    try {
      const current = await this.getOrganization();
      const payload: Record<string, unknown> = {
        name: org.name ?? current.name,
        slug: org.slug ?? current.slug,
        tagline: org.tagline ?? current.tagline,
        phone: org.phone ?? current.phone,
        address: org.address ?? current.address,
        city: org.city ?? current.city,
        state: org.state ?? current.state,
        settings: { ...current.settings, ...(org.settings || {}) },
        theme: org.theme ?? current.theme,
      };

      await supabase
        .from("organizations")
        .update(payload)
        .eq("id", current.id);

      return { ...current, ...org } as SalonOrganization;
    } catch (err) {
      console.error("Error updating organization in Supabase", err);
      return SalonStore.getOrganization();
    }
  }

  // 2. Perfis
  static async getProfiles(): Promise<UserProfile[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getProfiles();
    }
    try {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .order("name", { ascending: true });

      if (error || !data || data.length === 0) {
        return SalonStore.getProfiles();
      }

      return data.map((p: any) => ({
        id: p.id,
        orgId: p.org_id,
        name: p.name,
        email: p.email,
        phone: p.phone,
        role: p.role,
        specialty: p.specialty,
        bio: p.bio,
        avatarUrl: p.avatar_url,
        dashboardMode: (p.dashboard_mode as DashboardMode) || "intermediary",
        isActive: p.is_active,
        commissionRate: Number(p.commission_rate || 0),
      }));
    } catch (err) {
      console.error("Error fetching profiles from Supabase", err);
      return SalonStore.getProfiles();
    }
  }

  static async updateCurrentUserDashboardMode(
    userId: string,
    mode: DashboardMode
  ): Promise<void> {
    SalonStore.updateCurrentUserDashboardMode(mode);
    if (!isSupabaseConfigured || !supabase) return;

    try {
      await supabase
        .from("profiles")
        .update({ dashboard_mode: mode })
        .eq("id", userId);
    } catch (err) {
      console.error("Error updating dashboard mode", err);
    }
  }

  static async updateUserProfile(
    userId: string,
    updates: Partial<UserProfile>
  ): Promise<void> {
    SalonStore.updateUserProfile(userId, updates);
    if (!isSupabaseConfigured || !supabase) return;

    try {
      const payload: Record<string, unknown> = {};
      if (updates.name !== undefined) payload.name = updates.name;
      if (updates.phone !== undefined) payload.phone = updates.phone;
      if (updates.specialty !== undefined) payload.specialty = updates.specialty;
      if (updates.bio !== undefined) payload.bio = updates.bio;
      if (updates.dashboardMode !== undefined) payload.dashboard_mode = updates.dashboardMode;
      if (updates.commissionRate !== undefined) payload.commission_rate = updates.commissionRate;

      await supabase
        .from("profiles")
        .update(payload)
        .eq("id", userId);
    } catch (err) {
      console.error("Error updating user profile in Supabase", err);
    }
  }

  static async updateUserPassword(
    newPassword: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!isSupabaseConfigured || !supabase) {
      return { success: true };
    }
    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        return { success: false, error: error.message };
      }
      return { success: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erro desconhecido ao alterar senha";
      return { success: false, error: msg };
    }
  }

  // 3. Serviços
  static async getServices(): Promise<ServiceItem[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getServices();
    }
    try {
      const { data, error } = await supabase
        .from("services")
        .select("*, service_steps(*)")
        .order("title", { ascending: true });

      if (error) {
        console.error("Error fetching services from Supabase", error);
        return SalonStore.getServices();
      }

      if (!data) return [];

      return data.map((s: any) => ({
        id: s.id,
        orgId: s.org_id,
        professionalId: s.professional_id,
        title: s.title,
        slug: s.slug,
        category: s.category,
        description: s.description || "",
        price: Number(s.price),
        promotionalPrice: s.promotional_price ? Number(s.promotional_price) : undefined,
        priceType: (s.price_type as "fixed" | "starting_at") || "fixed",
        maxPrice: s.max_price != null ? Number(s.max_price) : undefined,
        imageUrl: s.image_url,
        requiresTriage: s.requires_triage,
        triageFormId: s.triage_form_id,
        isActive: s.is_active,
        steps: (s.service_steps || [])
          .sort((a: { step_order: number }, b: { step_order: number }) => a.step_order - b.step_order)
          .map((st: {
            id: string;
            step_order: number;
            title: string;
            step_type: string;
            duration_min: number;
            max_pause_duration_min?: number;
            requires_exclusive_attention: boolean;
          }) => ({
            id: st.id,
            order: st.step_order,
            title: st.title,
            type: st.step_type as "active" | "pause",
            durationMin: st.duration_min,
            maxPauseDurationMin: st.max_pause_duration_min,
            requiresExclusiveAttention: st.requires_exclusive_attention,
          })),
      }));
    } catch (err) {
      console.error("Error fetching services from Supabase", err);
      return SalonStore.getServices();
    }
  }

  static async saveService(service: ServiceItem): Promise<ServiceItem> {
    SalonStore.saveService(service);
    if (!isSupabaseConfigured || !supabase) return service;

    try {
      // 1. Organização (UUID obrigatório)
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {
        console.warn("Could not fetch org from supabase, using fallback uuid", e);
      }

      // 2. Profissional (UUID válido referenciando profiles(id))
      let professionalId = resolveValidUuid(service.professionalId);
      if (!professionalId) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user?.id && isUuid(sessionData.session.user.id)) {
          professionalId = sessionData.session.user.id;
        } else {
          professionalId = DEFAULT_GLEICY_ID;
        }
      }

      // 3. Formulário de Triagem (UUID ou null)
      const triageFormId = service.requiresTriage
        ? resolveValidUuid(service.triageFormId, DEFAULT_TRIAGE_FORM_ID)
        : null;

      // 4. Slug seguro
      const slug =
        service.slug ||
        service.title
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)+/g, "");

      const payload: Record<string, unknown> = {
        org_id: orgId,
        professional_id: professionalId,
        title: service.title.trim(),
        slug,
        category: service.category || "outros",
        description: service.description || "",
        price: Number(service.price) || 0,
        promotional_price: service.promotionalPrice ? Number(service.promotionalPrice) : null,
        price_type: service.priceType || "fixed",
        max_price:
          service.priceType === "starting_at" && service.maxPrice != null
            ? Number(service.maxPrice)
            : null,
        image_url: service.imageUrl || null,
        requires_triage: Boolean(service.requiresTriage),
        triage_form_id: triageFormId,
        is_active: service.isActive ?? true,
      };

      if (isUuid(service.id)) {
        payload.id = service.id;
      }

      const { data, error } = await supabase
        .from("services")
        .upsert(payload)
        .select()
        .single();

      if (error) {
        console.error("Supabase upsert service error:", error);
        throw new Error(error.message || "Erro ao salvar serviço no banco de dados.");
      }

      if (data && service.steps && service.steps.length > 0) {
        await supabase.from("service_steps").delete().eq("service_id", data.id);
        const stepsPayload = service.steps.map((st, idx) => ({
          service_id: data.id,
          step_order: idx + 1,
          title: st.title,
          step_type: st.type,
          duration_min: Number(st.durationMin) || 15,
          max_pause_duration_min:
            st.type === "pause" && st.maxPauseDurationMin
              ? Number(st.maxPauseDurationMin)
              : null,
          requires_exclusive_attention: Boolean(st.requiresExclusiveAttention),
        }));
        const { error: stepsErr } = await supabase.from("service_steps").insert(stepsPayload);
        if (stepsErr) {
          console.error("Supabase insert service_steps error:", stepsErr);
          throw new Error(stepsErr.message || "Erro ao salvar etapas do serviço.");
        }
      }

      // Sincroniza o id real retornado pelo Supabase no localStorage
      const updatedService: ServiceItem = {
        ...service,
        id: data.id,
        orgId,
        professionalId: professionalId || service.professionalId,
        triageFormId: triageFormId || undefined,
        priceType: (data.price_type as "fixed" | "starting_at") || service.priceType || "fixed",
        maxPrice: data.max_price != null ? Number(data.max_price) : service.maxPrice,
      };
      SalonStore.saveService(updatedService);

      return updatedService;
    } catch (err) {
      console.error("Error saving service in Supabase", err);
      throw err;
    }
  }

  static async deleteService(serviceId: string): Promise<void> {
    SalonStore.deleteService(serviceId);
    if (!isSupabaseConfigured || !supabase) return;
    try {
      if (isUuid(serviceId)) {
        // Remove etapas vinculadas primeiro
        await supabase.from("service_steps").delete().eq("service_id", serviceId);

        // Desvincula de agendamentos e triagens existentes para não violar foreign key
        await supabase.from("appointments").update({ service_id: null }).eq("service_id", serviceId);
        await supabase.from("triage_submissions").update({ service_id: null }).eq("service_id", serviceId);

        const { error } = await supabase.from("services").delete().eq("id", serviceId);
        if (error) {
          console.error("Supabase delete service error:", error);
          throw new Error(error.message || "Erro ao excluir serviço do banco de dados.");
        }
      }
    } catch (err) {
      console.error("Error deleting service in Supabase", err);
      throw err;
    }
  }

  // 4. Triagens
  static async getTriageForms(): Promise<TriageForm[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getTriageForms();
    }
    try {
      const { data, error } = await supabase
        .from("triage_forms")
        .select("*, triage_questions(*)")
        .order("created_at", { ascending: true });

      if (error || !data || data.length === 0) {
        return SalonStore.getTriageForms();
      }

      return data.map((f: any) => ({
        id: f.id,
        orgId: f.org_id,
        title: f.title,
        description: f.description || "",
        targetServiceId: f.target_service_id,
        estimatedMinutes: f.estimated_minutes || 3,
        isTemplate: f.is_template,
        createdAt: f.created_at,
        questions: (f.triage_questions || [])
          .sort((a: { question_order: number }, b: { question_order: number }) => a.question_order - b.question_order)
          .map((q: {
            id: string;
            question_order: number;
            title: string;
            subtitle?: string;
            educational_tip?: string;
            question_type: string;
            options_json?: unknown;
            allow_multiple?: boolean;
            required?: boolean;
          }) => ({
            id: q.id,
            order: q.question_order,
            title: q.title,
            subtitle: q.subtitle,
            educationalTip: q.educational_tip || "",
            type: q.question_type as any,
            options: (q.options_json as any) || [],
            allowMultiple: q.allow_multiple,
            required: q.required ?? true,
          })),
      }));
    } catch (err) {
      console.error("Error fetching triage forms from Supabase", err);
      return SalonStore.getTriageForms();
    }
  }

  static async saveTriageForm(form: TriageForm): Promise<TriageForm> {
    SalonStore.saveTriageForm(form);
    if (!isSupabaseConfigured || !supabase) return form;

    try {
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {}

      const payload: Record<string, unknown> = {
        org_id: orgId,
        title: form.title.trim(),
        description: form.description || "",
        target_service_id: resolveValidUuid(form.targetServiceId),
        estimated_minutes: Number(form.estimatedMinutes) || 3,
        is_template: Boolean(form.isTemplate),
      };

      if (isUuid(form.id)) {
        payload.id = form.id;
      }

      const { data, error } = await supabase
        .from("triage_forms")
        .upsert(payload)
        .select()
        .single();

      if (error) {
        console.error("Supabase upsert triage_form error:", error);
        throw new Error(error.message || "Erro ao salvar modelo de triagem no banco de dados.");
      }

      if (data && form.questions && form.questions.length > 0) {
        await supabase.from("triage_questions").delete().eq("form_id", data.id);
        const questionsPayload = form.questions.map((q, idx) => ({
          form_id: data.id,
          question_order: idx + 1,
          title: q.title,
          subtitle: q.subtitle || null,
          educational_tip: q.educationalTip || null,
          question_type: q.type,
          options_json: q.options || [],
          allow_multiple: Boolean(q.allowMultiple),
          required: q.required ?? true,
        }));
        const { error: qErr } = await supabase.from("triage_questions").insert(questionsPayload);
        if (qErr) {
          console.error("Supabase insert triage_questions error:", qErr);
          throw new Error(qErr.message || "Erro ao salvar perguntas da triagem.");
        }
      }

      const updatedForm: TriageForm = {
        ...form,
        id: data.id,
        orgId,
      };
      SalonStore.saveTriageForm(updatedForm);
      return updatedForm;
    } catch (err) {
      console.error("Error saving triage form in Supabase", err);
      throw err;
    }
  }

  static async deleteTriageForm(formId: string): Promise<void> {
    SalonStore.deleteTriageForm(formId);
    if (!isSupabaseConfigured || !supabase) return;
    try {
      if (isUuid(formId)) {
        const { error } = await supabase.from("triage_forms").delete().eq("id", formId);
        if (error) {
          console.error("Supabase delete triage_form error:", error);
          throw new Error(error.message || "Erro ao excluir formulário do banco de dados.");
        }
      }
    } catch (err) {
      console.error("Error deleting triage form in Supabase", err);
      throw err;
    }
  }

  // 5. Submissões de Triagem
  static async getTriageSubmissions(): Promise<TriageSubmission[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getTriageSubmissions();
    }
    try {
      const { data, error } = await supabase
        .from("triage_submissions")
        .select("*, services(title)")
        .order("submitted_at", { ascending: false });

      if (error) {
        console.error("Error fetching triage submissions from Supabase", error);
        return SalonStore.getTriageSubmissions();
      }

      if (!data) return [];

      return data.map((s: any) => ({
        id: s.id,
        orgId: s.org_id,
        formId: s.form_id,
        serviceId: s.service_id,
        serviceTitle: s.services?.title || "Transformação Personalizada",
        clientName: s.client_name,
        clientPhone: s.client_phone,
        clientEmail: s.client_email,
        preferredDate: s.preferred_date,
        preferredTimeSlot: s.preferred_time_slot,
        answers: Array.isArray(s.answers) ? s.answers : [],
        photos: (s.photos && typeof s.photos === "object") ? s.photos : {},
        status: s.status,
        submittedAt: s.submitted_at,
        reviewedAt: s.reviewed_at,
        proposalId: s.proposal_id,
      }));
    } catch (err) {
      console.error("Error fetching triage submissions from Supabase", err);
      return SalonStore.getTriageSubmissions();
    }
  }

  static async saveTriageSubmission(sub: TriageSubmission): Promise<TriageSubmission> {
    SalonStore.saveTriageSubmission(sub);
    if (!isSupabaseConfigured || !supabase) return sub;

    try {
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {}

      if (sub.photos && typeof sub.photos === "object") {
        for (const [key, val] of Object.entries(sub.photos)) {
          if (typeof val === "string" && val.startsWith("data:image/")) {
            console.warn(
              `[Supabase Egress Alert] Foto "${key}" salva como Base64 (${Math.round(val.length / 1024)} KB). Certifique-se de configurar as variáveis CLOUDFLARE_R2_* na Vercel para evitar consumo de egress no Supabase.`
            );
          }
        }
      }

      const payload: Record<string, unknown> = {
        org_id: orgId,
        form_id: resolveValidUuid(sub.formId, DEFAULT_TRIAGE_FORM_ID) || DEFAULT_TRIAGE_FORM_ID,
        service_id: resolveValidUuid(sub.serviceId),
        client_name: sub.clientName,
        client_phone: sub.clientPhone,
        client_email: sub.clientEmail || null,
        preferred_date: sub.preferredDate || null,
        preferred_time_slot: sub.preferredTimeSlot ? sub.preferredTimeSlot.slice(0, 30) : null,
        answers: sub.answers,
        photos: sub.photos || {},
        status: sub.status,
        proposal_id: resolveValidUuid(sub.proposalId),
      };

      if (isUuid(sub.id)) {
        payload.id = sub.id;
      }

      const { data, error } = await supabase
        .from("triage_submissions")
        .upsert(payload)
        .select()
        .single();

      if (error) {
        console.error("Supabase upsert triage_submissions error:", {
          message: error.message,
          code: error.code,
          details: error.details,
          hint: error.hint,
        });
        throw new Error(error.message || "Erro ao salvar submissão de triagem.");
      }

      const savedResult = data ? { ...sub, id: data.id } : sub;
      SalonStore.saveTriageSubmission(savedResult);

      // Auto-cadastra/atualiza cliente no CRM de clientes
      if (normalizeBrazilianPhone(savedResult.clientPhone).length >= 10 && savedResult.clientName) {
        this.saveClient({
          id: `cli-${Date.now()}`,
          orgId: savedResult.orgId || DEFAULT_ORG_ID,
          name: savedResult.clientName.trim(),
          phone: savedResult.clientPhone.trim(),
          email: savedResult.clientEmail?.trim(),
          createdAt: savedResult.submittedAt || new Date().toISOString(),
          lastServiceTitle: savedResult.serviceTitle,
        }).catch((e) => console.warn("Auto-register client from triage error:", e));
      }

      broadcastSync("triage_saved", savedResult.id);
      return savedResult;
    } catch (err) {
      console.error("Error saving triage submission in Supabase", err);
      return sub;
    }
  }

  static async deleteTriageSubmission(id: string): Promise<void> {
    SalonStore.deleteTriageSubmission(id);
    if (!isSupabaseConfigured || !supabase) return;
    try {
      if (isUuid(id)) {
        await supabase.from("triage_submissions").delete().eq("id", id);
      }
      broadcastSync("triage_saved", id);
    } catch (err) {
      console.error("Error deleting triage submission in Supabase", err);
      throw err;
    }
  }

  static async approveTriageDirectly(
    submissionId: string
  ): Promise<{ submission: TriageSubmission; appointment?: Appointment } | null> {
    const result = SalonStore.approveTriageDirectly(submissionId);
    if (!isSupabaseConfigured || !supabase) {
      broadcastSync("triage_approved", submissionId);
      return result;
    }
    try {
      await supabase
        .from("triage_submissions")
        .update({ status: "approved" })
        .eq("id", submissionId);
      broadcastSync("triage_approved", submissionId);
    } catch (e) {
      console.warn("Error approving triage directly in Supabase", e);
    }
    return result;
  }

  // Helper para mapear propostas do Supabase e desempacotar metadados de agendamento
  private static mapProposal(p: any): LuxuryProposal {
    let schedulingDetails = p.scheduling_details;
    let items = p.items || [];
    if (Array.isArray(items)) {
      const envelope = items.find(
        (it: any) => it && (it.__isSchedulingEnvelope || it.id === "__scheduling_envelope__")
      );
      if (envelope) {
        if (!schedulingDetails) {
          schedulingDetails = envelope.schedulingDetails;
        }
        items = items.filter(
          (it: any) => !(it.__isSchedulingEnvelope || it.id === "__scheduling_envelope__")
        );
      }
    }

    return {
      id: p.id,
      orgId: p.org_id,
      professionalId: p.professional_id,
      appointmentId: p.appointment_id,
      triageSubmissionId: p.triage_submission_id,
      templateId: p.template_id,
      clientName: p.client_name,
      clientPhone: p.client_phone,
      clientEmail: p.client_email,
      title: p.title,
      subtitle: p.subtitle,
      projectOverview: p.project_overview,
      desiredResults: p.desired_results || [],
      chosenTechnique: p.chosen_technique,
      maintenanceGuidance: p.maintenance_guidance,
      includedItems: p.included_items || [],
      differentials: p.differentials || [],
      technicalCommitment: p.technical_commitment,
      items: items,
      totalOriginal: Number(p.total_original),
      totalWithDiscount: Number(p.total_with_discount),
      pixDiscountPercent: Number(p.pix_discount_percent || 5),
      pixTotal: Number(p.pix_total),
      creditCardTerms: "Valor integral, sujeito às condições de parcelamento.",
      schedulingDetails: schedulingDetails || undefined,
      status: p.status,
      expiresAt: p.expires_at,
      createdAt: p.created_at,
      approvedAt: p.approved_at,
      first_viewed_at: p.first_viewed_at || p.firstViewedAt,
      firstViewedAt: p.first_viewed_at || p.firstViewedAt,
    };
  }

  // 6. Propostas
  static async getProposals(): Promise<LuxuryProposal[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getProposals();
    }
    try {
      const { data, error } = await supabase
        .from("proposals")
        .select("*")
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Error fetching proposals from Supabase", error);
        return SalonStore.getProposals();
      }

      if (!data) return [];
      return data.map((p: any) => this.mapProposal(p));
    } catch (err) {
      console.error("Error fetching proposals from Supabase", err);
      return SalonStore.getProposals();
    }
  }

  static async getProposalById(id: string): Promise<LuxuryProposal | undefined> {
    if (isSupabaseConfigured && supabase && isUuid(id)) {
      try {
        const { data, error } = await supabase
          .from("proposals")
          .select("*")
          .eq("id", id)
          .single();

        if (data && !error) {
          return this.mapProposal(data);
        }
      } catch (e) {
        console.warn("Direct proposal query failed, falling back to cached list", e);
      }
    }
    const list = await this.getProposals();
    return list.find((p) => p.id === id);
  }

  static async getProposalsByClientPhone(phone: string): Promise<LuxuryProposal[]> {
    const normalizedPhone = normalizeBrazilianPhone(phone);
    if (normalizedPhone.length < 10 || isPlaceholderBrazilianPhone(normalizedPhone)) return [];

    if (isSupabaseConfigured && supabase) {
      try {
        const last4 = normalizedPhone.slice(-4);
        const last4Pattern = `%${last4.split("").join("%")}%`;
        const { data, error } = await supabase
          .from("proposals")
          .select("*")
          .ilike("client_phone", last4Pattern)
          .order("created_at", { ascending: false });

        if (!error && data) {
          return data
            .map((p: any) => this.mapProposal(p))
            .filter((p) => phonesMatch(p.clientPhone, normalizedPhone));
        }
      } catch (e) {
        console.warn("Direct getProposalsByClientPhone query failed, falling back to cached list", e);
      }
    }

    const list = await this.getProposals();
    return list.filter((p) => phonesMatch(p.clientPhone, normalizedPhone));
  }

  static async saveProposal(prop: LuxuryProposal): Promise<LuxuryProposal> {
    SalonStore.saveProposal(prop);
    if (!isSupabaseConfigured || !supabase) return prop;

    try {
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {}

      let professionalId = resolveValidUuid(prop.professionalId);
      if (!professionalId) {
        const { data: sessionData } = await supabase.auth.getSession();
        professionalId = sessionData?.session?.user?.id && isUuid(sessionData.session.user.id)
          ? sessionData.session.user.id
          : DEFAULT_GLEICY_ID;
      }

      // Empacota schedulingDetails de modo defensivo dentro de items
      const itemsToPersist = Array.isArray(prop.items) ? [...prop.items] : [];
      if (prop.schedulingDetails) {
        itemsToPersist.push({
          id: "__scheduling_envelope__",
          serviceTitle: "__scheduling_envelope__",
          originalPrice: 0,
          __isSchedulingEnvelope: true,
          schedulingDetails: prop.schedulingDetails,
        } as any);
      }

      const payload: Record<string, unknown> = {
        org_id: orgId,
        professional_id: professionalId,
        triage_submission_id: resolveValidUuid(prop.triageSubmissionId),
        client_name: prop.clientName,
        client_phone: prop.clientPhone,
        client_email: prop.clientEmail || null,
        title: prop.title,
        subtitle: prop.subtitle || null,
        project_overview: prop.projectOverview || null,
        desired_results: prop.desiredResults || [],
        chosen_technique: prop.chosenTechnique || null,
        maintenance_guidance: prop.maintenanceGuidance || null,
        included_items: prop.includedItems || [],
        differentials: prop.differentials || [],
        technical_commitment: prop.technicalCommitment || null,
        items: itemsToPersist,
        total_original: Number(prop.totalOriginal) || 0,
        total_with_discount: Number(prop.totalWithDiscount) || 0,
        pix_discount_percent: Number(prop.pixDiscountPercent) || 5,
        pix_total: Number(prop.pixTotal) || 0,
        status: prop.status,
        expires_at: prop.expiresAt || null,
        first_viewed_at: prop.firstViewedAt || (prop as any).first_viewed_at || null,
        approved_at: prop.approvedAt || null,
      };

      if (isUuid(prop.id)) {
        payload.id = prop.id;
      }

      const { data, error } = await supabase
        .from("proposals")
        .upsert(payload)
        .select()
        .single();

      if (error) {
        console.error("Supabase upsert proposal error:", error);
        throw new Error(error.message || "Erro ao salvar proposta no banco de dados.");
      }

      const savedResult = data ? this.mapProposal(data) : prop;
      SalonStore.saveProposal(savedResult);
      broadcastSync("proposal_saved", savedResult.id);
      return savedResult;
    } catch (err) {
      console.error("Error saving proposal in Supabase", err);
      return prop;
    }
  }

  static async deleteProposal(id: string): Promise<void> {
    SalonStore.deleteProposal(id);
    if (!isSupabaseConfigured || !supabase) {
      broadcastSync("proposal_saved", id);
      return;
    }
    try {
      if (isUuid(id)) {
        // Desvincula triagens que apontam para esta proposta
        await supabase.from("triage_submissions").update({ proposal_id: null }).eq("proposal_id", id);
        const { error } = await supabase.from("proposals").delete().eq("id", id);
        if (error) {
          console.error("Supabase delete proposal error:", error);
          throw new Error(error.message || "Erro ao excluir proposta do banco de dados.");
        }
      }
      broadcastSync("proposal_saved", id);
    } catch (err) {
      console.error("Error deleting proposal in Supabase", err);
      throw err;
    }
  }

  static async approveProposal(
    proposalId: string,
    options?: { chosenDate?: string; chosenTime?: string }
  ): Promise<void> {
    SalonStore.approveProposal(proposalId, options);
    if (!isSupabaseConfigured || !supabase) {
      broadcastSync("proposal_approved", proposalId);
      return;
    }

    try {
      const now = new Date().toISOString();
      const prop = await this.getProposalById(proposalId);
      if (!prop) {
        throw new Error(`Proposta não encontrada: ${proposalId}`);
      }

      const finalDate =
        options?.chosenDate ||
        prop.schedulingDetails?.confirmedDate ||
        prop.schedulingDetails?.clientChosenDate ||
        prop.schedulingDetails?.suggestedDateStart ||
        prop.schedulingDetails?.originalDate;
      const finalTime =
        options?.chosenTime ||
        prop.schedulingDetails?.confirmedTime ||
        prop.schedulingDetails?.clientChosenTime ||
        prop.schedulingDetails?.suggestedTime ||
        prop.schedulingDetails?.originalTime ||
        "09:00";

      let validServiceId: string | null = null;
      if (prop.triageSubmissionId) {
        try {
          const subs = await this.getTriageSubmissions();
          const matchedSub = subs.find((s) => s.id === prop.triageSubmissionId);
          validServiceId = resolveValidUuid(matchedSub?.serviceId);
        } catch {}
      }
      if (!validServiceId) {
        try {
          const services = await this.getServices();
          validServiceId =
            services[0]?.id && isUuid(services[0].id)
              ? services[0].id
              : DEFAULT_SERVICE_ID;
        } catch {
          validServiceId = DEFAULT_SERVICE_ID;
        }
      }

      const procedures: AppointmentProcedureItem[] = (prop.items || []).map((item) => ({
        id: item.id,
        serviceId: validServiceId || DEFAULT_SERVICE_ID,
        title: item.serviceTitle,
        durationMin: item.durationMin || 60,
        price: item.specialPrice ?? item.originalPrice ?? 0,
        isIncluded: Boolean(item.isIncluded ?? true),
      }));

      // Se a cliente escolheu nova data/hora, empacota e atualiza a proposta
      if (options?.chosenDate && prop) {
        if (!prop.schedulingDetails) {
          prop.schedulingDetails = {
            status: "accepted_original",
            originalDate: options.chosenDate,
            originalTime: options.chosenTime || "09:00",
          };
        }
        prop.schedulingDetails.clientChosenDate = options.chosenDate;
        prop.schedulingDetails.confirmedDate = options.chosenDate;
        if (options.chosenTime) {
          prop.schedulingDetails.clientChosenTime = options.chosenTime;
          prop.schedulingDetails.confirmedTime = options.chosenTime;
        }
        await this.saveProposal({
          ...prop,
          status: "approved",
          approvedAt: now,
        });
      } else {
        await supabase
          .from("proposals")
          .update({ status: "approved", approved_at: now })
          .eq("id", proposalId);
      }

      // 1. Atualiza agendamento associado por proposal_id
      const aptUpdate: Record<string, unknown> = {
        status: "confirmed",
        payment_status: "paid",
        proposal_id: proposalId,
        is_uncommitted_quote: false,
      };
      if (finalDate) aptUpdate.date = finalDate;
      if (finalTime) aptUpdate.start_time = finalTime;
      if (procedures.length > 0) aptUpdate.procedures = procedures;

      const { data: updatedApts } = await supabase
        .from("appointments")
        .update(aptUpdate)
        .eq("proposal_id", proposalId)
        .select();

      // 2. Se não atualizou por proposal_id, tenta por triage_submission_id
      let hadExistingApt = Boolean(updatedApts && updatedApts.length > 0);
      if (!hadExistingApt && prop.triageSubmissionId) {
        const { data: updatedByTriage } = await supabase
          .from("appointments")
          .update(aptUpdate)
          .eq("triage_submission_id", prop.triageSubmissionId)
          .select();
        if (updatedByTriage && updatedByTriage.length > 0) {
          hadExistingApt = true;
        }
      }

      // 3. Se ainda assim não existe agendamento nenhum, cria agendamento confirmado no banco
      if (!hadExistingApt && finalDate && finalTime) {
        const serviceTitle =
          prop.items?.[0]?.serviceTitle || prop.subtitle || prop.title || "Procedimento Personalizado";

        const totalDurationMin = prop.schedulingDetails?.totalDurationMin || 180;
        const [startH, startM] = (finalTime || "09:00").split(":").map(Number);
        const totalStartMin = (startH || 9) * 60 + (startM || 0);
        const totalEndMin = totalStartMin + totalDurationMin;
        const endH = Math.floor(totalEndMin / 60) % 24;
        const endM = totalEndMin % 60;
        const computedEndTime = `${String(endH).padStart(2, "0")}:${String(endM).padStart(2, "0")}`;

        let currentStepMin = totalStartMin;
        const stepBlocks = (prop.schedulingDetails?.technicalSteps || []).map((s, idx) => {
          const sStartH = Math.floor(currentStepMin / 60) % 24;
          const sStartM = currentStepMin % 60;
          const sStartTime = `${String(sStartH).padStart(2, "0")}:${String(sStartM).padStart(2, "0")}`;
          const dur = Number(s.durationMin) || 30;
          currentStepMin += dur;
          const sEndH = Math.floor(currentStepMin / 60) % 24;
          const sEndM = currentStepMin % 60;
          const sEndTime = `${String(sEndH).padStart(2, "0")}:${String(sEndM).padStart(2, "0")}`;

          return {
            id: `step-${s.id || idx}-${Date.now()}`,
            stepId: s.id,
            stepTitle: s.title,
            type: s.type,
            startTime: sStartTime,
            endTime: sEndTime,
            durationMin: dur,
            isParallelSlotAllowed: s.type === "pause",
          };
        });

        await this.saveAppointment({
          id: `apt-prop-${Date.now()}`,
          orgId: prop.orgId || DEFAULT_ORG_ID,
          professionalId: prop.professionalId || DEFAULT_GLEICY_ID,
          professionalName: "Gleicy Ronha",
          serviceId: validServiceId || DEFAULT_SERVICE_ID,
          serviceTitle: serviceTitle,
          procedures,
          clientName: prop.clientName,
          clientPhone: prop.clientPhone,
          clientEmail: prop.clientEmail,
          date: finalDate,
          startTime: finalTime,
          endTime: computedEndTime,
          totalDurationMin: totalDurationMin,
          status: "confirmed",
          isUncommittedQuote: false,
          stepBlocks,
          price: prop.totalWithDiscount || prop.pixTotal,
          paymentStatus: "paid",
          proposalId: prop.id,
          triageSubmissionId: prop.triageSubmissionId,
          createdAt: now,
        });
      }

      // 4. Atualiza triagem se houver
      if (prop.triageSubmissionId) {
        await supabase
          .from("triage_submissions")
          .update({ status: "approved", proposal_id: proposalId })
          .eq("id", prop.triageSubmissionId);

        // Atualiza pré-reserva associada para converted
        await supabase
          .from("pre_reservations")
          .update({ status: "converted", updated_at: now })
          .eq("triage_submission_id", prop.triageSubmissionId);
      }

      // 5. Atualiza pré-reserva associada por telefone e data
      if (normalizeBrazilianPhone(prop.clientPhone).length >= 10 && finalDate) {
        const { data: pendingPre } = await supabase
          .from("pre_reservations")
          .select("id, client_phone")
          .eq("org_id", prop.orgId || DEFAULT_ORG_ID)
          .eq("requested_date", finalDate)
          .neq("status", "converted");

        const matchedIds = (pendingPre || [])
          .filter((row: { id: string; client_phone?: string | null }) =>
            phonesMatch(row.client_phone, prop.clientPhone)
          )
          .map((row: { id: string }) => row.id);

        if (matchedIds.length > 0) {
          await supabase
            .from("pre_reservations")
            .update({ status: "converted", updated_at: now })
            .in("id", matchedIds);
        }
      }

      broadcastSync("proposal_approved", proposalId);
    } catch (err) {
      console.error("Error approving proposal in Supabase", err);
      throw err;
    }
  }

  static async recordProposalFirstView(proposalId: string): Promise<LuxuryProposal | null> {
    const localUpdated = SalonStore.recordProposalFirstView(proposalId);
    if (!isSupabaseConfigured || !supabase) {
      return localUpdated;
    }
    try {
      const now = new Date().toISOString();
      const { data, error } = await supabase
        .from("proposals")
        .update({ first_viewed_at: now })
        .eq("id", proposalId)
        .is("first_viewed_at", null)
        .select()
        .single();
      if (!error && data) {
        return this.mapProposal(data);
      }
    } catch (e) {
      console.warn("Error updating first_viewed_at in Supabase", e);
    }
    return localUpdated;
  }

  // 7. Modelos de Propostas
  static async getProposalTemplates(): Promise<ProposalTemplate[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getProposalTemplates();
    }
    try {
      const { data, error } = await supabase
        .from("proposal_templates")
        .select("*")
        .order("created_at", { ascending: true });

      if (error || !data || data.length === 0) {
        return SalonStore.getProposalTemplates();
      }

      return data.map((t: any) => ({
        id: t.id,
        title: t.title,
        targetCategory: t.category,
        subtitle: t.data?.subtitle || "",
        projectOverviewTemplate: t.data?.projectOverview || "",
        desiredResults: t.data?.desiredResults || [],
        chosenTechnique: t.data?.chosenTechnique || "",
        maintenanceGuidance: t.data?.maintenanceGuidance || "",
        includedItems: t.data?.includedItems || [],
        differentials: t.data?.differentials || [],
        technicalCommitment: t.data?.technicalCommitment || "",
        basePrice: t.data?.basePrice || 0,
        pixDiscountPercent: t.data?.pixDiscountPercent || 5,
        createdAt: t.created_at,
      }));
    } catch (err) {
      console.error("Error fetching templates from Supabase", err);
      return SalonStore.getProposalTemplates();
    }
  }

  // 8. Agendamentos
  static async getAppointments(): Promise<Appointment[]> {
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getAppointments();
    }
    try {
      const { data, error } = await supabase
        .from("appointments")
        .select("*, profiles(name), services(title)")
        .order("date", { ascending: true })
        .order("start_time", { ascending: true });

      if (error) {
        console.error("Error fetching appointments from Supabase", error);
        return SalonStore.getAppointments();
      }

      if (!data) return [];

      return data.map((a: any) => ({
        id: a.id,
        orgId: a.org_id,
        professionalId: a.professional_id,
        professionalName: a.profiles?.name || "Gleicy Ronha",
        serviceId: a.service_id || undefined,
        serviceTitle: a.service_title || a.services?.title || "Atendimento Personalizado",
        clientName: a.client_name,
        clientPhone: a.client_phone,
        clientEmail: a.client_email,
        date: a.date,
        startTime: a.start_time,
        endTime: a.end_time,
        totalDurationMin: a.total_duration_min,
        status: a.status,
        price: Number(a.price),
        paymentMethod: a.payment_method,
        paymentStatus: a.payment_status,
        proposalId: a.proposal_id,
        triageSubmissionId: a.triage_submission_id,
        stepBlocks: a.step_blocks || [],
        procedures: Array.isArray(a.procedures) ? a.procedures : [],
        isUncommittedQuote: Boolean(a.is_uncommitted_quote),
        declineReason: a.decline_reason || undefined,
        reviewedBy: a.reviewed_by || undefined,
        reviewedAt: a.reviewed_at || undefined,
        confirmedAt: a.confirmed_at || undefined,
        declinedAt: a.declined_at || undefined,
        notes: a.notes,
        createdAt: a.created_at,
      }));
    } catch (err) {
      console.error("Error fetching appointments from Supabase", err);
      return SalonStore.getAppointments();
    }
  }

  static async getAppointmentsByClientPhone(phone: string): Promise<Appointment[]> {
    const normalizedPhone = normalizeBrazilianPhone(phone);
    if (normalizedPhone.length < 10 || isPlaceholderBrazilianPhone(normalizedPhone)) return [];

    if (isSupabaseConfigured && supabase) {
      try {
        const last4 = normalizedPhone.slice(-4);
        const last4Pattern = `%${last4.split("").join("%")}%`;
        const { data, error } = await supabase
          .from("appointments")
          .select("*, profiles(name), services(title)")
          .ilike("client_phone", last4Pattern)
          .order("date", { ascending: true })
          .order("start_time", { ascending: true });

        if (!error && data) {
          return data
            .map((a: any) => ({
              id: a.id,
              orgId: a.org_id,
              professionalId: a.professional_id,
              professionalName: a.profiles?.name || "Gleicy Ronha",
              serviceId: a.service_id || undefined,
              serviceTitle: a.service_title || a.services?.title || "Atendimento Personalizado",
              clientName: a.client_name,
              clientPhone: a.client_phone,
              clientEmail: a.client_email,
              date: a.date,
              startTime: a.start_time,
              endTime: a.end_time,
              totalDurationMin: a.total_duration_min,
              status: a.status,
              price: Number(a.price),
              paymentMethod: a.payment_method,
              paymentStatus: a.payment_status,
              proposalId: a.proposal_id,
              triageSubmissionId: a.triage_submission_id,
              stepBlocks: a.step_blocks || [],
              procedures: Array.isArray(a.procedures) ? a.procedures : [],
              isUncommittedQuote: Boolean(a.is_uncommitted_quote),
              declineReason: a.decline_reason || undefined,
              reviewedBy: a.reviewed_by || undefined,
              reviewedAt: a.reviewed_at || undefined,
              confirmedAt: a.confirmed_at || undefined,
              declinedAt: a.declined_at || undefined,
              notes: a.notes,
              createdAt: a.created_at,
            }))
            .filter((a) => phonesMatch(a.clientPhone, normalizedPhone));
        }
      } catch (e) {
        console.warn("Direct getAppointmentsByClientPhone query failed, falling back to localStore", e);
      }
    }

    return SalonStore.getAppointmentsByClientPhone(normalizedPhone);
  }

  static async saveAppointment(apt: Appointment): Promise<Appointment> {
    SalonStore.saveAppointment(apt);
    if (!isSupabaseConfigured || !supabase) return apt;

    try {
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {}

      let professionalId = resolveValidUuid(apt.professionalId);
      if (!professionalId) {
        const { data: sessionData } = await supabase.auth.getSession();
        professionalId = sessionData?.session?.user?.id && isUuid(sessionData.session.user.id)
          ? sessionData.session.user.id
          : DEFAULT_GLEICY_ID;
      }

      const payload: Record<string, unknown> = {
        org_id: orgId,
        professional_id: professionalId,
        service_id: resolveValidUuid(apt.serviceId) || DEFAULT_SERVICE_ID,
        service_title: apt.serviceTitle || null,
        procedures: apt.procedures || [],
        is_uncommitted_quote: Boolean(apt.isUncommittedQuote),
        client_name: apt.clientName,
        client_phone: (apt.clientPhone || "").trim(),
        client_email: apt.clientEmail || null,
        date: apt.date,
        start_time: apt.startTime,
        end_time: apt.endTime,
        total_duration_min: apt.totalDurationMin,
        status: apt.status,
        price: Number(apt.price) || 0,
        payment_method: apt.paymentMethod,
        payment_status: apt.paymentStatus,
        proposal_id: resolveValidUuid(apt.proposalId),
        triage_submission_id: resolveValidUuid(apt.triageSubmissionId),
        step_blocks: apt.stepBlocks || [],
        decline_reason: apt.declineReason ?? null,
        reviewed_by: apt.reviewedBy ?? null,
        reviewed_at: apt.reviewedAt ?? null,
        confirmed_at: apt.confirmedAt ?? null,
        declined_at: apt.declinedAt ?? null,
        notes: apt.notes || null,
      };

      if (isUuid(apt.id)) {
        payload.id = apt.id;
      } else {
        // Blindagem contra duplicidade: se já houver agendamento ativo para a mesma data, horário e cliente, reutiliza o ID
        const { data: existingApt } = await supabase
          .from("appointments")
          .select("id")
          .eq("org_id", orgId)
          .eq("date", apt.date)
          .eq("start_time", apt.startTime)
          .eq("client_name", apt.clientName)
          .neq("status", "cancelled")
          .neq("status", "declined")
          .maybeSingle();

        if (existingApt?.id) {
          payload.id = existingApt.id;
        }
      }

      const { data, error } = await supabase
        .from("appointments")
        .upsert(payload)
        .select()
        .single();

      if (error) {
        console.error("Supabase upsert appointment error:", error);
        throw new Error(error.message || "Erro ao salvar agendamento no banco de dados.");
      }

      const savedResult = data ? { ...apt, id: data.id } : apt;
      SalonStore.saveAppointment(savedResult);

      if (normalizeBrazilianPhone(savedResult.clientPhone).length >= 10 && savedResult.clientName) {
        this.saveClient({
          id: `cli-${Date.now()}`,
          orgId: savedResult.orgId || DEFAULT_ORG_ID,
          name: savedResult.clientName.trim(),
          phone: normalizeBrazilianPhone(savedResult.clientPhone),
          email: savedResult.clientEmail?.trim(),
          createdAt: savedResult.createdAt || new Date().toISOString(),
          lastServiceTitle: savedResult.serviceTitle,
          lastVisitAt: savedResult.date ? `${savedResult.date}T10:00:00Z` : undefined,
        }).catch((e) => console.warn("Auto-register client from appointment error:", e));
      }

      broadcastSync("appointment_saved", savedResult.id);
      return savedResult;
    } catch (err) {
      console.error("Error saving appointment in Supabase", err);
      return apt;
    }
  }

  static async deleteAppointment(id: string): Promise<void> {
    SalonStore.deleteAppointment(id);
    if (!isSupabaseConfigured || !supabase) {
      broadcastSync("appointment_saved", id);
      return;
    }
    try {
      if (isUuid(id)) {
        const { error } = await supabase.from("appointments").delete().eq("id", id);
        if (error) {
          console.error("Supabase delete appointment error:", error);
          throw new Error(error.message || "Erro ao excluir agendamento do banco de dados.");
        }
      }
      broadcastSync("appointment_saved", id);
    } catch (err) {
      console.error("Error deleting appointment in Supabase", err);
      throw err;
    }
  }

  // 9. Gestão de Clientes & CRM
  static async getClients(
    existingAppointments?: Appointment[],
    existingTriages?: TriageSubmission[],
    existingPreRes?: PreReservation[]
  ): Promise<SalonClient[]> {
    let clients: SalonClient[] = [];
    if (!isSupabaseConfigured || !supabase) {
      clients = SalonStore.getClients();
    } else {
      try {
        const { data, error } = await supabase
          .from("salon_clients")
          .select("*")
          .order("created_at", { ascending: false });

        if (error) {
          console.error("Error fetching salon_clients from Supabase", error);
          clients = SalonStore.getClients();
        } else {
          clients = (data || []).map((c: any) => ({
            id: c.id,
            orgId: c.org_id,
            name: c.name,
            phone: c.phone,
            password: c.password_hash,
            email: c.email || undefined,
            notes: c.notes || undefined,
            createdAt: c.created_at,
            lastVisitAt: c.last_visit_at || undefined,
          }));
        }
      } catch (err) {
        console.error("Error fetching salon_clients from Supabase", err);
        clients = SalonStore.getClients();
      }
    }

    // Harmoniza clientes que enviaram triagens, pré-reservas ou agendamentos
    // Reutiliza instâncias existentes caso já fornecidas pelo chamador para evitar chamadas redundantes ao banco
    const appointments = existingAppointments || (await this.getAppointments().catch(() => []));
    const triages = existingTriages || (await this.getTriageSubmissions().catch(() => []));
    const preRes = existingPreRes || (await this.getPreReservations(DEFAULT_ORG_ID).catch(() => []));

    const hasKnownPhone = (candidatePhone: string) =>
      clients.some((c) => phonesMatch(c.phone, candidatePhone));

    // Extrai clientes de pré-reservas que ainda não estavam na lista (mantém em cache local sem disparar escritas contínuas no banco)
    for (const pr of preRes) {
      const clean = normalizeBrazilianPhone(pr.clientPhone);
      if (clean.length >= 10 && !isPlaceholderBrazilianPhone(clean) && !hasKnownPhone(clean)) {
        const autoClient: SalonClient = {
          id: `cli-pre-${pr.id}`,
          orgId: pr.orgId,
          name: pr.clientName,
          phone: clean,
          email: pr.clientEmail,
          createdAt: pr.createdAt || new Date().toISOString(),
          lastServiceTitle: pr.serviceName,
        };
        clients.push(autoClient);
        SalonStore.saveClient(autoClient);
      }
    }

    // Extrai clientes de triagens que ainda não estavam na lista (mantém em cache local)
    for (const sub of triages) {
      const clean = normalizeBrazilianPhone(sub.clientPhone);
      if (clean.length >= 10 && !isPlaceholderBrazilianPhone(clean) && !hasKnownPhone(clean)) {
        const autoClient: SalonClient = {
          id: `cli-sub-${sub.id}`,
          orgId: sub.orgId,
          name: sub.clientName,
          phone: clean,
          email: sub.clientEmail,
          createdAt: sub.submittedAt || new Date().toISOString(),
          lastServiceTitle: sub.serviceTitle,
        };
        clients.push(autoClient);
        SalonStore.saveClient(autoClient);
      }
    }

    // Extrai clientes de agendamentos que ainda não estavam na lista (mantém em cache local)
    for (const apt of appointments) {
      const clean = normalizeBrazilianPhone(apt.clientPhone);
      if (clean.length >= 10 && !isPlaceholderBrazilianPhone(clean) && !hasKnownPhone(clean)) {
        const autoClient: SalonClient = {
          id: `cli-apt-${apt.id}`,
          orgId: apt.orgId,
          name: apt.clientName,
          phone: clean,
          email: apt.clientEmail,
          createdAt: apt.createdAt || new Date().toISOString(),
          lastServiceTitle: apt.serviceTitle,
          lastVisitAt: apt.date ? `${apt.date}T10:00:00Z` : undefined,
        };
        clients.push(autoClient);
        SalonStore.saveClient(autoClient);
      }
    }

    // Enriquece com estatísticas de agendamentos reais da cliente
    return clients.map((c) => {
      const clientHasValidPhone =
        normalizeBrazilianPhone(c.phone).length >= 10 && !isPlaceholderBrazilianPhone(c.phone);
      const clientApts = appointments.filter((a) => {
        const aptHasValidPhone =
          normalizeBrazilianPhone(a.clientPhone).length >= 10 &&
          !isPlaceholderBrazilianPhone(a.clientPhone);
        if (clientHasValidPhone && aptHasValidPhone) {
          return phonesMatch(a.clientPhone, c.phone);
        }
        if (!clientHasValidPhone && !aptHasValidPhone) {
          return (
            Boolean(c.name.trim()) &&
            a.clientName.trim().toLowerCase() === c.name.trim().toLowerCase()
          );
        }
        return false;
      });
      const totalAppointments = clientApts.length;
      const totalSpent = clientApts.reduce(
        (sum, a) => sum + (Number(a.price) || 0),
        0
      );
      const sortedApts = [...clientApts].sort((a, b) => (b.date > a.date ? 1 : -1));
      const lastApt = sortedApts[0];

      return {
        ...c,
        totalAppointments,
        totalSpent,
        lastVisitAt: lastApt?.date ? `${lastApt.date}T10:00:00Z` : c.lastVisitAt,
        lastServiceTitle: lastApt?.serviceTitle || c.lastServiceTitle,
      };
    });
  }

  static async saveClient(client: SalonClient): Promise<SalonClient> {
    const cleanPhone = normalizeBrazilianPhone(client.phone);
    if (!isValidBrazilianPhone(cleanPhone)) {
      throw new Error("Informe um telefone válido com DDD (mínimo 10 dígitos) para cadastrar a cliente.");
    }
    const normalizedClient: SalonClient = {
      ...client,
      phone: cleanPhone,
    };
    const savedLocal = SalonStore.saveClient(normalizedClient);
    if (!isSupabaseConfigured || !supabase) return savedLocal;

    try {
      let orgId = DEFAULT_ORG_ID;
      try {
        const org = await this.getOrganization();
        if (org && isUuid(org.id)) orgId = org.id;
      } catch (e) {}

      const payload: Record<string, unknown> = {
        org_id: orgId,
        name: normalizedClient.name,
        phone: cleanPhone,
        password_hash: normalizedClient.password || "123",
        email: normalizedClient.email || null,
        notes: normalizedClient.notes || null,
        last_visit_at: normalizedClient.lastVisitAt || null,
      };

      if (isUuid(normalizedClient.id)) {
        payload.id = normalizedClient.id;
      }

      const { data, error } = await supabase
        .from("salon_clients")
        .upsert(payload, { onConflict: "phone" })
        .select()
        .single();

      if (error) {
        console.warn("Supabase upsert salon_client error:", error);
        return savedLocal;
      }

      const savedResult = data ? { ...normalizedClient, id: data.id } : savedLocal;
      SalonStore.saveClient(savedResult);
      broadcastSync("client_saved", savedResult.id);
      return savedResult;
    } catch (err) {
      console.error("Error saving salon_client in Supabase", err);
      return savedLocal;
    }
  }

  static async deleteClient(id: string): Promise<void> {
    SalonStore.deleteClient(id);
    if (!isSupabaseConfigured || !supabase) {
      broadcastSync("client_saved", id);
      return;
    }
    try {
      if (isUuid(id)) {
        const { error } = await supabase.from("salon_clients").delete().eq("id", id);
        if (error) {
          console.error("Supabase delete salon_client error:", error);
          throw new Error(error.message || "Erro ao excluir cliente do banco de dados.");
        }
      }
      broadcastSync("client_saved", id);
    } catch (err) {
      console.error("Error deleting salon_client in Supabase", err);
      throw err;
    }
  }

  static async loginClient(
    phone: string,
    password?: string
  ): Promise<{ success: boolean; client?: SalonClient; message?: string }> {
    const cleanPhone = normalizeBrazilianPhone(phone);
    if (!isValidBrazilianPhone(cleanPhone)) {
      return {
        success: false,
        message: "Informe um telefone válido com DDD (mínimo 10 dígitos).",
      };
    }
    const clients = await this.getClients();
    const client = clients.find((c) => phonesMatch(c.phone, cleanPhone));

    if (!client) {
      return {
        success: false,
        message: "Telefone não cadastrado. Por favor, crie seu cadastro com nome e senha.",
      };
    }

    if (password && client.password && client.password !== password) {
      return {
        success: false,
        message: "Senha incorreta. Verifique e tente novamente.",
      };
    }

    SalonStore.setActiveClient(client);
    return { success: true, client };
  }

  // =========================================
  // MÓDULO: DISPONIBILIDADE E PRÉ-RESERVAS
  // =========================================

  static async getAvailableDays(
    professionalId: string,
    startDate?: string,
    endDate?: string
  ): Promise<AvailableDay[]> {
    const validProfId = resolveValidUuid(professionalId, DEFAULT_GLEICY_ID) || professionalId;
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getAvailableDays(validProfId, startDate, endDate);
    }
    try {
      let query = supabase
        .from('available_days')
        .select('*')
        .eq('professional_id', validProfId)
        .order('date', { ascending: true });
      if (startDate) query = query.gte('date', startDate);
      if (endDate) query = query.lte('date', endDate);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(this.mapAvailableDay);
    } catch (err) {
      console.error('getAvailableDays error:', err);
      return SalonStore.getAvailableDays(validProfId, startDate, endDate);
    }
  }

  static async saveAvailableDay(
    day: DayAvailabilityConfig & { professionalId: string; orgId: string }
  ): Promise<AvailableDay | null> {
    const validOrgId = resolveValidUuid(day.orgId, DEFAULT_ORG_ID) || day.orgId;
    const validProfId = resolveValidUuid(day.professionalId, DEFAULT_GLEICY_ID) || day.professionalId;
    
    // Salva localmente primeiro para sincronia imediata
    const localSaved = SalonStore.saveAvailableDay({
      ...day,
      orgId: validOrgId,
      professionalId: validProfId,
    });

    if (!isSupabaseConfigured || !supabase) return localSaved;

    try {
      const { data, error } = await supabase
        .from('available_days')
        .upsert(
          {
            org_id: validOrgId,
            professional_id: validProfId,
            date: day.date,
            start_time: day.startTime,
            end_time: day.endTime,
            break_start: day.breakStart || null,
            break_end: day.breakEnd || null,
            is_open: day.isOpen !== undefined ? day.isOpen : true,
            max_clients: day.maxClients !== undefined ? Number(day.maxClients) : 8,
            slot_interval_min: day.slotIntervalMin !== undefined ? Number(day.slotIntervalMin) : 15,
            custom_notes: day.customNotes || null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'professional_id,date' }
        )
        .select()
        .single();
      if (error) throw error;
      return this.mapAvailableDay(data);
    } catch (err) {
      console.error('saveAvailableDay error:', err);
      return localSaved;
    }
  }

  static async saveAvailableDaysBatch(
    days: (DayAvailabilityConfig & { professionalId: string; orgId: string })[]
  ): Promise<number> {
    const sanitizedDays = days.map((d) => ({
      ...d,
      orgId: resolveValidUuid(d.orgId, DEFAULT_ORG_ID) || d.orgId,
      professionalId: resolveValidUuid(d.professionalId, DEFAULT_GLEICY_ID) || d.professionalId,
    }));

    // Salva localmente primeiro
    const localCount = SalonStore.saveAvailableDaysBatch(sanitizedDays);

    if (!isSupabaseConfigured || !supabase) return localCount;

    try {
      const rows = sanitizedDays.map((d) => ({
        org_id: d.orgId,
        professional_id: d.professionalId,
        date: d.date,
        start_time: d.startTime,
        end_time: d.endTime,
        break_start: d.breakStart || null,
        break_end: d.breakEnd || null,
        is_open: d.isOpen !== undefined ? d.isOpen : true,
        max_clients: d.maxClients !== undefined ? Number(d.maxClients) : 8,
        slot_interval_min: d.slotIntervalMin !== undefined ? Number(d.slotIntervalMin) : 15,
        custom_notes: d.customNotes || null,
        updated_at: new Date().toISOString(),
      }));
      const { error, count } = await supabase
        .from('available_days')
        .upsert(rows, { onConflict: 'professional_id,date' });
      if (error) throw error;
      return count || days.length;
    } catch (err) {
      console.error('saveAvailableDaysBatch error:', err);
      return localCount;
    }
  }

  static async closeAvailableDay(professionalId: string, date: string): Promise<boolean> {
    const validProfId = resolveValidUuid(professionalId, DEFAULT_GLEICY_ID) || professionalId;
    SalonStore.closeAvailableDay(validProfId, date);

    if (!isSupabaseConfigured || !supabase) return true;

    try {
      const { error } = await supabase
        .from('available_days')
        .update({ is_open: false, updated_at: new Date().toISOString() })
        .eq('professional_id', validProfId)
        .eq('date', date);
      if (error) throw error;
      return true;
    } catch (err) {
      console.error('closeAvailableDay error:', err);
      return true;
    }
  }

  static async closeAvailableDaysBatch(professionalId: string, dates: string[]): Promise<number> {
    if (!dates || dates.length === 0) return 0;
    const validProfId = resolveValidUuid(professionalId, DEFAULT_GLEICY_ID) || professionalId;
    const localCount = SalonStore.closeAvailableDaysBatch(validProfId, dates);

    if (!isSupabaseConfigured || !supabase) return localCount;

    try {
      const { error, count } = await supabase
        .from('available_days')
        .update({ is_open: false, updated_at: new Date().toISOString() })
        .eq('professional_id', validProfId)
        .in('date', dates);
      if (error) throw error;
      return count || dates.length;
    } catch (err) {
      console.error('closeAvailableDaysBatch error:', err);
      return localCount;
    }
  }

  static async getPreReservations(orgId: string, status?: string): Promise<PreReservation[]> {
    const validOrgId = resolveValidUuid(orgId, DEFAULT_ORG_ID) || orgId;
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getPreReservations(validOrgId, status);
    }
    try {
      let query = supabase
        .from('pre_reservations')
        .select('*, services(title)')
        .eq('org_id', validOrgId)
        .order('created_at', { ascending: false });
      if (status) query = query.eq('status', status);
      const { data, error } = await query;
      if (error) throw error;
      return (data || []).map(this.mapPreReservation);
    } catch (err) {
      console.error('getPreReservations error:', err);
      return SalonStore.getPreReservations(validOrgId, status);
    }
  }

  static async createPreReservation(
    pr: Omit<PreReservation, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<PreReservation | null> {
    const validOrgId = resolveValidUuid(pr.orgId, DEFAULT_ORG_ID) || pr.orgId;
    const validProfId = resolveValidUuid(pr.professionalId, DEFAULT_GLEICY_ID) || pr.professionalId;
    const validSrvId = resolveValidUuid(pr.serviceId);

    const localSaved = SalonStore.createPreReservation({
      ...pr,
      orgId: validOrgId,
      professionalId: validProfId,
      serviceId: validSrvId || pr.serviceId,
    });

    if (!isSupabaseConfigured || !supabase) return localSaved;

    try {
      // Blindagem contra duplicidade: se já houver pré-reserva aberta para o mesmo telefone e data, reutiliza/atualiza
      const { data: sameDayPre } = await supabase
        .from('pre_reservations')
        .select('id, client_phone')
        .eq('org_id', validOrgId)
        .eq('requested_date', pr.requestedDate)
        .neq('status', 'declined');

      const existingPre = (sameDayPre || []).find((row: { id: string; client_phone?: string | null }) =>
        phonesMatch(row.client_phone, pr.clientPhone)
      );

      const prePayload: Record<string, unknown> = {
        org_id: validOrgId,
        professional_id: validProfId,
        service_id: validSrvId || null,
        client_name: pr.clientName,
        client_phone: (pr.clientPhone || "").trim(),
        client_email: pr.clientEmail || null,
        requested_date: pr.requestedDate,
        preferred_period: pr.preferredPeriod,
        preferred_time: pr.preferredTime || null,
        triage_submission_id: resolveValidUuid(pr.triageSubmissionId) || null,
        admin_notes: (pr as any).reason || pr.adminNotes || null,
        status: 'pending',
      };

      if (existingPre?.id) {
        prePayload.id = existingPre.id;
      }

      const { data, error } = await supabase
        .from('pre_reservations')
        .upsert(prePayload)
        .select()
        .single();
      if (error) throw error;
      if (normalizeBrazilianPhone(pr.clientPhone).length >= 10 && pr.clientName) {
        this.saveClient({
          id: `cli-${Date.now()}`,
          orgId: validOrgId,
          name: pr.clientName.trim(),
          phone: normalizeBrazilianPhone(pr.clientPhone),
          email: pr.clientEmail?.trim(),
          createdAt: new Date().toISOString(),
          lastServiceTitle: pr.serviceName,
        }).catch((e) => console.warn("Auto-register client from pre-reservation error:", e));
      }

      broadcastSync("pre_reservation_saved", data?.id || localSaved?.id);
      return this.mapPreReservation(data);
    } catch (err) {
      console.error('createPreReservation error:', err);
      return localSaved;
    }
  }

  static async savePreReservation(
    pr: Omit<PreReservation, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<PreReservation | null> {
    return this.createPreReservation(pr);
  }

  static async updatePreReservationStatus(
    id: string,
    status: PreReservationStatus,
    adminNotes?: string,
    convertedAppointmentId?: string
  ): Promise<boolean> {
    SalonStore.updatePreReservationStatus(id, status, adminNotes, convertedAppointmentId);

    if (!isSupabaseConfigured || !supabase) return true;

    try {
      const { error } = await supabase
        .from('pre_reservations')
        .update({
          status,
          admin_notes: adminNotes || null,
          converted_appointment_id: resolveValidUuid(convertedAppointmentId) || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id);
      if (error) throw error;
      return true;
    } catch (err) {
      console.error('updatePreReservationStatus error:', err);
      return true;
    }
  }

  static async getAvailabilityTemplates(professionalId: string): Promise<AvailabilityTemplate[]> {
    const validProfId = resolveValidUuid(professionalId, DEFAULT_GLEICY_ID) || professionalId;
    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getAvailabilityTemplates(validProfId);
    }
    try {
      const { data, error } = await supabase
        .from('availability_templates')
        .select('*')
        .eq('professional_id', validProfId)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return (data || []).map(this.mapAvailabilityTemplate);
    } catch (err) {
      console.error('getAvailabilityTemplates error:', err);
      return SalonStore.getAvailabilityTemplates(validProfId);
    }
  }

  static async saveAvailabilityTemplate(
    template: Omit<AvailabilityTemplate, 'id' | 'createdAt'>
  ): Promise<AvailabilityTemplate | null> {
    const validOrgId = resolveValidUuid(template.orgId, DEFAULT_ORG_ID) || template.orgId;
    const validProfId = resolveValidUuid(template.professionalId, DEFAULT_GLEICY_ID) || template.professionalId;

    const localSaved = SalonStore.saveAvailabilityTemplate({
      ...template,
      orgId: validOrgId,
      professionalId: validProfId,
    });

    if (!isSupabaseConfigured || !supabase) return localSaved;

    try {
      const { data, error } = await supabase
        .from('availability_templates')
        .insert({
          org_id: validOrgId,
          professional_id: validProfId,
          name: template.name,
          days_config: template.daysConfig,
        })
        .select()
        .single();
      if (error) throw error;
      return this.mapAvailabilityTemplate(data);
    } catch (err) {
      console.error('saveAvailabilityTemplate error:', err);
      return localSaved;
    }
  }

  // 13. Black Friday Campaigns
  static async getActiveBlackFridayCampaign(orgId: string): Promise<BlackFridayCampaign | null> {
    const validOrgId = resolveValidUuid(orgId, DEFAULT_ORG_ID) || orgId;

    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getActiveBlackFridayCampaign(validOrgId);
    }

    try {
      const { data, error } = await supabase
        .from("black_friday_campaigns")
        .select("*")
        .eq("org_id", validOrgId)
        .eq("is_active", true)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.warn("Error fetching active Black Friday campaign from Supabase:", error);
        return SalonStore.getActiveBlackFridayCampaign(validOrgId);
      }

      if (!data) {
        return SalonStore.getActiveBlackFridayCampaign(validOrgId);
      }

      const campaign = this.mapBlackFridayCampaign(data);
      SalonStore.saveBlackFridayCampaign(campaign);
      return campaign;
    } catch (err) {
      console.error("Error in getActiveBlackFridayCampaign:", err);
      return SalonStore.getActiveBlackFridayCampaign(validOrgId);
    }
  }

  static async getBlackFridayCampaign(orgId: string): Promise<BlackFridayCampaign | null> {
    const validOrgId = resolveValidUuid(orgId, DEFAULT_ORG_ID) || orgId;

    if (!isSupabaseConfigured || !supabase) {
      return SalonStore.getBlackFridayCampaign(validOrgId);
    }

    try {
      const { data, error } = await supabase
        .from("black_friday_campaigns")
        .select("*")
        .eq("org_id", validOrgId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        console.warn("Error fetching Black Friday campaign from Supabase:", error);
        return SalonStore.getBlackFridayCampaign(validOrgId);
      }

      if (!data) {
        return SalonStore.getBlackFridayCampaign(validOrgId);
      }

      const campaign = this.mapBlackFridayCampaign(data);
      SalonStore.saveBlackFridayCampaign(campaign);
      return campaign;
    } catch (err) {
      console.error("Error in getBlackFridayCampaign:", err);
      return SalonStore.getBlackFridayCampaign(validOrgId);
    }
  }

  static async createBlackFridayCampaign(
    data: Partial<BlackFridayCampaign>
  ): Promise<BlackFridayCampaign> {
    const validOrgId = resolveValidUuid(data.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
    const now = new Date().toISOString();

    const campaignId =
      data.id && isUuid(data.id)
        ? data.id
        : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `bf-${Date.now()}`;

    const newCampaign: BlackFridayCampaign = {
      id: campaignId,
      orgId: validOrgId,
      name: data.name || "Black Friday",
      isActive: Boolean(data.isActive),
      startsAt: data.startsAt ?? null,
      endsAt: data.endsAt ?? null,
      restrictSchedule: Boolean(data.restrictSchedule),
      restrictedDates: data.restrictedDates || [],
      servicesConfig: data.servicesConfig || [],
      progressiveDiscount: data.progressiveDiscount ?? null,
      createdAt: data.createdAt || now,
      updatedAt: now,
    };

    const savedLocal = SalonStore.saveBlackFridayCampaign(newCampaign);

    if (isSupabaseConfigured && supabase) {
      try {
        const payload = {
          id: savedLocal.id,
          org_id: savedLocal.orgId,
          name: savedLocal.name,
          is_active: savedLocal.isActive,
          starts_at: savedLocal.startsAt,
          ends_at: savedLocal.endsAt,
          restrict_schedule: savedLocal.restrictSchedule,
          restricted_dates: savedLocal.restrictedDates,
          services_config: savedLocal.servicesConfig.map((s) => ({
            service_id: s.serviceId,
            discount_type: s.discountType,
            discount_value: s.discountValue,
            black_price: s.blackPrice,
          })),
          progressive_discount: savedLocal.progressiveDiscount
            ? {
                tiers: savedLocal.progressiveDiscount.tiers.map((t) => ({
                  min_services: t.minServices,
                  discount_percent: t.discountPercent,
                })),
              }
            : null,
          created_at: savedLocal.createdAt,
          updated_at: savedLocal.updatedAt,
        };

        const { data: dbData, error } = await supabase
          .from("black_friday_campaigns")
          .insert(payload)
          .select()
          .single();

        if (error) {
          console.warn("Error inserting Black Friday campaign in Supabase:", error);
        } else if (dbData) {
          const mapped = this.mapBlackFridayCampaign(dbData);
          SalonStore.saveBlackFridayCampaign(mapped);
          broadcastSync("black_friday_campaign_saved", mapped.id);
          return mapped;
        }
      } catch (err) {
        console.error("Error in createBlackFridayCampaign Supabase insert:", err);
      }
    }

    broadcastSync("black_friday_campaign_saved", savedLocal.id);
    return savedLocal;
  }

  static async updateBlackFridayCampaign(
    id: string,
    data: Partial<BlackFridayCampaign>
  ): Promise<BlackFridayCampaign | null> {
    const updatedLocal = SalonStore.updateBlackFridayCampaign(id, data);

    if (isSupabaseConfigured && supabase) {
      try {
        const payload: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };

        if (data.name !== undefined) payload.name = data.name;
        if (data.isActive !== undefined) payload.is_active = data.isActive;
        if (data.startsAt !== undefined) payload.starts_at = data.startsAt;
        if (data.endsAt !== undefined) payload.ends_at = data.endsAt;
        if (data.restrictSchedule !== undefined) payload.restrict_schedule = data.restrictSchedule;
        if (data.restrictedDates !== undefined) payload.restricted_dates = data.restrictedDates;
        if (data.servicesConfig !== undefined) {
          payload.services_config = data.servicesConfig.map((s) => ({
            service_id: s.serviceId,
            discount_type: s.discountType,
            discount_value: s.discountValue,
            black_price: s.blackPrice,
          }));
        }
        if (data.progressiveDiscount !== undefined) {
          payload.progressive_discount = data.progressiveDiscount
            ? {
                tiers: data.progressiveDiscount.tiers.map((t) => ({
                  min_services: t.minServices,
                  discount_percent: t.discountPercent,
                })),
              }
            : null;
        }

        const { data: dbData, error } = await supabase
          .from("black_friday_campaigns")
          .update(payload)
          .eq("id", id)
          .select()
          .maybeSingle();

        if (error) {
          console.warn("Error updating Black Friday campaign in Supabase:", error);
        } else if (dbData) {
          const mapped = this.mapBlackFridayCampaign(dbData);
          SalonStore.saveBlackFridayCampaign(mapped);
          broadcastSync("black_friday_campaign_saved", mapped.id);
          return mapped;
        }
      } catch (err) {
        console.error("Error in updateBlackFridayCampaign Supabase update:", err);
      }
    }

    if (updatedLocal) {
      broadcastSync("black_friday_campaign_saved", updatedLocal.id);
    }
    return updatedLocal;
  }

  // Mappers
  private static mapAvailableDay(row: Record<string, unknown>): AvailableDay {
    return {
      id: row.id as string,
      orgId: row.org_id as string,
      professionalId: row.professional_id as string,
      date: row.date as string,
      startTime: row.start_time as string,
      endTime: row.end_time as string,
      breakStart: row.break_start as string | undefined,
      breakEnd: row.break_end as string | undefined,
      isOpen: row.is_open as boolean,
      maxClients: (row.max_clients as number) || 8,
      slotIntervalMin: (row.slot_interval_min as number) || 15,
      customNotes: row.custom_notes as string | undefined,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  private static mapPreReservation(row: Record<string, unknown>): PreReservation {
    const servicesRow = row.services as { title: string } | null;
    return {
      id: row.id as string,
      orgId: row.org_id as string,
      professionalId: row.professional_id as string,
      serviceId: row.service_id as string | undefined,
      serviceName: servicesRow?.title,
      clientName: row.client_name as string,
      clientPhone: row.client_phone as string,
      clientEmail: row.client_email as string | undefined,
      requestedDate: row.requested_date as string,
      preferredPeriod: (row.preferred_period as PreferredPeriod) || 'qualquer',
      preferredTime: row.preferred_time as string | undefined,
      triageSubmissionId: row.triage_submission_id as string | undefined,
      status: (row.status === 'confirmed' ? 'approved' : row.status as PreReservationStatus) || 'pending',
      convertedAppointmentId: row.converted_appointment_id as string | undefined,
      adminNotes: row.admin_notes as string | undefined,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  private static mapAvailabilityTemplate(row: Record<string, unknown>): AvailabilityTemplate {
    return {
      id: row.id as string,
      orgId: row.org_id as string,
      professionalId: row.professional_id as string,
      name: row.name as string,
      daysConfig: (row.days_config as AvailabilityTemplate['daysConfig']) || [],
      createdAt: row.created_at as string,
    };
  }

  private static mapBlackFridayCampaign(row: Record<string, unknown>): BlackFridayCampaign {
    const rawServices = Array.isArray(row.services_config)
      ? row.services_config
      : Array.isArray(row.servicesConfig)
      ? (row.servicesConfig as unknown[])
      : [];

    const servicesConfig: BlackFridayServiceConfig[] = rawServices.map((s: any) => ({
      serviceId: (s.service_id ?? s.serviceId ?? "") as string,
      discountType: (s.discount_type ?? s.discountType ?? "percentage") as any,
      discountValue:
        s.discount_value !== undefined
          ? Number(s.discount_value)
          : s.discountValue !== undefined
          ? Number(s.discountValue)
          : undefined,
      blackPrice:
        s.black_price !== undefined
          ? Number(s.black_price)
          : s.blackPrice !== undefined
          ? Number(s.blackPrice)
          : undefined,
    }));

    const rawProgressive = (row.progressive_discount || row.progressiveDiscount) as any;
    let progressiveDiscount: ProgressiveDiscountConfig | null = null;
    if (rawProgressive && Array.isArray(rawProgressive.tiers)) {
      progressiveDiscount = {
        tiers: rawProgressive.tiers.map((t: any) => ({
          minServices: Number(t.min_services ?? t.minServices ?? 2),
          discountPercent: Number(t.discount_percent ?? t.discountPercent ?? 0),
        })),
      };
    }

    const rawDates = row.restricted_dates ?? row.restrictedDates;
    const restrictedDates = Array.isArray(rawDates) ? (rawDates as string[]) : [];

    return {
      id: String(row.id || ""),
      orgId: String(row.org_id ?? row.orgId ?? DEFAULT_ORG_ID),
      name: String(row.name || "Black Friday"),
      isActive: Boolean(row.is_active ?? row.isActive),
      startsAt: (row.starts_at ?? row.startsAt ?? null) as string | null,
      endsAt: (row.ends_at ?? row.endsAt ?? null) as string | null,
      restrictSchedule: Boolean(row.restrict_schedule ?? row.restrictSchedule),
      restrictedDates,
      servicesConfig,
      progressiveDiscount,
      createdAt: (row.created_at ?? row.createdAt ?? new Date().toISOString()) as string,
      updatedAt: (row.updated_at ?? row.updatedAt ?? new Date().toISOString()) as string,
    };
  }

  // Delegadores de instância
  getAvailableDays = SupabaseDataService.getAvailableDays;
  saveAvailableDay = SupabaseDataService.saveAvailableDay;
  saveAvailableDaysBatch = SupabaseDataService.saveAvailableDaysBatch;
  closeAvailableDay = SupabaseDataService.closeAvailableDay;
  closeAvailableDaysBatch = SupabaseDataService.closeAvailableDaysBatch;
  getPreReservations = SupabaseDataService.getPreReservations;
  createPreReservation = SupabaseDataService.createPreReservation;
  savePreReservation = SupabaseDataService.savePreReservation;
  updatePreReservationStatus = SupabaseDataService.updatePreReservationStatus;
  getAvailabilityTemplates = SupabaseDataService.getAvailabilityTemplates;
  saveAvailabilityTemplate = SupabaseDataService.saveAvailabilityTemplate;
  getProposalsByClientPhone = SupabaseDataService.getProposalsByClientPhone;
  getAppointmentsByClientPhone = SupabaseDataService.getAppointmentsByClientPhone;
  recordProposalFirstView = SupabaseDataService.recordProposalFirstView;
  approveTriageDirectly = SupabaseDataService.approveTriageDirectly;
  getActiveBlackFridayCampaign = SupabaseDataService.getActiveBlackFridayCampaign;
  getBlackFridayCampaign = SupabaseDataService.getBlackFridayCampaign;
  createBlackFridayCampaign = SupabaseDataService.createBlackFridayCampaign;
  updateBlackFridayCampaign = SupabaseDataService.updateBlackFridayCampaign;
}

