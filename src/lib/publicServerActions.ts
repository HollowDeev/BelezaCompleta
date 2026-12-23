import { randomUUID } from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Appointment, AppointmentProcedureItem } from "@/types/appointment";
import { LuxuryProposal } from "@/types/proposal";
import { TriageSubmission } from "@/types/triage";
import { PreReservation, PreferredPeriod, PreReservationStatus } from "@/types/availability";
import { SalonClient } from "@/types/client";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { mapAppointmentRow, mapProposalRow } from "@/lib/clientPortalLookup";
import { isValidBrazilianPhone, normalizeBrazilianPhone, phonesMatch } from "@/lib/phone";
import { hasAppointmentSlotConflict } from "@/lib/scheduling/engine";
import { parseHHmmToMinutes } from "@/lib/utils";
import {
  DEFAULT_GLEICY_ID,
  DEFAULT_ORG_ID,
  DEFAULT_SERVICE_ID,
  DEFAULT_TRIAGE_FORM_ID,
  isUuid,
  resolveValidUuid,
} from "@/lib/supabase/api";

const SLOT_CONFLICT_MESSAGE =
  "Este horário acabou de ser reservado ou aguarda confirmação. Por favor, escolha outro horário.";

const publicBookingLocks = new Map<string, Promise<void>>();

async function withPublicBookingLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = publicBookingLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  publicBookingLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (publicBookingLocks.get(key) === tail) {
      publicBookingLocks.delete(key);
    }
  }
}

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_REGEX.test(dateStr)) return false;
  const [year, month, day] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export interface PublicServerDeps {
  supabaseClient?: SupabaseClient | null;
}

function getClient(deps?: PublicServerDeps): SupabaseClient | null {
  if (deps && "supabaseClient" in deps) {
    return deps.supabaseClient ?? null;
  }
  return createServerSupabaseClient();
}

function mapSafeClientRow(row: Record<string, any>, extra?: { lastServiceTitle?: string }): SalonClient {
  return {
    id: String(row.id),
    orgId: row.org_id ? String(row.org_id) : undefined,
    name: String(row.name || ""),
    phone: String(row.phone || ""),
    email: row.email ? String(row.email) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    createdAt: String(row.created_at || new Date().toISOString()),
    lastVisitAt: row.last_visit_at ? String(row.last_visit_at) : undefined,
    lastServiceTitle: extra?.lastServiceTitle,
  };
}

function mapPreReservationRow(row: Record<string, any>, fallbackServiceName?: string): PreReservation {
  const servicesRow = row.services as { title?: string } | null;
  return {
    id: String(row.id),
    orgId: String(row.org_id),
    professionalId: String(row.professional_id),
    serviceId: row.service_id ? String(row.service_id) : undefined,
    serviceName: servicesRow?.title || fallbackServiceName,
    clientName: String(row.client_name || ""),
    clientPhone: String(row.client_phone || ""),
    clientEmail: row.client_email ? String(row.client_email) : undefined,
    requestedDate: String(row.requested_date || ""),
    preferredPeriod: (row.preferred_period as PreferredPeriod) || "qualquer",
    preferredTime: row.preferred_time ? String(row.preferred_time) : undefined,
    triageSubmissionId: row.triage_submission_id ? String(row.triage_submission_id) : undefined,
    status: (row.status === "confirmed" ? "approved" : (row.status as PreReservationStatus)) || "pending",
    convertedAppointmentId: row.converted_appointment_id ? String(row.converted_appointment_id) : undefined,
    adminNotes: row.admin_notes ? String(row.admin_notes) : undefined,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || new Date().toISOString()),
  };
}

