import type { SupabaseClient } from "@supabase/supabase-js";
import { Appointment, AppointmentStatus } from "@/types/appointment";
import {
  CancellationRequest,
  CancellationRequestStatus,
} from "@/types/cancellation";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { SalonStore } from "@/lib/storage/localStore";
import { DEFAULT_ORG_ID, resolveValidUuid } from "@/lib/supabase/api";
import {
  isValidBrazilianPhone,
  normalizeBrazilianPhone,
  phonesMatch,
} from "@/lib/phone";
import { generateWhatsAppLink } from "@/lib/utils";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";

export interface CancellationServerDeps {
  supabaseClient?: SupabaseClient | null;
  now?: () => Date;
  sendWhatsAppViaEvolution?: (
    phone: string,
    text: string
  ) => Promise<{ success: boolean; messageId?: string }>;
}

export const CANCELLABLE_STATUSES: ReadonlySet<AppointmentStatus> = new Set([
  "pending_triage",
  "pending_confirmation",
  "pending_proposal",
  "proposal_sent",
  "confirmed",
  "uncommitted_quote",
]);

const appointmentLocks = new Map<string, Promise<void>>();

export async function withAppointmentLock<T>(
  appointmentId: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = (appointmentId || "").trim() || "__global__";
  const prev = appointmentLocks.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => current);
  appointmentLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (appointmentLocks.get(key) === tail) {
      appointmentLocks.delete(key);
    }
  }
}

export function mapCancellationRow(row: Record<string, any>): CancellationRequest {
  const apt = row.appointments as Record<string, any> | null | undefined;
  return {
    id: String(row.id),
    orgId: String(row.org_id || DEFAULT_ORG_ID),
    appointmentId: String(row.appointment_id),
    clientName: String(row.client_name || apt?.client_name || ""),
    clientPhone: String(row.client_phone || apt?.client_phone || ""),
    reason: String(row.reason || ""),
    status: (row.status as CancellationRequestStatus) || "pending",
    adminResponse: row.admin_response ? String(row.admin_response) : undefined,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : undefined,
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : undefined,
    createdAt: String(row.created_at || new Date().toISOString()),
    updatedAt: String(row.updated_at || row.created_at || new Date().toISOString()),
    appointmentDate: row.appointment_date
      ? String(row.appointment_date)
      : apt?.date
        ? String(apt.date)
        : undefined,
    appointmentStartTime: row.appointment_start_time
      ? String(row.appointment_start_time)
      : apt?.start_time
        ? String(apt.start_time)
        : undefined,
    appointmentEndTime: row.appointment_end_time
      ? String(row.appointment_end_time)
      : apt?.end_time
        ? String(apt.end_time)
        : undefined,
    appointmentServiceTitle: row.appointment_service_title
      ? String(row.appointment_service_title)
      : apt?.service_title
        ? String(apt.service_title)
        : undefined,
    appointmentPrice:
      row.appointment_price !== undefined && row.appointment_price !== null
        ? Number(row.appointment_price)
        : apt?.price !== undefined && apt?.price !== null
          ? Number(apt.price)
          : undefined,
    appointmentStatus: apt?.status ? String(apt.status) : undefined,
  };
}

export function parseAppointmentDateTime(
  dateStr?: string,
  timeStr?: string
): Date | null {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const [year, month, day] = dateStr.split("-").map(Number);
  const [hour, minute] = (timeStr || "09:00").split(":").map(Number);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }
  return new Date(
    year,
    month - 1,
    day,
    Number.isFinite(hour) ? hour : 9,
    Number.isFinite(minute) ? minute : 0,
    0,
    0
  );
}

export interface CountdownInfo {
  label: string;
  urgency: "critical" | "warning" | "normal" | "expired";
  diffMs: number;
  isPast: boolean;
}

