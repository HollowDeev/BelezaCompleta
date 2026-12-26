import { NextRequest, NextResponse } from "next/server";
import { verifyCronOrStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { mapAppointmentRow } from "@/lib/clientPortalLookup";
import { normalizeBrazilianPhone } from "@/lib/phone";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { getBrazilDateParts, parseBrazilDateTimeToUtcMs } from "@/lib/whatsapp/textNormalization";

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const ms = parseBrazilDateTimeToUtcMs(isoDate, "12:00") + deltaDays * 24 * 60 * 60 * 1000;
  return getBrazilDateParts(new Date(ms)).isoDate;
}

export async function GET(req: NextRequest) {
  const auth = await verifyCronOrStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ status: "unauthorized", error: auth.error }, { status: auth.status });
  }

  try {
    const serverClient = createServerSupabaseClient();
    if (!serverClient) {
      return NextResponse.json(
        { status: "error", message: "Supabase server client is not configured" },
        { status: 503 }
      );
    }

    const instanceCtx = await WhatsAppSessionStore.resolveInstanceContext(
      process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon",
      serverClient
    );

    const connState = await EvolutionWhatsAppService.getConnectionState(instanceCtx.instanceName);
    if (connState.state !== "open") {
      return NextResponse.json({
        status: "skipped",
        reason: `WhatsApp instance is not connected (state: ${connState.state})`,
      });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const todayBrt = getBrazilDateParts(now).isoDate;
    const minDate = shiftIsoDate(todayBrt, -1);
    const maxDate = shiftIsoDate(todayBrt, 2);

    const targetOrgId = auth.orgId || instanceCtx.orgId;

    const { data: aptRows, error: aptError } = await serverClient
      .from("appointments")
      .select("*, profiles(name), services(title)")
      .eq("org_id", targetOrgId)
      .gte("date", minDate)
      .lte("date", maxDate)
      .order("date", { ascending: true })
      .order("start_time", { ascending: true });

    if (aptError) {
      throw new Error(aptError.message || "Erro ao consultar agendamentos no cron.");
    }

    const appointments = (aptRows || []).map(mapAppointmentRow);

    const remindersSent: string[] = [];
    const reminders2hSent: string[] = [];
    const followupsSent: string[] = [];

    const dispatchOpts = {
      instanceName: instanceCtx.instanceName,
      orgId: instanceCtx.orgId,
      salonName: instanceCtx.salonName,
      salonLocation: instanceCtx.salonAddress,
      professionalName: instanceCtx.defaultProfessionalName,
    };

    for (const apt of appointments) {
      if (!apt.clientPhone) continue;
      const normalizedPhone = normalizeBrazilianPhone(apt.clientPhone);
      if (normalizedPhone.length < 10) continue;

      const notes = apt.notes || "";

      // 1. Lembrete 24h antes (janela 18h a 30h no fuso America/Sao_Paulo)
      const isUpcomingStatus = apt.status === "confirmed" || apt.status === "pending_confirmation";
      const legacyReminderSent = notes.includes("[wa_reminder_24h_sent]");

      if (isUpcomingStatus && !legacyReminderSent && apt.date) {
        const aptStartMs = parseBrazilDateTimeToUtcMs(apt.date, apt.startTime || "09:00");
        const diffHours = (aptStartMs - nowMs) / (1000 * 60 * 60);

        if (diffHours >= 18 && diffHours <= 30) {
          const dispatchKey = `reminder_24h:${apt.id}:${apt.date}`;
          const claim = await WhatsAppSessionStore.claimNotificationDispatch(
            {
              orgId: instanceCtx.orgId,
              appointmentId: apt.id,
              dispatchType: "reminder_24h",
              dispatchKey,
              recipientPhone: normalizedPhone,
            },
            serverClient
          );

          if (claim.claimed) {
            const res = await WhatsAppEventEngine.send24hAppointmentReminder(apt, dispatchOpts);
            await WhatsAppSessionStore.completeNotificationDispatch(
              dispatchKey,
              { success: res.success, messageId: res.messageId, errorDetail: res.error },
              serverClient
            );
            if (res.success) {
              await WhatsAppSessionStore.setProactiveState(
                instanceCtx.orgId,
                instanceCtx.instanceName,
                normalizedPhone,
                "AWAITING_REMINDER_CONFIRM",
                {
                  pendingReminderAppointmentId: apt.id,
                  pendingReminderDispatchKey: dispatchKey,
                },
                serverClient
              );
              remindersSent.push(apt.id);
            }
          }
        }
      }

      // 2. Lembrete rápido 2h antes (opcional via bot_config.reminder2hEnabled)
      if (instanceCtx.botConfig.reminder2hEnabled && isUpcomingStatus && apt.date) {
        const aptStartMs = parseBrazilDateTimeToUtcMs(apt.date, apt.startTime || "09:00");
        const diffMin = (aptStartMs - nowMs) / (1000 * 60);
        if (diffMin >= 90 && diffMin <= 150) {
          const dispatchKey = `reminder_2h:${apt.id}:${apt.date}`;
          const claim = await WhatsAppSessionStore.claimNotificationDispatch(
            {
              orgId: instanceCtx.orgId,
              appointmentId: apt.id,
              dispatchType: "reminder_2h",
              dispatchKey,
              recipientPhone: normalizedPhone,
            },
            serverClient
          );
          if (claim.claimed) {
            const res = await WhatsAppEventEngine.send2hAppointmentReminder(apt, dispatchOpts);
            await WhatsAppSessionStore.completeNotificationDispatch(
              dispatchKey,
              { success: res.success, messageId: res.messageId, errorDetail: res.error },
              serverClient
            );
            if (res.success) reminders2hSent.push(apt.id);
          }
        }
      }

      // 3. Pós-atendimento 1h30 após conclusão (janela 75 min a 240 min em BRT)
      const isCompleted = apt.status === "completed";
      const legacyFollowupSent = notes.includes("[wa_followup_sent]");

      if (isCompleted && !legacyFollowupSent && apt.date) {
        const aptEndMs = parseBrazilDateTimeToUtcMs(apt.date, apt.endTime || apt.startTime || "17:00");
        const diffMinutes = (nowMs - aptEndMs) / (1000 * 60);

        if (diffMinutes >= 75 && diffMinutes <= 240) {
          const dispatchKey = `post_care_followup:${apt.id}:${apt.date}`;
          const claim = await WhatsAppSessionStore.claimNotificationDispatch(
            {
              orgId: instanceCtx.orgId,
              appointmentId: apt.id,
              dispatchType: "post_care_followup",
              dispatchKey,
              recipientPhone: normalizedPhone,
            },
            serverClient
          );

          if (claim.claimed) {
            const res = await WhatsAppEventEngine.sendPostCareFollowup(apt, dispatchOpts);
            await WhatsAppSessionStore.completeNotificationDispatch(
              dispatchKey,
              { success: res.success, messageId: res.messageId, errorDetail: res.error },
              serverClient
            );
            if (res.success) {
              await WhatsAppSessionStore.setProactiveState(
                instanceCtx.orgId,
                instanceCtx.instanceName,
                normalizedPhone,
                "POST_CARE_FEEDBACK",
                { postCareAppointmentId: apt.id },
                serverClient
              );
              followupsSent.push(apt.id);
            }
          }
        }
      }
    }

    return NextResponse.json({
      status: "success",
      remindersSentCount: remindersSent.length,
      reminders2hSentCount: reminders2hSent.length,
      followupsSentCount: followupsSent.length,
      remindersSent,
      reminders2hSent,
      followupsSent,
      timezone: "America/Sao_Paulo",
      timestamp: now.toISOString(),
    });
  } catch (error: any) {
    console.error("Erro no cron de notificações WhatsApp:", error);
    return NextResponse.json(
      { status: "error", message: error.message },
      { status: 500 }
    );
  }
}