async function upsertClientRecord(
  client: SupabaseClient,
  input: {
    orgId?: string;
    name: string;
    phone: string;
    password?: string;
    email?: string;
    lastVisitAt?: string;
  }
): Promise<SalonClient | null> {
  const cleanPhone = normalizeBrazilianPhone(input.phone);
  if (!isValidBrazilianPhone(cleanPhone) || !input.name.trim()) {
    return null;
  }

  const orgId = resolveValidUuid(input.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
  const payload: Record<string, unknown> = {
    org_id: orgId,
    name: input.name.trim(),
    phone: cleanPhone,
    password_hash: input.password?.trim() || "123",
    email: input.email?.trim() || null,
    last_visit_at: input.lastVisitAt || null,
  };

  const { data, error } = await client
    .from("salon_clients")
    .upsert(payload, { onConflict: "phone" })
    .select("id, org_id, name, phone, email, notes, created_at, last_visit_at")
    .single();

  if (error || !data) {
    return null;
  }
  return mapSafeClientRow(data);
}

/**
 * 1. Lista horários ocupados para a vitrine pública SEM retornar dados pessoais (PII).
 */
export async function getPublicBusySlots(
  deps?: PublicServerDeps
): Promise<{ status: number; body: { appointments: Appointment[]; error?: string } }> {
  const client = getClient(deps);
  if (!client) {
    return { status: 200, body: { appointments: [] } };
  }

  try {
    const { data, error } = await client
      .from("appointments")
      .select(
        "id, org_id, professional_id, date, start_time, end_time, total_duration_min, status, is_uncommitted_quote, step_blocks"
      )
      .neq("status", "cancelled")
      .neq("status", "declined")
      .order("date", { ascending: true })
      .order("start_time", { ascending: true });

    if (error) {
      return { status: 500, body: { appointments: [], error: "Erro ao consultar disponibilidade." } };
    }

    const busySlots: Appointment[] = (data || [])
      .filter(
        (a: Record<string, any>) =>
          a.status !== "cancelled" &&
          a.status !== "declined" &&
          a.status !== "pending_proposal" &&
          a.status !== "uncommitted_quote" &&
          !a.is_uncommitted_quote
      )
      .map((a: Record<string, any>) => ({
        id: String(a.id),
        orgId: String(a.org_id || DEFAULT_ORG_ID),
        professionalId: String(a.professional_id || DEFAULT_GLEICY_ID),
        professionalName: "Gleicy Ronha",
        serviceTitle: "",
        clientName: "",
        clientPhone: "",
        date: String(a.date),
        startTime: String(a.start_time),
        endTime: String(a.end_time),
        totalDurationMin: Number(a.total_duration_min || 0),
        status: a.status,
        price: 0,
        paymentStatus: "pending",
        isUncommittedQuote: Boolean(a.is_uncommitted_quote),
        stepBlocks: Array.isArray(a.step_blocks) ? a.step_blocks : [],
        procedures: [],
        createdAt: "",
      }));

    return { status: 200, body: { appointments: busySlots } };
  } catch {
    return { status: 500, body: { appointments: [], error: "Erro ao consultar disponibilidade." } };
  }
}

/**
 * 2. Busca proposta individual por UUID para /proposta/[id].
 */
export async function getPublicProposalById(
  id?: string | null,
  deps?: PublicServerDeps
): Promise<{ status: number; body: { proposal?: LuxuryProposal; error?: string } }> {
  if (!id || !isUuid(id)) {
    return { status: 400, body: { error: "ID de proposta inválido." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  try {
    const { data, error } = await client
      .from("proposals")
      .select("*")
      .eq("id", id)
      .single();

    if (error || !data) {
      return { status: 404, body: { error: "Proposta não encontrada ou expirada." } };
    }

    return { status: 200, body: { proposal: mapProposalRow(data) } };
  } catch {
    return { status: 500, body: { error: "Erro ao carregar proposta." } };
  }
}

/**
 * 3. Registra a primeira visualização da proposta pela cliente.
 */
export async function recordPublicProposalFirstView(
  id?: string | null,
  deps?: PublicServerDeps
): Promise<{ status: number; body: { proposal?: LuxuryProposal | null; error?: string } }> {
  if (!id || !isUuid(id)) {
    return { status: 400, body: { error: "ID de proposta inválido." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  try {
    const now = new Date().toISOString();
    const { data, error } = await client
      .from("proposals")
      .update({ first_viewed_at: now })
      .eq("id", id)
      .is("first_viewed_at", null)
      .select("*")
      .maybeSingle();

    if (error) {
      return { status: 500, body: { error: "Erro ao registrar visualização." } };
    }

    return { status: 200, body: { proposal: data ? mapProposalRow(data) : null } };
  } catch {
    return { status: 500, body: { error: "Erro ao registrar visualização." } };
  }
}

/**
 * 4. Aprova proposta comercial e consolida o agendamento correspondente no servidor.
 */
export async function approvePublicProposal(
  id?: string | null,
  options?: { chosenDate?: string; chosenTime?: string },
  deps?: PublicServerDeps
): Promise<{ status: number; body: { success?: boolean; error?: string } }> {
  if (!id || !isUuid(id)) {
    return { status: 400, body: { error: "ID de proposta inválido." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  try {
    const { data: rawProp, error: propErr } = await client
      .from("proposals")
      .select("*")
      .eq("id", id)
      .single();

    if (propErr || !rawProp) {
      return { status: 404, body: { error: "Proposta não encontrada." } };
    }

    const prop = mapProposalRow(rawProp);
    const now = new Date().toISOString();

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
      const { data: triageRow } = await client
        .from("triage_submissions")
        .select("service_id")
        .eq("id", prop.triageSubmissionId)
        .maybeSingle();
      validServiceId = resolveValidUuid(triageRow?.service_id);
    }
    if (!validServiceId) {
      const { data: firstService } = await client
        .from("services")
        .select("id")
        .order("title", { ascending: true })
        .limit(1)
        .maybeSingle();
      validServiceId = resolveValidUuid(firstService?.id) || DEFAULT_SERVICE_ID;
    }

    const procedures: AppointmentProcedureItem[] = (prop.items || []).map((item) => ({
      id: item.id,
      serviceId: validServiceId || DEFAULT_SERVICE_ID,
      title: item.serviceTitle,
      durationMin: item.durationMin || 60,
      price: item.specialPrice ?? item.originalPrice ?? 0,
      isIncluded: Boolean(item.isIncluded ?? true),
    }));

    if (options?.chosenDate) {
      const nextDetails = prop.schedulingDetails
        ? { ...prop.schedulingDetails }
        : {
            status: "accepted_original" as const,
            originalDate: options.chosenDate,
            originalTime: options.chosenTime || "09:00",
          };

      nextDetails.clientChosenDate = options.chosenDate;
      nextDetails.confirmedDate = options.chosenDate;
      if (options.chosenTime) {
        nextDetails.clientChosenTime = options.chosenTime;
        nextDetails.confirmedTime = options.chosenTime;
      }

      const itemsToPersist = Array.isArray(prop.items) ? [...prop.items] : [];
      itemsToPersist.push({
        id: "__scheduling_envelope__",
        serviceTitle: "__scheduling_envelope__",
        originalPrice: 0,
        __isSchedulingEnvelope: true,
        schedulingDetails: nextDetails,
      } as any);

      await client
        .from("proposals")
        .update({
          status: "approved",
          approved_at: now,
          items: itemsToPersist,
        })
        .eq("id", id);
    } else {
      await client
        .from("proposals")
        .update({ status: "approved", approved_at: now })
        .eq("id", id);
    }

    const aptUpdate: Record<string, unknown> = {
      status: "confirmed",
      confirmed_at: now,
      payment_status: "paid",
      proposal_id: id,
      is_uncommitted_quote: false,
    };
    if (finalDate) aptUpdate.date = finalDate;
    if (finalTime) aptUpdate.start_time = finalTime;
    if (procedures.length > 0) aptUpdate.procedures = procedures;

    const { data: updatedApts } = await client
      .from("appointments")
      .update(aptUpdate)
      .eq("proposal_id", id)
      .select("id");

    let hadExistingApt = Boolean(updatedApts && updatedApts.length > 0);
    if (!hadExistingApt && prop.triageSubmissionId) {
      const { data: updatedByTriage } = await client
        .from("appointments")
        .update(aptUpdate)
        .eq("triage_submission_id", prop.triageSubmissionId)
        .select("id");
      if (updatedByTriage && updatedByTriage.length > 0) {
        hadExistingApt = true;
      }
    }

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

      const orgId = resolveValidUuid(prop.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
      const profId = resolveValidUuid(prop.professionalId, DEFAULT_GLEICY_ID) || DEFAULT_GLEICY_ID;

      const aptPayload: Record<string, unknown> = {
        org_id: orgId,
        professional_id: profId,
        service_id: validServiceId || DEFAULT_SERVICE_ID,
        service_title: serviceTitle,
        procedures,
        is_uncommitted_quote: false,
        client_name: prop.clientName,
        client_phone: normalizeBrazilianPhone(prop.clientPhone) || prop.clientPhone || "",
        client_email: prop.clientEmail || null,
        date: finalDate,
        start_time: finalTime,
        end_time: computedEndTime,
        total_duration_min: totalDurationMin,
        status: "confirmed",
        confirmed_at: now,
        price: Number(prop.totalWithDiscount || prop.pixTotal) || 0,
        payment_status: "paid",
        proposal_id: id,
        triage_submission_id: resolveValidUuid(prop.triageSubmissionId),
        step_blocks: stepBlocks,
      };

      const { data: existingApt } = await client
        .from("appointments")
        .select("id")
        .eq("org_id", orgId)
        .eq("date", finalDate)
        .eq("start_time", finalTime)
        .eq("client_name", prop.clientName)
        .neq("status", "cancelled")
        .neq("status", "declined")
        .maybeSingle();

      if (existingApt?.id) {
        aptPayload.id = existingApt.id;
      }

      await client.from("appointments").upsert(aptPayload);
    }

    if (prop.triageSubmissionId) {
      await client
        .from("triage_submissions")
        .update({ status: "approved", proposal_id: id })
        .eq("id", prop.triageSubmissionId);

      await client
        .from("pre_reservations")
        .update({ status: "converted", updated_at: now })
        .eq("triage_submission_id", prop.triageSubmissionId);
    }

    if (prop.clientPhone && finalDate) {
      await client
        .from("pre_reservations")
        .update({ status: "converted", updated_at: now })
        .eq("client_phone", prop.clientPhone)
        .eq("requested_date", finalDate);
    }

    return { status: 200, body: { success: true } };
  } catch {
    return { status: 500, body: { error: "Erro ao aprovar proposta." } };
  }
}

/**
 * 5. Cria agendamento direto ou orçamento sem compromisso pelo portal público.
 */
export async function createPublicAppointment(
  apt: Partial<Appointment>,
  deps?: PublicServerDeps
): Promise<{ status: number; body: { appointment?: Appointment; error?: string } }> {
  if (!apt || typeof apt !== "object") {
    return { status: 400, body: { error: "Dados do agendamento inválidos." } };
  }

  if (
    typeof apt.clientName !== "string" ||
    typeof apt.date !== "string" ||
    typeof apt.startTime !== "string" ||
    typeof apt.endTime !== "string" ||
    (apt.clientPhone !== undefined && apt.clientPhone !== null && typeof apt.clientPhone !== "string") ||
    (apt.serviceTitle !== undefined && apt.serviceTitle !== null && typeof apt.serviceTitle !== "string") ||
    (apt.clientEmail !== undefined && apt.clientEmail !== null && typeof apt.clientEmail !== "string") ||
    (apt.notes !== undefined && apt.notes !== null && typeof apt.notes !== "string")
  ) {
    return { status: 400, body: { error: "Formato inválido para os campos do agendamento." } };
  }

  const clientName = apt.clientName.trim();
  if (!clientName || !apt.date || !apt.startTime || !apt.endTime) {
    return { status: 400, body: { error: "Dados obrigatórios do agendamento não informados." } };
  }

  if (!isValidCalendarDate(apt.date)) {
    return { status: 400, body: { error: "Data do agendamento inválida. Use o formato YYYY-MM-DD." } };
  }

  if (!HHMM_REGEX.test(apt.startTime) || !HHMM_REGEX.test(apt.endTime)) {
    return { status: 400, body: { error: "Horário de início ou término inválido. Use HH:mm." } };
  }

  const startMin = parseHHmmToMinutes(apt.startTime);
  const endMin = parseHHmmToMinutes(apt.endTime);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) {
    return { status: 400, body: { error: "O horário de término deve ser posterior ao início." } };
  }

  const isQuote = Boolean(apt.isUncommittedQuote) || apt.status === "uncommitted_quote";

  let totalDurationMin = endMin - startMin;
  if (apt.totalDurationMin !== undefined && apt.totalDurationMin !== null) {
    const rawDuration: unknown = apt.totalDurationMin;
    const parsedDuration =
      typeof rawDuration === "number"
        ? rawDuration
        : typeof rawDuration === "string" && rawDuration.trim() !== ""
          ? Number(rawDuration)
          : NaN;
    if (!Number.isInteger(parsedDuration) || parsedDuration <= 0) {
      return { status: 400, body: { error: "Duração do agendamento inválida." } };
    }
    totalDurationMin = parsedDuration;
  }

  let price = 0;
  if (apt.price !== undefined && apt.price !== null) {
    const rawPrice: unknown = apt.price;
    const parsedPrice =
      typeof rawPrice === "number"
        ? rawPrice
        : typeof rawPrice === "string" && rawPrice.trim() !== ""
          ? Number(rawPrice)
          : NaN;
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      return { status: 400, body: { error: "Valor do agendamento inválido." } };
    }
    price = parsedPrice;
  }

  if (apt.stepBlocks !== undefined && apt.stepBlocks !== null) {
    if (!Array.isArray(apt.stepBlocks)) {
      return { status: 400, body: { error: "Blocos de etapas inválidos." } };
    }
    if (apt.stepBlocks.length > 0) {
      let hasActiveBlock = false;
      for (const block of apt.stepBlocks) {
        if (
          !block ||
          (block.type !== "active" && block.type !== "pause") ||
          typeof block.startTime !== "string" ||
          typeof block.endTime !== "string" ||
          !HHMM_REGEX.test(block.startTime) ||
          !HHMM_REGEX.test(block.endTime)
        ) {
          return { status: 400, body: { error: "Etapa de horário malformada em stepBlocks." } };
        }
        const blockStart = parseHHmmToMinutes(block.startTime);
        const blockEnd = parseHHmmToMinutes(block.endTime);
        if (
          !Number.isFinite(blockStart) ||
          !Number.isFinite(blockEnd) ||
          blockEnd <= blockStart ||
          blockStart < startMin ||
          blockEnd > endMin
        ) {
          return {
            status: 400,
            body: { error: "Etapa de horário fora do intervalo do agendamento em stepBlocks." },
          };
        }
        if (block.type === "active") {
          hasActiveBlock = true;
        }
      }
      if (!hasActiveBlock) {
        return {
          status: 400,
          body: { error: "O agendamento deve possuir ao menos uma etapa ativa." },
        };
      }
    }
  }

  const rawPhone = (apt.clientPhone || "").trim();
  const cleanPhone = rawPhone ? normalizeBrazilianPhone(rawPhone) : "";
  if (rawPhone && !isValidBrazilianPhone(cleanPhone)) {
    return { status: 400, body: { error: "Informe um WhatsApp válido com DDD (10 ou 11 dígitos)." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  const orgId = resolveValidUuid(apt.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
  const professionalId = resolveValidUuid(apt.professionalId, DEFAULT_GLEICY_ID) || DEFAULT_GLEICY_ID;
  const explicitServiceUuid = resolveValidUuid(apt.serviceId);
  const isNonDefaultServiceUuid = Boolean(
    explicitServiceUuid && explicitServiceUuid !== DEFAULT_SERVICE_ID
  );
  const serviceId = explicitServiceUuid || DEFAULT_SERVICE_ID;
  const rawTitle = typeof apt.serviceTitle === "string" ? apt.serviceTitle.trim() : "";
  const normalizedCandidateTitle = (rawTitle || "Atendimento Personalizado").toLowerCase();
  const forcedStatus: Appointment["status"] = isQuote ? "uncommitted_quote" : "pending_confirmation";
  const lockKey = `${orgId}:${professionalId}:${apt.date}`;

  return withPublicBookingLock(lockKey, async () => {
    try {
      const proposalId = resolveValidUuid(apt.proposalId);
      const triageSubmissionId = resolveValidUuid(apt.triageSubmissionId);
      const appointmentUuid = randomUUID();

      // Tenta RPC atômica no Postgres (pg_advisory_xact_lock + paridade 1:1) quando disponível
      if (!isQuote && typeof (client as any).rpc === "function") {
        const rpcRes = await (client as any).rpc("create_public_appointment_atomic", {
          p_org_id: orgId,
          p_professional_id: professionalId,
          p_service_id: serviceId,
          p_service_title: rawTitle || null,
          p_procedures: apt.procedures || [],
          p_is_uncommitted_quote: false,
          p_client_name: clientName,
          p_client_phone: cleanPhone,
          p_client_email: apt.clientEmail || null,
          p_date: apt.date,
          p_start_time: apt.startTime,
          p_end_time: apt.endTime,
          p_total_duration_min: totalDurationMin,
          p_price: price,
          p_payment_method: apt.paymentMethod || null,
          p_payment_status: apt.paymentStatus || "pending",
          p_proposal_id: proposalId,
          p_triage_submission_id: triageSubmissionId,
          p_step_blocks: apt.stepBlocks || [],
          p_notes: apt.notes || null,
          p_id: null,
        });

        if (!rpcRes?.error && rpcRes?.data) {
          const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
          if (row) {
            if (isValidBrazilianPhone(cleanPhone)) {
              await upsertClientRecord(client, {
                orgId,
                name: clientName,
                phone: cleanPhone,
                email: apt.clientEmail,
                lastVisitAt: apt.date ? `${apt.date}T10:00:00Z` : undefined,
              }).catch(() => {});
            }
            return { status: 200, body: { appointment: mapAppointmentRow(row) } };
          }
        }

        if (rpcRes?.error) {
          const errMsg = String(rpcRes.error.message || "");
          const errCode = String(rpcRes.error.code || "");
          if (errMsg.includes("SLOT_CONFLICT")) {
            return { status: 409, body: { error: SLOT_CONFLICT_MESSAGE } };
          }
          if (errMsg.includes("INVALID_STEP_BLOCKS")) {
            return { status: 400, body: { error: "Etapa de horário inválida em stepBlocks." } };
          }
          const isMissingRpc =
            errCode === "PGRST202" ||
            /could not find the function|does not exist|schema cache/i.test(errMsg);
          if (!isMissingRpc) {
            return { status: 500, body: { error: "Erro ao salvar agendamento." } };
          }
        }
      }

      if (!isQuote) {
        const { data: sameDayRows, error: fetchErr } = await client
          .from("appointments")
          .select("*")
          .eq("professional_id", professionalId)
          .eq("date", apt.date!)
          .neq("status", "cancelled")
          .neq("status", "declined");

        if (fetchErr) {
          return { status: 500, body: { error: "Erro ao verificar disponibilidade do horário." } };
        }

        const blockingAppointments = (sameDayRows || [])
          .map(mapAppointmentRow)
          .filter(
            (existing) =>
              existing.status !== "cancelled" &&
              existing.status !== "declined" &&
              existing.status !== "pending_proposal" &&
              existing.status !== "uncommitted_quote" &&
              !existing.isUncommittedQuote
          );

        // Idempotência para duplo envio exato pelo mesmo cliente no mesmo intervalo/serviço pendente
        const idempotentMatch = blockingAppointments.find((existing) => {
          if (existing.status !== "pending_confirmation") return false;
          if (existing.orgId !== orgId) return false;
          if (existing.date !== apt.date) return false;
          if (existing.startTime !== apt.startTime || existing.endTime !== apt.endTime) return false;

          const sameClient = cleanPhone
            ? Boolean(existing.clientPhone) && phonesMatch(existing.clientPhone, cleanPhone)
            : !existing.clientPhone &&
              existing.clientName.trim().toLowerCase() === clientName.toLowerCase();
          if (!sameClient) return false;

          const existingNormalizedTitle = (
            (existing.serviceTitle || "").trim() || "Atendimento Personalizado"
          ).toLowerCase();
          if (existingNormalizedTitle !== normalizedCandidateTitle) return false;

          if (isNonDefaultServiceUuid && existing.serviceId !== explicitServiceUuid) {
            return false;
          }
          return true;
        });

        if (idempotentMatch) {
          return { status: 200, body: { appointment: idempotentMatch } };
        }

        const conflict = hasAppointmentSlotConflict(
          {
            professionalId,
            date: apt.date!,
            startTime: apt.startTime!,
            endTime: apt.endTime!,
            stepBlocks: apt.stepBlocks,
          },
          blockingAppointments
        );

        if (conflict.hasConflict) {
          return { status: 409, body: { error: SLOT_CONFLICT_MESSAGE } };
        }
      }

      const payload: Record<string, unknown> = {
        id: appointmentUuid,
        org_id: orgId,
        professional_id: professionalId,
        service_id: serviceId,
        service_title: rawTitle || null,
        procedures: apt.procedures || [],
        is_uncommitted_quote: isQuote,
        client_name: clientName,
        client_phone: cleanPhone,
        client_email: apt.clientEmail || null,
        date: apt.date,
        start_time: apt.startTime,
        end_time: apt.endTime,
        total_duration_min: totalDurationMin,
        status: forcedStatus,
        price,
        payment_method: apt.paymentMethod || null,
        payment_status: apt.paymentStatus || "pending",
        proposal_id: proposalId,
        triage_submission_id: triageSubmissionId,
        step_blocks: apt.stepBlocks || [],
        notes: apt.notes || null,
      };

      const { data, error } = await client
        .from("appointments")
        .insert(payload)
        .select("*")
        .single();

      if (error || !data) {
        return { status: 500, body: { error: "Erro ao salvar agendamento." } };
      }

      if (isValidBrazilianPhone(cleanPhone)) {
        await upsertClientRecord(client, {
          orgId,
          name: clientName,
          phone: cleanPhone,
          email: apt.clientEmail,
          lastVisitAt: apt.date ? `${apt.date}T10:00:00Z` : undefined,
        }).catch(() => {});
      }

      return { status: 200, body: { appointment: mapAppointmentRow(data) } };
    } catch {
      return { status: 500, body: { error: "Erro ao salvar agendamento." } };
    }
  });
}

/**
 * 6. Registra submissão de triagem anamnese pelo portal público.
 */
export async function createPublicTriageSubmission(
  sub: Partial<TriageSubmission>,
  deps?: PublicServerDeps
): Promise<{ status: number; body: { submission?: TriageSubmission; error?: string } }> {
  const clientName = (sub.clientName || "").trim();
  const cleanPhone = normalizeBrazilianPhone(sub.clientPhone);

  if (!clientName) {
    return { status: 400, body: { error: "Informe seu nome completo." } };
  }
  if (!isValidBrazilianPhone(cleanPhone)) {
    return { status: 400, body: { error: "Informe um WhatsApp válido com DDD (10 ou 11 dígitos)." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  try {
    const orgId = resolveValidUuid(sub.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
    const payload: Record<string, unknown> = {
      org_id: orgId,
      form_id: resolveValidUuid(sub.formId, DEFAULT_TRIAGE_FORM_ID) || DEFAULT_TRIAGE_FORM_ID,
      service_id: resolveValidUuid(sub.serviceId),
      client_name: clientName,
      client_phone: cleanPhone,
      client_email: sub.clientEmail || null,
      preferred_date: sub.preferredDate || null,
      preferred_time_slot: sub.preferredTimeSlot ? sub.preferredTimeSlot.slice(0, 30) : null,
      answers: Array.isArray(sub.answers) ? sub.answers : [],
      photos: sub.photos && typeof sub.photos === "object" ? sub.photos : {},
      status: sub.status || "pending_review",
      proposal_id: resolveValidUuid(sub.proposalId),
    };

    if (isUuid(sub.id)) {
      payload.id = sub.id;
    }

    const { data, error } = await client
      .from("triage_submissions")
      .upsert(payload)
      .select("*")
      .single();

    if (error || !data) {
      return { status: 500, body: { error: "Erro ao salvar submissão de triagem." } };
    }

    await upsertClientRecord(client, {
      orgId,
      name: clientName,
      phone: cleanPhone,
      email: sub.clientEmail,
    }).catch(() => {});

    const savedSubmission: TriageSubmission = {
      id: String(data.id),
      orgId,
      formId: String(data.form_id || payload.form_id),
      serviceId: data.service_id || sub.serviceId,
      serviceTitle: sub.serviceTitle || "Transformação Personalizada",
      clientName,
      clientPhone: cleanPhone,
      clientEmail: sub.clientEmail,
      preferredDate: sub.preferredDate,
      preferredTimeSlot: sub.preferredTimeSlot,
      answers: Array.isArray(sub.answers) ? sub.answers : [],
      photos: sub.photos || {},
      status: data.status || sub.status || "pending_review",
      submittedAt: String(data.submitted_at || sub.submittedAt || new Date().toISOString()),
      proposalId: data.proposal_id || sub.proposalId,
    };

    return { status: 200, body: { submission: savedSubmission } };
  } catch {
    return { status: 500, body: { error: "Erro ao salvar submissão de triagem." } };
  }
}

/**
 * 7. Cria pré-reserva pública com deduplicação por telefone e data.
 */
export async function createPublicPreReservation(
  pr: Partial<Omit<PreReservation, "id" | "createdAt" | "updatedAt">> & { reason?: string },
  deps?: PublicServerDeps
): Promise<{ status: number; body: { preReservation?: PreReservation; error?: string } }> {
  const clientName = (pr.clientName || "").trim();
  const cleanPhone = normalizeBrazilianPhone(pr.clientPhone);

  if (!clientName || !pr.requestedDate) {
    return { status: 400, body: { error: "Nome e data desejada são obrigatórios." } };
  }
  if (!isValidBrazilianPhone(cleanPhone)) {
    return { status: 400, body: { error: "Informe um WhatsApp válido com DDD (10 ou 11 dígitos)." } };
  }

  const client = getClient(deps);
  if (!client) {
    return { status: 503, body: { error: "Serviço de banco de dados indisponível." } };
  }

  try {
    const validOrgId = resolveValidUuid(pr.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
    const validProfId = resolveValidUuid(pr.professionalId, DEFAULT_GLEICY_ID) || DEFAULT_GLEICY_ID;
    const validSrvId = resolveValidUuid(pr.serviceId);

    const { data: sameDayPre } = await client
      .from("pre_reservations")
      .select("id, client_phone")
      .eq("org_id", validOrgId)
      .eq("requested_date", pr.requestedDate)
      .neq("status", "declined");

    const existingPre = (sameDayPre || []).find((row: { id: string; client_phone?: string | null }) =>
      phonesMatch(row.client_phone, cleanPhone)
    );

    const prePayload: Record<string, unknown> = {
      org_id: validOrgId,
      professional_id: validProfId,
      service_id: validSrvId || null,
      client_name: clientName,
      client_phone: cleanPhone,
      client_email: pr.clientEmail || null,
      requested_date: pr.requestedDate,
      preferred_period: pr.preferredPeriod || "qualquer",
      preferred_time: pr.preferredTime || null,
      triage_submission_id: resolveValidUuid(pr.triageSubmissionId) || null,
      admin_notes: pr.reason || pr.adminNotes || null,
      status: "pending",
    };

    if (existingPre?.id) {
      prePayload.id = existingPre.id;
    }

    const { data, error } = await client
      .from("pre_reservations")
      .upsert(prePayload)
      .select("*, services(title)")
      .single();

    if (error || !data) {
      return { status: 500, body: { error: "Erro ao registrar pré-reserva." } };
    }

    await upsertClientRecord(client, {
      orgId: validOrgId,
      name: clientName,
      phone: cleanPhone,
      email: pr.clientEmail,
    }).catch(() => {});

    return {
      status: 200,
      body: { preReservation: mapPreReservationRow(data, pr.serviceName) },
    };
  } catch {
    return { status: 500, body: { error: "Erro ao registrar pré-reserva." } };
  }
}

/**
 * 8. Autenticação e registro da cliente no servidor, sem expor password_hash.
 */
export async function handlePublicClientAuth(
  payload: {
    action?: "login" | "register";
    phone?: string | null;
    password?: string | null;
    name?: string | null;
    email?: string | null;
    orgId?: string | null;
    lastVisitAt?: string | null;
    lastServiceTitle?: string | null;
  },
  deps?: PublicServerDeps
): Promise<{
  status: number;
  body: { success: boolean; client?: SalonClient; message?: string };
}> {
  const action = payload.action || "login";
  const cleanPhone = normalizeBrazilianPhone(payload.phone);

  if (!isValidBrazilianPhone(cleanPhone)) {
    return {
      status: 400,
      body: {
        success: false,
        message: "Informe um telefone válido com DDD (mínimo 10 dígitos).",
      },
    };
  }

  const client = getClient(deps);
  if (!client) {
    return {
      status: 503,
      body: {
        success: false,
        message: "Serviço de autenticação indisponível no momento.",
      },
    };
  }

  try {
    if (action === "login") {
      const { data: rows, error } = await client
        .from("salon_clients")
        .select("id, org_id, name, phone, password_hash, email, notes, created_at, last_visit_at");

      if (error) {
        return {
          status: 500,
          body: { success: false, message: "Erro ao consultar cadastro da cliente." },
        };
      }

      const matched = (rows || []).find((row: Record<string, any>) =>
        phonesMatch(row.phone, cleanPhone)
      );

      if (!matched) {
        return {
          status: 404,
          body: {
            success: false,
            message: "Telefone não cadastrado. Por favor, crie seu cadastro com nome e senha.",
          },
        };
      }

      const providedPassword = payload.password ? String(payload.password) : "";
      if (providedPassword && matched.password_hash && matched.password_hash !== providedPassword) {
        return {
          status: 401,
          body: {
            success: false,
            message: "Senha incorreta. Verifique e tente novamente.",
          },
        };
      }

      return {
        status: 200,
        body: {
          success: true,
          client: mapSafeClientRow(matched),
        },
      };
    }

    const name = (payload.name || "").trim();
    if (!name) {
      return {
        status: 400,
        body: { success: false, message: "Informe seu nome completo." },
      };
    }

    const orgId = resolveValidUuid(payload.orgId, DEFAULT_ORG_ID) || DEFAULT_ORG_ID;
    const upsertPayload: Record<string, unknown> = {
      org_id: orgId,
      name,
      phone: cleanPhone,
      password_hash: payload.password?.trim() || "123",
      email: payload.email?.trim() || null,
      last_visit_at: payload.lastVisitAt || null,
    };

    const { data, error } = await client
      .from("salon_clients")
      .upsert(upsertPayload, { onConflict: "phone" })
      .select("id, org_id, name, phone, email, notes, created_at, last_visit_at")
      .single();

    if (error || !data) {
      return {
        status: 500,
        body: { success: false, message: "Erro ao salvar cadastro da cliente." },
      };
    }

    return {
      status: 200,
      body: {
        success: true,
        client: mapSafeClientRow(data, {
          lastServiceTitle: payload.lastServiceTitle || undefined,
        }),
      },
    };
  } catch {
    return {
      status: 500,
      body: { success: false, message: "Erro ao processar autenticação da cliente." },
    };
  }
}