export function formatTimeUntilAppointment(
  dateStr?: string,
  timeStr?: string,
  nowDate: Date = new Date()
): CountdownInfo {
  const target = parseAppointmentDateTime(dateStr, timeStr);
  if (!target) {
    return {
      label: "Data indisponível",
      urgency: "normal",
      diffMs: 0,
      isPast: false,
    };
  }

  const diffMs = target.getTime() - nowDate.getTime();
  if (diffMs <= 0) {
    return {
      label: "Horário já passou",
      urgency: "expired",
      diffMs,
      isPast: true,
    };
  }

  const totalMinutes = Math.floor(diffMs / 60000);
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  const remMinutes = totalMinutes % 60;

  let label: string;
  if (days >= 1) {
    label = remHours > 0 ? `Faltam ${days}d ${remHours}h` : `Faltam ${days}d`;
  } else if (totalHours >= 1) {
    label =
      remMinutes > 0
        ? `Faltam ${totalHours}h ${remMinutes}min`
        : `Faltam ${totalHours}h`;
  } else {
    label = `Faltam ${Math.max(1, totalMinutes)}min`;
  }

  const urgency: CountdownInfo["urgency"] =
    totalHours < 24 ? "critical" : totalHours < 48 ? "warning" : "normal";

  return { label, urgency, diffMs, isPast: false };
}

export function canRequestCancellation(
  appointment: Pick<Appointment, "id" | "status" | "date" | "startTime">,
  existingRequests: Pick<CancellationRequest, "appointmentId" | "status">[] = [],
  nowDate: Date = new Date()
): { allowed: boolean; reason?: string } {
  if (!CANCELLABLE_STATUSES.has(appointment.status)) {
    return {
      allowed: false,
      reason: "Este agendamento não está mais ativo para cancelamento.",
    };
  }

  const hasPending = existingRequests.some(
    (req) =>
      req.appointmentId === appointment.id && req.status === "pending"
  );
  if (hasPending) {
    return {
      allowed: false,
      reason: "Já existe uma solicitação de cancelamento em análise para este horário.",
    };
  }

  const target = parseAppointmentDateTime(appointment.date, appointment.startTime);
  if (target && target.getTime() <= nowDate.getTime()) {
    return {
      allowed: false,
      reason: "Não é possível solicitar cancelamento para um horário que já passou.",
    };
  }

  return { allowed: true };
}

