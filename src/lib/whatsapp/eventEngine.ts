/**
 * Mecanismo de Disparo de Eventos Automatizados do WhatsApp
 * - Confirmação de Agendamento (com template do salão e política 24h)
 * - Notificação imediata de Proposta Comercial
 * - Lembrete de Confirmação 24h (e opcional 2h) antes do Agendamento
 * - Mensagem Pós-Atendimento 1h30 após o procedimento pedindo avaliação e foto
 * - Alertas de Nova Triagem, Pré-Reserva e Aprovação de Proposta
 */

import { EvolutionWhatsAppService } from "./evolutionClient";
import { DEFAULT_CONFIRMATION_MESSAGE, interpolateMessageTokens } from "./confirmation";
import { WhatsAppSessionStore } from "./sessionStore";
import { formatIsoDateBR } from "./textNormalization";
import { formatBRL } from "@/lib/utils";
import type { LuxuryProposal, Appointment } from "@/types";

export interface EventDispatchOptions {
  instanceName?: string;
  orgId?: string;
  salonName?: string;
  salonLocation?: string;
  professionalName?: string;
  template?: string;
}

const DEFAULT_SALON_NAME = "Espaço Gleicy Ronha";
const DEFAULT_LOCATION = "Salto - SP";
const DEFAULT_PROFESSIONAL = "Gleicy";

export class WhatsAppEventEngine {
  private static getBaseUrl(): string {
    if (typeof window !== "undefined") {
      return window.location.origin;
    }
    return (
      process.env.NEXT_PUBLIC_SITE_URL ||
      process.env.APP_URL ||
      process.env.NEXT_PUBLIC_APP_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://espacogleicyronha.vercel.app")
    ).replace(/\/+$/, "");
  }

  private static async sendAndLog(
    phone: string,
    message: string,
    matchedIntent: string,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    const res = await EvolutionWhatsAppService.sendTextMessage(phone, message, opts?.instanceName);
    if (res.messageId && opts?.orgId) {
      await WhatsAppSessionStore.recordOutboundLog({
        orgId: opts.orgId,
        instanceName: opts.instanceName || process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon",
        externalMessageId: res.messageId,
        contactPhone: phone.replace(/\D/g, ""),
        contentText: message,
        matchedIntent,
        deliveryStatus: res.success ? "sent" : "failed",
        errorDetail: res.errorDetail,
      }).catch(() => null);
    }
    return {
      success: res.success,
      messageId: res.messageId,
      error: res.errorDetail,
    };
  }

  /**
   * Envia confirmação oficial de agendamento com a política configurada do salão
   */
  public static async sendAppointmentConfirmation(
    appointment: Appointment,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!appointment.clientPhone) {
      return { success: false, error: "Agendamento sem telefone" };
    }

    const template = opts?.template || DEFAULT_CONFIRMATION_MESSAGE;
    const interpolated = interpolateMessageTokens(template, {
      cliente: appointment.clientName || "Cliente",
      servico: appointment.serviceTitle || "Atendimento Personalizado",
      data: formatIsoDateBR(appointment.date),
      horario: appointment.startTime || "",
      valor: formatBRL(appointment.price || 0),
    });

    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const header =
      `✨ *Agendamento Confirmado — ${salonName}*\n` +
      `💇‍♀️ *Procedimento:* ${appointment.serviceTitle}\n` +
      `🗓️ *Data:* ${formatIsoDateBR(appointment.date)} às *${appointment.startTime}*\n\n`;

