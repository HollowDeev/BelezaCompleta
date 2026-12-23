import type { SupabaseClient } from "@supabase/supabase-js";
import { Appointment } from "@/types/appointment";
import { LuxuryProposal } from "@/types/proposal";
import { CancellationRequest } from "@/types/cancellation";
import { mapCancellationRow } from "@/lib/cancellationRequests";
import { isPlaceholderBrazilianPhone, normalizeBrazilianPhone, phonesMatch } from "@/lib/phone";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { SalonStore } from "@/lib/storage/localStore";

export interface ClientPortalLookupPayload {
  error?: string;
  appointments: Appointment[];
  proposals: LuxuryProposal[];
  cancellationRequests?: CancellationRequest[];
}

export interface ClientPortalLookupResponse {
  status: number;
  body: ClientPortalLookupPayload;
}

export interface ClientPortalLookupDeps {
  supabaseClient?: SupabaseClient | null;
  fallbackGetAppointments?: (normalizedPhone: string) => Promise<Appointment[]> | Appointment[];
  fallbackGetProposals?: (normalizedPhone: string) => Promise<LuxuryProposal[]> | LuxuryProposal[];
}

export function mapProposalRow(p: any): LuxuryProposal {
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
    items,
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

export function mapAppointmentRow(a: any): Appointment {
  return {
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
  };
}

export async function lookupClientPortalRecords(
  phone?: string | null,
  deps?: ClientPortalLookupDeps
): Promise<ClientPortalLookupResponse> {
  const normalized = normalizeBrazilianPhone(phone);
  if (normalized.length < 10 || isPlaceholderBrazilianPhone(normalized)) {
    return {
      status: 400,
      body: {
        error: "Informe um telefone válido com DDD (mínimo 10 dígitos).",
        appointments: [],
        proposals: [],
      },
    };
  }

  const supabaseClient =
    deps && "supabaseClient" in deps ? deps.supabaseClient : createServerSupabaseClient();

  if (supabaseClient) {
    try {
      const last4 = normalized.slice(-4);
      const last4Pattern = `%${last4.split("").join("%")}%`;

      const [aptsRes, propsRes] = await Promise.all([
        supabaseClient
          .from("appointments")
          .select("*, profiles(name), services(title)")
          .ilike("client_phone", last4Pattern)
          .order("date", { ascending: true })
          .order("start_time", { ascending: true }),
        supabaseClient
          .from("proposals")
          .select("*")
          .ilike("client_phone", last4Pattern)
          .order("created_at", { ascending: false }),
      ]);

      let cancelRows: any[] = [];
      try {
        const cancelRes = await supabaseClient
          .from("cancellation_requests")
          .select("*")
          .order("created_at", { ascending: false });
        if (!cancelRes.error && Array.isArray(cancelRes.data)) {
          cancelRows = cancelRes.data;
        }
      } catch {
        // Ignora se a tabela cancellation_requests ainda não existir ou em mocks legados
      }

      if (aptsRes.error || propsRes.error) {
        console.error("Server client-portal lookup error:", {
          appointmentsError: aptsRes.error,
          proposalsError: propsRes.error,
        });
        return {
          status: 500,
          body: {
            error: "Erro ao consultar registros no servidor.",
            appointments: [],
            proposals: [],
          },
        };
      }

      const appointments = (aptsRes.data || [])
        .map((row: any) => mapAppointmentRow(row))
        .filter((apt) => phonesMatch(apt.clientPhone, normalized));

      const proposals = (propsRes.data || [])
        .map((row: any) => mapProposalRow(row))
        .filter((prop) => phonesMatch(prop.clientPhone, normalized));

      const cancellationRequests = cancelRows
        .map((row: any) => mapCancellationRow(row))
        .filter((req) => phonesMatch(req.clientPhone, normalized));

      return {
        status: 200,
        body: { appointments, proposals, cancellationRequests },
      };
    } catch (err) {
      console.error("Unexpected error in lookupClientPortalRecords:", err);
      return {
        status: 500,
        body: {
          error: "Erro interno ao consultar registros.",
          appointments: [],
          proposals: [],
        },
      };
    }
  }

  const rawAppointments = deps?.fallbackGetAppointments
    ? await deps.fallbackGetAppointments(normalized)
    : SalonStore.getAppointmentsByClientPhone(normalized);

  const rawProposals = deps?.fallbackGetProposals
    ? await deps.fallbackGetProposals(normalized)
    : SalonStore.getProposalsByClientPhone(normalized);

  const appointments = (rawAppointments || []).filter((apt) =>
    phonesMatch(apt.clientPhone, normalized)
  );
  const proposals = (rawProposals || []).filter((prop) =>
    phonesMatch(prop.clientPhone, normalized)
  );

  const cancellationRequests = SalonStore.getCancellationRequestsByClientPhone(normalized);

  return {
    status: 200,
    body: { appointments, proposals, cancellationRequests },
  };
}
