import type { SupabaseClient } from "@supabase/supabase-js";
import { Appointment, AppointmentStatus } from "@/types/appointment";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { SalonStore } from "@/lib/storage/localStore";
import { mapAppointmentRow } from "@/lib/clientPortalLookup";
import { formatBRL, generateWhatsAppLink } from "@/lib/utils";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import {
  DEFAULT_CONFIRMATION_MESSAGE,
  interpolateMessageTokens,
} from "@/lib/whatsapp/confirmation";
import { withAppointmentLock } from "@/lib/cancellationRequests";

export interface AppointmentConfirmationDeps {
  supabaseClient?: SupabaseClient | null;
  now?: () => Date;
  sendWhatsAppViaEvolution?: (
    phone: string,
    text: string
  ) => Promise<{ success: boolean; messageId?: string }>;
}

function getClient(deps?: AppointmentConfirmationDeps): SupabaseClient | null {
  if (deps && "supabaseClient" in deps) {
    return deps.supabaseClient ?? null;
  }
  return createServerSupabaseClient();
}

function formatDateBr(dateStr?: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

export function buildAppointmentConfirmationWhatsAppMessage(
  apt: Pick<Appointment, "clientName" | "serviceTitle" | "date" | "startTime" | "price">,
  customTemplate?: string
): string {
  const template = (customTemplate || "").trim() || DEFAULT_CONFIRMATION_MESSAGE;
  return interpolateMessageTokens(template, {
    cliente: apt.clientName || "Cliente",
    servico: apt.serviceTitle || "Atendimento Personalizado",
    data: apt.date || "",
    horario: apt.startTime || "",
    valor: formatBRL(Number(apt.price) || 0),
  });
}

export function buildAppointmentDeclineWhatsAppMessage(
  apt: Pick<Appointment, "clientName" | "serviceTitle" | "date" | "startTime">,
  declineReason?: string
): string {
  const firstName = (apt.clientName || "Cliente").trim().split(/\s+/)[0] || "Cliente";
  const serviceLabel = (apt.serviceTitle || "atendimento").trim();
  const dateLabel = formatDateBr(apt.date);
  const timeLabel = apt.startTime || "";
  const trimmedReason = (declineReason || "").trim();

  if (trimmedReason) {
    return (
      `Olá, ${firstName}! Aqui é da equipe da Gleicy Ronha. Sobre a sua solicitação de agendamento para *${serviceLabel}* no dia *${dateLabel}* às *${timeLabel}*, infelizmente não conseguimos confirmar este horário.\n\n` +
      `Motivo: ${trimmedReason}\n\n` +
      `Se quiser escolher outro dia ou horário disponível, estaremos à disposição!`
    );
  }

  return (
    `Olá, ${firstName}! Aqui é da equipe da Gleicy Ronha. Sobre a sua solicitação de agendamento para *${serviceLabel}* no dia *${dateLabel}* às *${timeLabel}*, infelizmente não conseguimos confirmar este horário no momento.\n\n` +
    `Por favor, responda por aqui ou acesse nossa agenda para escolher outro horário disponível!`
  );
}

export async function listPendingConfirmations(
  statusFilter: AppointmentStatus | "all" = "pending_confirmation",
  deps?: AppointmentConfirmationDeps
): Promise<{
  status: number;
  body: { appointments: Appointment[]; error?: string };
}> {
  const client = getClient(deps);

  if (!client) {
    const all = SalonStore.getAppointments();
    const filtered =
      statusFilter === "all"
        ? all.filter((a) => !a.isUncommittedQuote && a.status !== "uncommitted_quote")
        : all.filter((a) => a.status === statusFilter);
    return {
      status: 200,
      body: { appointments: filtered },
    };
  }

  try {
    let query = client
      .from("appointments")
      .select("*, profiles(name), services(title)")
      .order("date", { ascending: true })
      .order("start_time", { ascending: true });

    if (statusFilter !== "all") {
      query = query.eq("status", statusFilter);
    }

    const { data, error } = await query;
    if (error) {
      return {
        status: 500,
        body: { appointments: [], error: error.message || "Erro ao listar agendamentos pendentes." },
      };
    }

    const appointments = (data || [])
      .map(mapAppointmentRow)
      .filter((a: Appointment) =>
        statusFilter === "all"
          ? !a.isUncommittedQuote && a.status !== "uncommitted_quote"
          : true
      );

    return {
      status: 200,
      body: { appointments },
    };
  } catch (err: any) {
    console.error("Erro inesperado em listPendingConfirmations:", err);
    return {
      status: 500,
      body: { appointments: [], error: "Erro interno ao listar confirmações pendentes." },
    };
  }
}

export async function reviewPendingAppointment(
  payload: {
    appointmentId?: string | null;
    decision?: "confirm" | "confirmed" | "decline" | "declined" | string;
    declineReason?: string | null;
    reviewedBy?: string | null;
    sendWhatsappViaApi?: boolean;
  },
  deps?: AppointmentConfirmationDeps
): Promise<{
  status: number;
  body: {
    success: boolean;
    appointment?: Appointment;
    whatsappLink?: string;
    whatsappMessage?: string;
    whatsappApiSent?: boolean;
    error?: string;
  };
}> {
  const appointmentId = (payload.appointmentId || "").trim();
  if (!appointmentId) {
    return {
      status: 400,
      body: { success: false, error: "ID do agendamento não informado." },
    };
  }

  let normalizedDecision: "confirmed" | "declined" | null = null;
  if (payload.decision === "confirm" || payload.decision === "confirmed") {
    normalizedDecision = "confirmed";
  } else if (payload.decision === "decline" || payload.decision === "declined") {
    normalizedDecision = "declined";
  }

  if (!normalizedDecision) {
    return {
      status: 400,
      body: { success: false, error: "Decisão inválida. Use 'confirm' ou 'decline'." },
    };
  }

  const trimmedReason = (payload.declineReason || "").trim();
  const reviewedBy = (payload.reviewedBy || "Gleicy Ronha").trim() || "Gleicy Ronha";
  const nowIso = (deps?.now ? deps.now() : new Date()).toISOString();
  const client = getClient(deps);

  return withAppointmentLock(appointmentId, async () => {
    let updatedApt: Appointment | null = null;
    let orgConfirmationTemplate: string | undefined;

    if (!client) {
      const existing = SalonStore.getAppointments().find((a) => a.id === appointmentId);
      if (!existing) {
        return {
          status: 404,
          body: { success: false, error: "Agendamento não encontrado." },
        };
      }

      if (existing.status !== "pending_confirmation") {
        return {
          status: 409,
          body: {
            success: false,
            error: "Este agendamento não está mais aguardando confirmação.",
          },
        };
      }

      const pendingCancellations = SalonStore.getCancellationRequests("pending").filter(
        (r) => r.appointmentId === appointmentId
      );

      if (normalizedDecision === "confirmed" && pendingCancellations.length > 0) {
        return {
          status: 409,
          body: {
            success: false,
            error:
              "Existe uma solicitação de cancelamento pendente da cliente para este horário. Analise o cancelamento antes de confirmar.",
          },
        };
      }

      updatedApt =
        normalizedDecision === "confirmed"
          ? {
              ...existing,
              status: "confirmed",
              confirmedAt: nowIso,
              reviewedAt: nowIso,
              reviewedBy,
              declineReason: undefined,
            }
          : {
              ...existing,
              status: "declined",
              declinedAt: nowIso,
              reviewedAt: nowIso,
              reviewedBy,
              declineReason: trimmedReason || undefined,
            };

      SalonStore.saveAppointment(updatedApt);

      if (normalizedDecision === "declined" && pendingCancellations.length > 0) {
        for (const cr of pendingCancellations) {
          SalonStore.updateCancellationRequest(cr.id, {
            status: "rejected",
            adminResponse:
              "Solicitação encerrada automaticamente porque o agendamento pendente foi recusado pela profissional.",
            reviewedBy,
            reviewedAt: nowIso,
          });
        }
      }

      orgConfirmationTemplate =
        SalonStore.getOrganization()?.settings?.defaultConfirmationMessage;
    } else {
      try {
        const { data: existing, error: fetchErr } = await client
          .from("appointments")
          .select("*, profiles(name), services(title)")
          .eq("id", appointmentId)
          .single();

        if (fetchErr || !existing) {
          return {
            status: 404,
            body: { success: false, error: "Agendamento não encontrado." },
          };
        }

        if (existing.status !== "pending_confirmation") {
          return {
            status: 409,
            body: {
              success: false,
              error: "Este agendamento não está mais aguardando confirmação.",
            },
          };
        }

        let pendingCancellations: any[] = [];
        try {
          const { data: cancelRows } = await client
            .from("cancellation_requests")
            .select("id, status")
            .eq("appointment_id", appointmentId)
            .eq("status", "pending");
          if (Array.isArray(cancelRows)) {
            pendingCancellations = cancelRows;
          }
        } catch {
          // Ignora caso mock não possua tabela cancellation_requests
        }

        if (normalizedDecision === "confirmed" && pendingCancellations.length > 0) {
          return {
            status: 409,
            body: {
              success: false,
              error:
                "Existe uma solicitação de cancelamento pendente da cliente para este horário. Analise o cancelamento antes de confirmar.",
            },
          };
        }

        if (normalizedDecision === "confirmed" && existing.org_id) {
          try {
            const orgQuery = client
              .from("organizations")
              .select("settings")
              .eq("id", existing.org_id);
            const orgRes =
              typeof (orgQuery as any).maybeSingle === "function"
                ? await (orgQuery as any).maybeSingle()
                : await (orgQuery as any).single();
            orgConfirmationTemplate = orgRes?.data?.settings?.defaultConfirmationMessage;
          } catch {
            // Fallback seguro para DEFAULT_CONFIRMATION_MESSAGE
          }
        }

        const updatePayload =
          normalizedDecision === "confirmed"
            ? {
                status: "confirmed",
                confirmed_at: nowIso,
                reviewed_at: nowIso,
                reviewed_by: reviewedBy,
                decline_reason: null,
              }
            : {
                status: "declined",
                declined_at: nowIso,
                reviewed_at: nowIso,
                reviewed_by: reviewedBy,
                decline_reason: trimmedReason || null,
              };

        const { data: updatedRow, error: updateErr } = await client
          .from("appointments")
          .update(updatePayload)
          .eq("id", appointmentId)
          .eq("status", "pending_confirmation")
          .select("*, profiles(name), services(title)")
          .single();

        if (updateErr || !updatedRow) {
          return {
            status: 409,
            body: {
              success: false,
              error: "Este agendamento já foi atualizado por outra ação.",
            },
          };
        }

        if (normalizedDecision === "declined") {
          try {
            await client
              .from("cancellation_requests")
              .update({
                status: "rejected",
                admin_response:
                  "Solicitação encerrada automaticamente porque o agendamento pendente foi recusado pela profissional.",
                reviewed_by: reviewedBy,
                reviewed_at: nowIso,
                updated_at: nowIso,
              })
              .eq("appointment_id", appointmentId)
              .eq("status", "pending");
          } catch {
            // Ignora erro caso tabela não exista em mock simples
          }
        }

        updatedApt = mapAppointmentRow(updatedRow);
      } catch (err: any) {
        console.error("Erro inesperado em reviewPendingAppointment:", err);
        return {
          status: 500,
          body: { success: false, error: "Erro interno ao processar decisão do agendamento." },
        };
      }
    }

    const whatsappMessage =
      normalizedDecision === "confirmed"
        ? buildAppointmentConfirmationWhatsAppMessage(updatedApt, orgConfirmationTemplate)
        : buildAppointmentDeclineWhatsAppMessage(updatedApt, trimmedReason);

    const whatsappLink = updatedApt.clientPhone
      ? generateWhatsAppLink(updatedApt.clientPhone, whatsappMessage)
      : "";

    let whatsappApiSent = false;
    if (payload.sendWhatsappViaApi && updatedApt.clientPhone) {
      try {
        const sender =
          deps?.sendWhatsAppViaEvolution ||
          ((phone: string, text: string) =>
            EvolutionWhatsAppService.sendTextMessage(phone, text));
        const res = await sender(updatedApt.clientPhone, whatsappMessage);
        whatsappApiSent = Boolean(res?.success);
      } catch (e) {
        console.warn("Falha opcional no envio via Evolution API:", e);
      }
    }

    return {
      status: 200,
      body: {
        success: true,
        appointment: updatedApt,
        whatsappLink,
        whatsappMessage,
        whatsappApiSent,
      },
    };
  });
}