function formatDateBr(dateStr?: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

export function buildCancellationWhatsAppMessage(
  request: Pick<
    CancellationRequest,
    | "clientName"
    | "appointmentDate"
    | "appointmentStartTime"
    | "appointmentServiceTitle"
  >,
  decision: "approved" | "rejected",
  adminResponse?: string
): string {
  const firstName = (request.clientName || "Cliente").trim().split(/\s+/)[0];
  const dateLabel = formatDateBr(request.appointmentDate);
  const timeLabel = request.appointmentStartTime || "";
  const serviceLabel = request.appointmentServiceTitle || "seu atendimento";
  const dateTimeText = dateLabel
    ? `${dateLabel}${timeLabel ? ` às ${timeLabel}` : ""}`
    : "a data agendada";
  const trimmedResponse = (adminResponse || "").trim();

  if (decision === "approved") {
    const base = `Olá, ${firstName}! Aqui é da equipe da Gleicy Ronha. Sua solicitação de cancelamento para *${serviceLabel}* no dia *${dateTimeText}* foi *aprovada* e o horário foi liberado na agenda.`;
    return trimmedResponse
      ? `${base}\n\nObservação: ${trimmedResponse}`
      : `${base}\n\nQuando desejar reagendar, estaremos por aqui!`;
  }

  const base = `Olá, ${firstName}! Aqui é da equipe da Gleicy Ronha. Sobre sua solicitação de cancelamento para *${serviceLabel}* no dia *${dateTimeText}*, no momento não conseguimos aprovar o cancelamento automático pelo portal.`;
  return trimmedResponse
    ? `${base}\n\nResposta da Gleicy: ${trimmedResponse}`
    : `${base}\n\nPor favor, responda por aqui para alinharmos a melhor solução para o seu horário.`;
}

function getClient(deps?: CancellationServerDeps): SupabaseClient | null {
  if (deps && "supabaseClient" in deps) {
    return deps.supabaseClient ?? null;
  }
  return createServerSupabaseClient();
}

export async function createClientCancellationRequest(
  payload: {
    phone?: string | null;
    password?: string | null;
    appointmentId?: string | null;
    reason?: string | null;
  },
  deps?: CancellationServerDeps
): Promise<{
  status: number;
  body: { success: boolean; request?: CancellationRequest; error?: string };
}> {
  const cleanPhone = normalizeBrazilianPhone(payload.phone);
  if (!isValidBrazilianPhone(cleanPhone)) {
    return {
      status: 400,
      body: {
        success: false,
        error: "Informe um telefone válido com DDD (mínimo 10 dígitos).",
      },
    };
  }

  const password = (payload.password || "").trim();
  if (!password) {
    return {
      status: 401,
      body: {
        success: false,
        error: "Informe sua senha de acesso para solicitar o cancelamento.",
      },
    };
  }

  const appointmentId = (payload.appointmentId || "").trim();
  if (!appointmentId) {
    return {
      status: 400,
      body: {
        success: false,
        error: "Agendamento não informado.",
      },
    };
  }

  const reason = (payload.reason || "").trim();
  if (reason.length < 5) {
    return {
      status: 400,
      body: {
        success: false,
        error: "Escreva uma justificativa com pelo menos 5 caracteres.",
      },
    };
  }

  const nowDate = deps?.now ? deps.now() : new Date();
  const client = getClient(deps);

  if (!client) {
    return withAppointmentLock(appointmentId, async () => {
      // Modo local / testes sem Supabase
      const localClients = SalonStore.getClients();
      const matchedClient = localClients.find((c) => phonesMatch(c.phone, cleanPhone));
      if (
        matchedClient?.password &&
        matchedClient.password !== password
      ) {
        return {
          status: 401,
          body: { success: false, error: "Senha incorreta. Verifique e tente novamente." },
        };
      }

      const apt = SalonStore.getAppointments().find((a) => a.id === appointmentId);
      if (!apt || !phonesMatch(apt.clientPhone, cleanPhone)) {
        return {
          status: 404,
          body: { success: false, error: "Agendamento não encontrado para este telefone." },
        };
      }

      const existing = SalonStore.getCancellationRequestsByClientPhone(cleanPhone);
      const check = canRequestCancellation(apt, existing, nowDate);
      if (!check.allowed) {
        return {
          status: 409,
          body: { success: false, error: check.reason },
        };
      }

      const created = SalonStore.createCancellationRequest({
        orgId: apt.orgId || DEFAULT_ORG_ID,
        appointmentId: apt.id,
        clientName: apt.clientName,
        clientPhone: apt.clientPhone,
        reason,
        status: "pending",
        appointmentDate: apt.date,
        appointmentStartTime: apt.startTime,
        appointmentEndTime: apt.endTime,
        appointmentServiceTitle: apt.serviceTitle,
        appointmentPrice: apt.price,
        appointmentStatus: apt.status,
      });

      return { status: 201, body: { success: true, request: created } };
    });
  }

  try {
    // 1. Autentica a cliente por telefone + senha em salon_clients
    const { data: clientRows, error: clientErr } = await client
      .from("salon_clients")
      .select("id, name, phone, password_hash");

    if (clientErr) {
      return {
        status: 500,
        body: { success: false, error: "Erro ao validar cadastro da cliente." },
      };
    }

    const matchedClient = (clientRows || []).find((row: Record<string, any>) =>
      phonesMatch(row.phone, cleanPhone)
    );

    if (!matchedClient) {
      return {
        status: 401,
        body: {
          success: false,
          error: "Telefone não cadastrado. Crie sua senha de acesso antes de solicitar o cancelamento.",
        },
      };
    }

    if (matchedClient.password_hash && matchedClient.password_hash !== password) {
      return {
        status: 401,
        body: { success: false, error: "Senha incorreta. Verifique e tente novamente." },
      };
    }

    return await withAppointmentLock(appointmentId, async () => {
      // 2. Busca o agendamento e valida posse
      const { data: aptRow, error: aptErr } = await client
        .from("appointments")
        .select("*")
        .eq("id", appointmentId)
        .single();

      if (aptErr || !aptRow || !phonesMatch(aptRow.client_phone, cleanPhone)) {
        return {
          status: 404,
          body: {
            success: false,
            error: "Agendamento não encontrado para este telefone.",
          },
        };
      }

      // 3. Verifica pedidos existentes para este agendamento
      const { data: existingRows, error: existingErr } = await client
        .from("cancellation_requests")
        .select("id, appointment_id, status")
        .eq("appointment_id", appointmentId);

      if (existingErr) {
        return {
          status: 500,
          body: { success: false, error: "Erro ao verificar solicitações anteriores." },
        };
      }

      const check = canRequestCancellation(
        {
          id: String(aptRow.id),
          status: aptRow.status as AppointmentStatus,
          date: String(aptRow.date),
          startTime: String(aptRow.start_time),
        },
        (existingRows || []).map((r: Record<string, any>) => ({
          appointmentId: String(r.appointment_id),
          status: r.status as CancellationRequestStatus,
        })),
        nowDate
      );

      if (!check.allowed) {
        return {
          status: 409,
          body: { success: false, error: check.reason },
        };
      }

      const insertPayload = {
        org_id: resolveValidUuid(aptRow.org_id, DEFAULT_ORG_ID) || DEFAULT_ORG_ID,
        appointment_id: aptRow.id,
        client_name: String(aptRow.client_name || matchedClient.name || "Cliente"),
        client_phone: String(aptRow.client_phone || cleanPhone),
        reason,
        status: "pending",
        appointment_date: aptRow.date,
        appointment_start_time: aptRow.start_time,
        appointment_end_time: aptRow.end_time,
        appointment_service_title: aptRow.service_title || "Atendimento Personalizado",
        appointment_price: Number(aptRow.price || 0),
      };

      const { data: inserted, error: insertErr } = await client
        .from("cancellation_requests")
        .insert(insertPayload)
        .select("*")
        .single();

      if (insertErr || !inserted) {
        return {
          status: 500,
          body: {
            success: false,
            error: insertErr?.message || "Erro ao registrar pedido de cancelamento.",
          },
        };
      }

      // 4. Verificação pós-inserção: garante que o agendamento não foi recusado/cancelado concorrentemente
      const { data: latestApt } = await client
        .from("appointments")
        .select("id, status")
        .eq("id", appointmentId)
        .single();

      if (latestApt && !CANCELLABLE_STATUSES.has(latestApt.status as AppointmentStatus)) {
        const autoRejectReason =
          latestApt.status === "declined"
            ? "Solicitação encerrada automaticamente porque o agendamento pendente foi recusado pela profissional."
            : "Solicitação encerrada automaticamente porque o agendamento não está mais ativo.";
        await client
          .from("cancellation_requests")
          .update({
            status: "rejected",
            admin_response: autoRejectReason,
            reviewed_by: "Sistema",
            reviewed_at: nowDate.toISOString(),
            updated_at: nowDate.toISOString(),
          })
          .eq("id", inserted.id);

        return {
          status: 409,
          body: {
            success: false,
            error: "Este agendamento não está mais ativo para cancelamento.",
          },
        };
      }

      return {
        status: 201,
        body: {
          success: true,
          request: mapCancellationRow({ ...inserted, appointments: aptRow }),
        },
      };
    });
  } catch (err: any) {
    console.error("Erro inesperado em createClientCancellationRequest:", err);
    return {
      status: 500,
      body: { success: false, error: "Erro interno ao enviar solicitação." },
    };
  }
}

export async function listCancellationRequests(
  status?: CancellationRequestStatus,
  deps?: CancellationServerDeps
): Promise<{
  status: number;
  body: { requests: CancellationRequest[]; error?: string };
}> {
  const client = getClient(deps);
  if (!client) {
    return {
      status: 200,
      body: { requests: SalonStore.getCancellationRequests(status) },
    };
  }

  try {
    let query = client
      .from("cancellation_requests")
      .select("*, appointments(date, start_time, end_time, service_title, price, status, client_name, client_phone)")
      .order("created_at", { ascending: false });

    if (status) {
      query = query.eq("status", status);
    }

    const { data, error } = await query;
    if (error) {
      return {
        status: 500,
        body: { requests: [], error: error.message },
      };
    }

    return {
      status: 200,
      body: { requests: (data || []).map(mapCancellationRow) },
    };
  } catch (err: any) {
    console.error("Erro inesperado em listCancellationRequests:", err);
    return {
      status: 500,
      body: { requests: [], error: "Erro ao listar solicitações de cancelamento." },
    };
  }
}

export async function reviewCancellationRequest(
  payload: {
    requestId?: string | null;
    decision?: "approved" | "rejected";
    adminResponse?: string | null;
    reviewedBy?: string | null;
    sendWhatsappViaApi?: boolean;
  },
  deps?: CancellationServerDeps
): Promise<{
  status: number;
  body: {
    success: boolean;
    request?: CancellationRequest;
    whatsappLink?: string;
    whatsappMessage?: string;
    whatsappApiSent?: boolean;
    error?: string;
  };
}> {
  const requestId = (payload.requestId || "").trim();
  if (!requestId) {
    return {
      status: 400,
      body: { success: false, error: "ID da solicitação não informado." },
    };
  }

  if (payload.decision !== "approved" && payload.decision !== "rejected") {
    return {
      status: 400,
      body: { success: false, error: "Decisão inválida. Use 'approved' ou 'rejected'." },
    };
  }

  const decision: "approved" | "rejected" = payload.decision;

  const adminResponse = (payload.adminResponse || "").trim();
  const reviewedBy = (payload.reviewedBy || "Gleicy Ronha").trim();
  const nowIso = (deps?.now ? deps.now() : new Date()).toISOString();
  const client = getClient(deps);

  let lockKey = requestId;
  if (!client) {
    const initialLocal = SalonStore.getCancellationRequests().find((r) => r.id === requestId);
    if (!initialLocal) {
      return {
        status: 404,
        body: { success: false, error: "Solicitação não encontrada." },
      };
    }
    lockKey = initialLocal.appointmentId || requestId;
  } else {
    try {
      const { data: initialRow, error: initialErr } = await client
        .from("cancellation_requests")
        .select("id, appointment_id")
        .eq("id", requestId)
        .single();

      if (initialErr || !initialRow) {
        return {
          status: 404,
          body: { success: false, error: "Solicitação de cancelamento não encontrada." },
        };
      }
      lockKey = String(initialRow.appointment_id || requestId);
    } catch (err: any) {
      console.error("Erro inesperado ao resolver solicitação:", err);
      return {
        status: 500,
        body: { success: false, error: "Erro interno ao processar decisão." },
      };
    }
  }

  return withAppointmentLock(lockKey, async () => {
    let updatedRequest: CancellationRequest | null = null;

    if (!client) {
      const existingLocal = SalonStore.getCancellationRequests().find((r) => r.id === requestId);
      if (!existingLocal) {
        return {
          status: 404,
          body: { success: false, error: "Solicitação não encontrada." },
        };
      }

      if (existingLocal.status !== "pending") {
        return {
          status: 409,
          body: {
            success: false,
            error: "Esta solicitação de cancelamento já foi analisada anteriormente.",
          },
        };
      }

      if (decision === "approved" && existingLocal.appointmentId) {
        const apt = SalonStore.getAppointments().find(
          (a) => a.id === existingLocal.appointmentId
        );
        if (!apt || !CANCELLABLE_STATUSES.has(apt.status)) {
          return {
            status: 409,
            body: {
              success: false,
              error:
                "Este agendamento já foi recusado, cancelado ou finalizado e não pode mais ser cancelado.",
            },
          };
        }
      }

      updatedRequest = SalonStore.updateCancellationRequest(requestId, {
        status: decision,
        adminResponse: adminResponse || undefined,
        reviewedBy,
        reviewedAt: nowIso,
        appointmentStatus:
          decision === "approved" ? "cancelled" : existingLocal.appointmentStatus,
      });

      if (!updatedRequest) {
        return {
          status: 404,
          body: { success: false, error: "Solicitação não encontrada." },
        };
      }
    } else {
      try {
        const { data: existing, error: fetchErr } = await client
          .from("cancellation_requests")
          .select("*")
          .eq("id", requestId)
          .single();

        if (fetchErr || !existing) {
          return {
            status: 404,
            body: { success: false, error: "Solicitação de cancelamento não encontrada." },
          };
        }

        if (existing.status !== "pending") {
          return {
            status: 409,
            body: {
              success: false,
              error: "Esta solicitação de cancelamento já foi analisada anteriormente.",
            },
          };
        }

        let targetAptStatus: AppointmentStatus | null = null;
        if (decision === "approved" && existing.appointment_id) {
          const { data: aptRow, error: aptFetchErr } = await client
            .from("appointments")
            .select("id, status")
            .eq("id", existing.appointment_id)
            .single();

          if (
            aptFetchErr ||
            !aptRow ||
            !CANCELLABLE_STATUSES.has(aptRow.status as AppointmentStatus)
          ) {
            return {
              status: 409,
              body: {
                success: false,
                error:
                  "Este agendamento já foi recusado, cancelado ou finalizado e não pode mais ser cancelado.",
              },
            };
          }
          targetAptStatus = aptRow.status as AppointmentStatus;
        }

        const { data: updatedRow, error: updateErr } = await client
          .from("cancellation_requests")
          .update({
            status: decision,
            admin_response: adminResponse || null,
            reviewed_by: reviewedBy,
            reviewed_at: nowIso,
            updated_at: nowIso,
          })
          .eq("id", requestId)
          .eq("status", "pending")
          .select("*, appointments(date, start_time, end_time, service_title, price, status, client_name, client_phone)")
          .single();

        if (updateErr || !updatedRow) {
          return {
            status: 409,
            body: {
              success: false,
              error: "Esta solicitação de cancelamento já foi processada por outra ação.",
            },
          };
        }

        if (decision === "approved" && existing.appointment_id && targetAptStatus) {
          let aptUpdateQuery = client
            .from("appointments")
            .update({ status: "cancelled" })
            .eq("id", existing.appointment_id)
            .eq("status", targetAptStatus);

          if (typeof (aptUpdateQuery as any).neq === "function") {
            aptUpdateQuery = (aptUpdateQuery as any)
              .neq("status", "declined")
              .neq("status", "cancelled");
          }

          const { data: cancelledRows, error: aptErr } = await aptUpdateQuery.select("id");

          if (aptErr || !cancelledRows || (Array.isArray(cancelledRows) && cancelledRows.length === 0)) {
            const { data: currentApt } = await client
              .from("appointments")
              .select("id, status")
              .eq("id", existing.appointment_id)
              .single();

            if (currentApt?.status === "declined" || currentApt?.status === "cancelled") {
              const autoRejectMessage =
                currentApt.status === "declined"
                  ? "Solicitação encerrada automaticamente porque o agendamento pendente foi recusado pela profissional."
                  : "Solicitação encerrada automaticamente porque o agendamento já foi cancelado.";

              await client
                .from("cancellation_requests")
                .update({
                  status: "rejected",
                  admin_response: autoRejectMessage,
                  reviewed_by: reviewedBy,
                  reviewed_at: nowIso,
                  updated_at: nowIso,
                })
                .eq("id", requestId);
            } else {
              await client
                .from("cancellation_requests")
                .update({
                  status: "pending",
                  admin_response: existing.admin_response ?? null,
                  reviewed_by: existing.reviewed_by ?? null,
                  reviewed_at: existing.reviewed_at ?? null,
                  updated_at: new Date().toISOString(),
                })
                .eq("id", requestId);
            }

            return {
              status: 409,
              body: {
                success: false,
                error:
                  "O agendamento associado mudou de status e não pode mais ser cancelado.",
              },
            };
          }
        }

        updatedRequest = mapCancellationRow(updatedRow);
        if (decision === "approved") {
          updatedRequest.appointmentStatus = "cancelled";
        }
      } catch (err: any) {
        console.error("Erro inesperado em reviewCancellationRequest:", err);
        return {
          status: 500,
          body: { success: false, error: "Erro interno ao processar decisão." },
        };
      }
    }

    const whatsappMessage = buildCancellationWhatsAppMessage(
      updatedRequest,
      decision,
      adminResponse
    );
    const whatsappLink = generateWhatsAppLink(
      updatedRequest.clientPhone,
      whatsappMessage
    );

    let whatsappApiSent = false;
    if (payload.sendWhatsappViaApi && updatedRequest.clientPhone) {
      try {
        const sender =
          deps?.sendWhatsAppViaEvolution ||
          ((phone: string, text: string) =>
            EvolutionWhatsAppService.sendTextMessage(phone, text));
        const res = await sender(updatedRequest.clientPhone, whatsappMessage);
        whatsappApiSent = Boolean(res?.success);
      } catch (e) {
        console.warn("Falha opcional no envio via Evolution API:", e);
      }
    }

    return {
      status: 200,
      body: {
        success: true,
        request: updatedRequest,
        whatsappLink,
        whatsappMessage,
        whatsappApiSent,
      },
    };
  });
}

export async function resendCancellationWhatsApp(
  payload: {
    requestId?: string | null;
    sendWhatsappViaApi?: boolean;
  },
  deps?: CancellationServerDeps
): Promise<{
  status: number;
  body: {
    success: boolean;
    request?: CancellationRequest;
    whatsappLink?: string;
    whatsappMessage?: string;
    whatsappApiSent?: boolean;
    error?: string;
  };
}> {
  const requestId = (payload.requestId || "").trim();
  if (!requestId) {
    return {
      status: 400,
      body: { success: false, error: "ID da solicitação não informado." },
    };
  }

  const client = getClient(deps);
  let targetRequest: CancellationRequest | null = null;

  if (!client) {
    targetRequest =
      SalonStore.getCancellationRequests().find((r) => r.id === requestId) || null;
    if (!targetRequest) {
      return {
        status: 404,
        body: { success: false, error: "Solicitação não encontrada." },
      };
    }
  } else {
    try {
      const { data, error } = await client
        .from("cancellation_requests")
        .select("*, appointments(date, start_time, end_time, service_title, price, status, client_name, client_phone)")
        .eq("id", requestId)
        .single();

      if (error || !data) {
        return {
          status: 404,
          body: { success: false, error: "Solicitação de cancelamento não encontrada." },
        };
      }
      targetRequest = mapCancellationRow(data);
    } catch (err) {
      console.error("Erro ao buscar solicitação para reenvio de WhatsApp:", err);
      return {
        status: 500,
        body: { success: false, error: "Erro interno ao consultar solicitação." },
      };
    }
  }

  if (targetRequest.status !== "approved" && targetRequest.status !== "rejected") {
    return {
      status: 409,
      body: {
        success: false,
        error: "A solicitação ainda está pendente de decisão.",
      },
    };
  }

  const whatsappMessage = buildCancellationWhatsAppMessage(
    targetRequest,
    targetRequest.status,
    targetRequest.adminResponse
  );
  const whatsappLink = targetRequest.clientPhone
    ? generateWhatsAppLink(targetRequest.clientPhone, whatsappMessage)
    : "";

  let whatsappApiSent = false;
  const shouldSendApi = payload.sendWhatsappViaApi !== false;
  if (shouldSendApi && targetRequest.clientPhone) {
    try {
      const sender =
        deps?.sendWhatsAppViaEvolution ||
        ((phone: string, text: string) =>
          EvolutionWhatsAppService.sendTextMessage(phone, text));
      const res = await sender(targetRequest.clientPhone, whatsappMessage);
      whatsappApiSent = Boolean(res?.success);
    } catch (e) {
      console.warn("Falha opcional no reenvio via Evolution API:", e);
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      request: targetRequest,
      whatsappLink,
      whatsappMessage,
      whatsappApiSent,
    },
  };
}