    return this.sendAndLog(
      appointment.clientPhone,
      header + interpolated,
      "APPOINTMENT_CONFIRMATION",
      { ...opts, orgId: opts?.orgId || appointment.orgId }
    );
  }

  /**
   * Dispara a proposta comercial assim que criada ou atualizada
   */
  public static async sendProposalNotification(
    proposal: LuxuryProposal,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!proposal.clientPhone) {
      return { success: false, error: "Cliente sem telefone cadastrado" };
    }

    const appUrl = this.getBaseUrl();
    const proposalLink = `${appUrl}/proposta/${proposal.id}`;
    const clientFirstName = (proposal.clientName || "Querida").split(" ")[0];
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const profName = opts?.professionalName || DEFAULT_PROFESSIONAL;

    const message =
      `Olá, ${clientFirstName}! ✨ Tudo bem? Aqui é da equipe do *${salonName}*.\n\n` +
      `A ${profName} analisou a sua triagem capilar com muito carinho e preparou uma *Proposta Personalizada* especialmente para você e a saúde do seu cabelo! 💖\n\n` +
      `👉 *Acesse sua proposta no link abaixo para analisar todos os detalhes, aprovar e confirmar o seu agendamento:*\n` +
      `${proposalLink}\n\n` +
      `Se tiver qualquer dúvida ou quiser mudar algum detalhe, responda com *0* para falar diretamente com a ${profName}! 🥰`;

    return this.sendAndLog(proposal.clientPhone, message, "PROPOSAL_NOTIFICATION", {
      ...opts,
      orgId: opts?.orgId || proposal.orgId,
    });
  }

  /**
   * Envia confirmação à cliente quando ela aprova a proposta pelo site
   */
  public static async sendProposalApprovedConfirmation(
    params: {
      clientName: string;
      clientPhone: string;
      proposalTitle: string;
      chosenDate?: string;
      chosenTime?: string;
      orgId?: string;
    },
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!params.clientPhone) return { success: false, error: "Sem telefone" };

    const firstName = (params.clientName || "Querida").split(" ")[0];
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const scheduleInfo =
      params.chosenDate && params.chosenTime
        ? `🗓️ *Horário reservado:* ${formatIsoDateBR(params.chosenDate)} às *${params.chosenTime}*\n\n`
        : "";

    const message =
      `🎉 *Proposta Aprovada, ${firstName}!*\n\n` +
      `Recebemos a confirmação da sua proposta *"${params.proposalTitle}"* no *${salonName}*! ✨\n` +
      scheduleInfo +
      `📲 Acompanhe seu atendimento pelo portal: ${this.getBaseUrl()}/meus-agendamentos\n\n` +
      `Estamos muito felizes em cuidar de você! 💖`;

    return this.sendAndLog(params.clientPhone, message, "PROPOSAL_APPROVED", {
      ...opts,
      orgId: opts?.orgId || params.orgId,
    });
  }

  /**
   * Envia protocolo de recebimento de triagem/pré-reserva para a cliente
   */
  public static async sendTriageReceivedConfirmation(
    params: { clientName: string; clientPhone: string; serviceTitle?: string; orgId?: string },
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!params.clientPhone) return { success: false, error: "Sem telefone" };
    const firstName = (params.clientName || "Querida").split(" ")[0];
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const profName = opts?.professionalName || DEFAULT_PROFESSIONAL;

    const message =
      `✨ *Triagem Recebida, ${firstName}!*\n\n` +
      `Recebemos sua triagem capilar para *${params.serviceTitle || "avaliação personalizada"}* no *${salonName}*! 💖\n\n` +
      `A ${profName} vai analisar suas respostas e fotos com cuidado e logo enviaremos sua proposta sob medida por aqui mesmo.\n` +
      `_Qualquer dúvida, digite *menu* ou *atendente*._`;

    return this.sendAndLog(params.clientPhone, message, "TRIAGE_RECEIVED", {
      ...opts,
      orgId: opts?.orgId || params.orgId,
    });
  }

  /**
   * Envia lembrete de confirmação 24 horas antes do agendamento
   */
  public static async send24hAppointmentReminder(
    appointment: Appointment,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!appointment.clientPhone) {
      return { success: false, error: "Agendamento sem telefone" };
    }

    const clientFirstName = (appointment.clientName || "Cliente").split(" ")[0];
    const serviceName = appointment.serviceTitle || (appointment as any).serviceName || "Atendimento Personalizado";
    const appointmentTime = appointment.startTime || (appointment as any).time || "horário agendado";
    const dateFormatted = formatIsoDateBR(appointment.date);
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const salonLocation = opts?.salonLocation || DEFAULT_LOCATION;

    const message =
      `Olá, ${clientFirstName}! 🌸\n\n` +
      `Lembramos que o seu agendamento no *${salonName}* é amanhã, *dia ${dateFormatted} às ${appointmentTime}*!\n\n` +
      `💇‍♀️ *Procedimento:* ${serviceName}\n` +
      `📍 *Local:* ${salonLocation}\n\n` +
      `Por favor, confirme se você comparecerá respondendo com:\n` +
      `👉 *1* para *Confirmar Presença*\n` +
      `👉 *2* caso precise *Reagendar / Cancelar*\n\n` +
      `Estamos muito ansiosas para cuidar de você e dos seus cabelos! ✨`;

    return this.sendAndLog(appointment.clientPhone, message, "REMINDER_24H", {
      ...opts,
      orgId: opts?.orgId || appointment.orgId,
    });
  }

  /**
   * Envia lembrete rápido 2 horas antes do atendimento (opcional via bot_config)
   */
  public static async send2hAppointmentReminder(
    appointment: Appointment,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!appointment.clientPhone) {
      return { success: false, error: "Agendamento sem telefone" };
    }
    const clientFirstName = (appointment.clientName || "Cliente").split(" ")[0];
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const salonLocation = opts?.salonLocation || DEFAULT_LOCATION;

    const message =
      `Oi, ${clientFirstName}! ⏰✨\n\n` +
      `Passando para lembrar que seu atendimento de *${appointment.serviceTitle}* no *${salonName}* começa hoje às *${appointment.startTime}*!\n` +
      `📍 *Local:* ${salonLocation}\n\n` +
      `Te esperamos! 💖`;

    return this.sendAndLog(appointment.clientPhone, message, "REMINDER_2H", {
      ...opts,
      orgId: opts?.orgId || appointment.orgId,
    });
  }

  /**
   * Envia mensagem de pós-atendimento 1h30 após o término do atendimento
   */
  public static async sendPostCareFollowup(
    appointment: Appointment,
    opts?: EventDispatchOptions
  ): Promise<{ success: boolean; messageId?: string; error?: string }> {
    if (!appointment.clientPhone) {
      return { success: false, error: "Agendamento sem telefone" };
    }

    const clientFirstName = (appointment.clientName || "Querida").split(" ")[0];
    const salonName = opts?.salonName || DEFAULT_SALON_NAME;
    const profName = opts?.professionalName || DEFAULT_PROFESSIONAL;

    const message =
      `Oi, ${clientFirstName}! 🥰 Tudo bem?\n\n` +
      `Passando para saber como você está se sentindo com o seu novo visual! Amamos cuidar de você hoje no *${salonName}*! ✨💖\n\n` +
      `Como ficou o resultado final? Se puder tirar uma *fotinho do seu cabelo* agora e me mandar aqui, a ${profName} vai amar ver e acompanhar a evolução dos seus fios! 📸✨\n\n` +
      `Qualquer dúvida sobre os cuidados diários em casa, estamos sempre à disposição. Um beijo carinhoso! 🌿`;

    return this.sendAndLog(appointment.clientPhone, message, "POST_CARE_FOLLOWUP", {
      ...opts,
      orgId: opts?.orgId || appointment.orgId,
    });
  }
}
