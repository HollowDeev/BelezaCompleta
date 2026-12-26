/**
 * Motor Determinístico Completo de Atendimento WhatsApp (100% sem IA nesta fase).
 * Fluxo redesenhado para ser leve, acolhedor, curto e de alta conversão:
 *  - Menu inicial curto (4 opções) + suporte direto ao nome aproximado do serviço
 *  - Lista visualmente simplificada dos serviços
 *  - Escolha de DATA e HORÁRIO ANTES da triagem
 *  - Explicação amigável e curta antes da triagem (por que precisamos das perguntas)
 *  - Triagem real do procedimento com TODAS as opções de resposta (options_json)
 *  - Consulta de "apenas horários livres" com aviso claro que varia por procedimento
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupClientPortalRecords } from "@/lib/clientPortalLookup";
import {
  createPublicAppointment,
  createPublicPreReservation,
  createPublicTriageSubmission,
} from "@/lib/publicServerActions";
import { DEFAULT_CONFIRMATION_MESSAGE, interpolateMessageTokens } from "@/lib/whatsapp/confirmation";
import { defaultIntentResolver } from "@/lib/whatsapp/intentResolver";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { WhatsAppSalonData } from "@/lib/whatsapp/flows/salonData";
import {
  formatIsoDateBR,
  getBrazilDateParts,
  getWeekdayNameBR,
  matchDateFromText,
  matchSlotFromText,
  normalizeBotText,
  parseBrazilDateTimeToUtcMs,
} from "@/lib/whatsapp/textNormalization";
import { formatBRL } from "@/lib/utils";
import type {
  BotState,
  InboundMessageType,
  IntentResolver,
  WhatsAppInstanceContext,
  WhatsAppSessionRecord,
} from "@/types/whatsapp";

export interface InboundBotMessage {
  instanceName?: string;
  contactPhone: string;
  remoteJid: string;
  pushName?: string;
  messageType: InboundMessageType;
  rawText: string;
  rawMessagePayload?: Record<string, any>;
}

export interface BotEngineOutput {
  reply?: string;
  notifyProfessionalText?: string;
  matchedIntent: string;
  stateBefore: BotState;
  stateAfter: BotState;
  session: WhatsAppSessionRecord;
  instance: WhatsAppInstanceContext;
}

const SERVICES_PER_PAGE = 15;

function getPublicSiteUrl(): string {
  return (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://espacogleicyronha.vercel.app")
  ).replace(/\/+$/, "");
}

function formatCompactPrice(value: number, priceType?: string): string {
  const formatted = Number.isInteger(value)
    ? `R$ ${value}`
    : formatBRL(value);
  return priceType === "starting_at" ? `a partir de ${formatted}` : formatted;
}

function getMainMenuText(
  instance: WhatsAppInstanceContext,
  clientFirstName?: string,
  hasBlackFriday?: boolean
): string {
  const siteUrl = getPublicSiteUrl();
  const greeting = instance.botConfig.greetingText?.trim()
    ? instance.botConfig.greetingText.trim()
    : clientFirstName
      ? `Oi, *${clientFirstName}*! Que bom te ver aqui ✨`
      : `Oi! Seja bem-vinda ao *${instance.salonName}* ✨`;

  const promoTag = hasBlackFriday ? " 🔥" : "";

  return (
    `${greeting}\n\n` +
    `Como posso te ajudar?\n` +
    `1️⃣ Ver serviços e agendar${promoTag}\n` +
    `2️⃣ Ver horários livres\n` +
    `3️⃣ Meu horário ou dúvidas\n` +
    `4️⃣ Falar com a ${instance.defaultProfessionalName.split(" ")[0]}\n\n` +
    `_Ou só me conta o procedimento (ex: corte, loiros, progressiva)!_\n` +
    `🌐 Site: ${siteUrl}`
  );
}

function getMoreMenuText(instance: WhatsAppInstanceContext): string {
  return (
    `O que você gostaria de ver? ✨\n\n` +
    `1️⃣ Meus agendamentos e propostas\n` +
    `2️⃣ Endereço e horários de atendimento\n` +
    `3️⃣ Formas de pagamento e Pix\n` +
    `4️⃣ Política de remarcação (24h)\n` +
    `5️⃣ Falar com a ${instance.defaultProfessionalName.split(" ")[0]}\n` +
    `0️⃣ Voltar`
  );
}

function getFaqMenuText(instance: WhatsAppInstanceContext): string {
  return getMoreMenuText(instance);
}

export class DeterministicWhatsAppBotEngine {
  public static async handleMessage(
    inbound: InboundBotMessage,
    deps?: {
      supabaseClient?: SupabaseClient | null;
      intentResolver?: IntentResolver;
    }
  ): Promise<BotEngineOutput> {
    const resolver = deps?.intentResolver || defaultIntentResolver;
    const supabase = deps?.supabaseClient;

    const instance = await WhatsAppSessionStore.resolveInstanceContext(inbound.instanceName, supabase);
    let session = await WhatsAppSessionStore.getOrCreateSession(
      instance.orgId,
      instance.instanceName,
      inbound.contactPhone,
      inbound.remoteJid,
      inbound.pushName,
      supabase
    );

    const stateBefore = session.currentState;
    const now = new Date();
    const nowMs = now.getTime();
    const normalized = normalizeBotText(inbound.rawText);

    if (!instance.botEnabled) {
      return {
        matchedIntent: "BOT_DISABLED",
        stateBefore,
        stateAfter: session.currentState,
        session,
        instance,
      };
    }

    // Pausa humana ativa (HUMAN_HANDOFF)
    if (session.currentState === "HUMAN_HANDOFF") {
      const untilMs = session.humanTakeoverUntil ? new Date(session.humanTakeoverUntil).getTime() : 0;
      const isExplicitReopen = normalized === "#bot" || normalized === "menu";
      if (!isExplicitReopen && untilMs > nowMs) {
        session.lastInboundAt = now.toISOString();
        session = await WhatsAppSessionStore.saveSession(session, supabase);
        return {
          matchedIntent: "HANDOFF_SILENCE",
          stateBefore,
          stateAfter: "HUMAN_HANDOFF",
          session,
          instance,
        };
      }
      session.currentState = "IDLE";
      session.humanTakeoverUntil = null;
      session.humanTakeoverReason = null;
      session.context = {};
    }

    // Expiração por inatividade (> 4h)
    if (
      session.expiresAt &&
      new Date(session.expiresAt).getTime() < nowMs &&
      session.currentState !== "AWAITING_REMINDER_CONFIRM" &&
      session.currentState !== "POST_CARE_FEEDBACK"
    ) {
      session.currentState = "IDLE";
      session.context = {};
    }

    let expectingFreeText =
      session.currentState === "BOOKING_CLIENT_NAME" ||
      session.currentState === "PRE_RESERVATION_NAME" ||
      session.currentState === "TRIAGE_CLIENT_NAME";

    if (session.currentState === "TRIAGE_STEP") {
      const form = await WhatsAppSalonData.getTriageForm(
        instance.orgId,
        session.context.triageFormId,
        supabase,
        session.context.selectedServiceTitle
      );
      const qIdx = session.context.triageQuestionIndex ?? 0;
      const currentQ = form?.questions?.[qIdx];
      if (currentQ?.type === "text") {
        expectingFreeText = true;
      }
    }

    const resolution = await resolver.resolve({
      orgId: instance.orgId,
      sessionState: session.currentState,
      normalizedText: normalized,
      rawText: inbound.rawText,
      messageType: inbound.messageType,
      botConfig: instance.botConfig,
      expectingFreeText,
    });

    session.lastInboundAt = now.toISOString();

    const finish = async (
      nextState: BotState,
      reply?: string,
      opts?: {
        notifyProfessionalText?: string;
        resetInvalid?: boolean;
        humanTakeoverReason?: string;
      }
    ): Promise<BotEngineOutput> => {
      if (opts?.resetInvalid !== false) {
        session.context.invalidAttempts = 0;
      }
      session.currentState = nextState;
      if (nextState === "HUMAN_HANDOFF") {
        const mins = instance.botConfig.humanTakeoverMinutes || 480;
        session.humanTakeoverUntil = new Date(Date.now() + mins * 60 * 1000).toISOString();
        session.humanTakeoverReason = opts?.humanTakeoverReason || "menu_option";
      }
      if (reply) {
        session.lastOutboundAt = new Date().toISOString();
      }
      const saved = await WhatsAppSessionStore.saveSession(session, supabase);
      return {
        reply,
        notifyProfessionalText: opts?.notifyProfessionalText,
        matchedIntent: resolution.intent,
        stateBefore,
        stateAfter: nextState,
        session: saved,
        instance,
      };
    };

    const showMainMenu = async () => {
      const knownName =
        session.clientName ||
        (await WhatsAppSalonData.findClientNameByPhone(instance.orgId, inbound.contactPhone, supabase)) ||
        undefined;
      if (knownName) session.clientName = knownName;
      const campaign = await WhatsAppSalonData.getActiveBlackFridayCampaign(instance.orgId, supabase);
      session.context = {};
      const firstName = knownName ? knownName.split(" ")[0] : undefined;
      return finish("MAIN_MENU", getMainMenuText(instance, firstName, Boolean(campaign)));
    };

    const triggerHandoff = async (reason: string, customNote?: string) => {
      const clientLabel = session.clientName || inbound.pushName || inbound.contactPhone;
      const profFirst = instance.defaultProfessionalName.split(" ")[0];
      const notifyText =
        `🔔 *Cliente chamou no WhatsApp — ${instance.salonName}*\n\n` +
        `👤 *Cliente:* ${clientLabel}\n` +
        `📱 *Número:* ${inbound.contactPhone}\n` +
        `💬 *Mensagem:* "${inbound.rawText || `[${inbound.messageType}]`}"\n` +
        (customNote ? `📌 *Detalhe:* ${customNote}\n` : "") +
        `\n_Bot pausado automaticamente para esta cliente._`;

      return finish(
        "HUMAN_HANDOFF",
        `Chamei a *${profFirst}* pra você! 💛\n\n` +
          `Assim que ela fizer uma pausinha nos atendimentos, ela te responde aqui mesmo.\n` +
          `Pode ir adiantando sua dúvida se quiser 😊`,
        { notifyProfessionalText: notifyText, humanTakeoverReason: reason }
      );
    };

    // Helper: tenta casar o texto da cliente com algum procedimento real do catálogo
    const tryMatchServiceByText = async (): Promise<BotEngineOutput | null> => {
      if (inbound.messageType !== "text" || expectingFreeText) return null;
      if (normalized.length < 3 || /^\d+$/.test(normalized)) return null;

      const matches = await WhatsAppSalonData.findServicesByQuery(
        instance.orgId,
        inbound.rawText,
        supabase
      );
      if (matches.length === 0) return null;

      if (matches.length === 1) {
        return this.selectServiceAndShowDates(
          instance,
          session,
          matches[0].service.id,
          finish,
          supabase
        );
      }

      session.context.serviceIds = matches.slice(0, SERVICES_PER_PAGE).map((m) => m.service.id);
      const lines = matches.slice(0, SERVICES_PER_PAGE).map((item, idx) => {
        const price = formatCompactPrice(item.effectivePrice, item.service.priceType);
        return `${idx + 1}. ${item.service.title} • ${price}`;
      });
      return finish(
        "SERVICES_MENU",
        `Achei estas opções parecidas ✨\n\n${lines.join("\n")}\n\n` +
          `Qual delas você quer? _(digite o número)_`
      );
    };

    // ===== TRATAMENTO DE ÁUDIO =====
    if (resolution.intent === "UNSUPPORTED_AUDIO") {
      return finish(
        session.currentState === "IDLE" ? "MAIN_MENU" : session.currentState,
        `Recebi seu áudio! 🎙️ Por aqui ainda só consigo ler texto e números.\n\n` +
          `Pode me escrever rapidinho o que procura ou digitar *4* pra falar com a ${instance.defaultProfessionalName.split(" ")[0]}!`,
        { resetInvalid: false }
      );
    }

    // ===== PÓS-ATENDIMENTO (FOTO/FEEDBACK) =====
    if (session.currentState === "POST_CARE_FEEDBACK") {
      const photoUrl =
        inbound.messageType === "image" && inbound.rawMessagePayload
          ? await WhatsAppSalonData.uploadWhatsAppPhotoToR2(
              instance.instanceName,
              inbound.rawMessagePayload
            )
          : null;

      if (inbound.messageType === "image" || resolution.intent !== "MENU") {
        const clientLabel = session.clientName || inbound.pushName || inbound.contactPhone;
        const notifyText =
          `📸 *Feedback Pós-Atendimento Recebido!*\n` +
          `👤 *Cliente:* ${clientLabel} (${inbound.contactPhone})\n` +
          (inbound.rawText ? `💬 *Mensagem:* "${inbound.rawText}"\n` : "") +
          (photoUrl ? `🖼️ *Foto salva:* ${photoUrl}` : inbound.messageType === "image" ? `🖼️ _Cliente enviou uma foto no WhatsApp._` : "");

        session.context.postCareAppointmentId = undefined;
        return finish(
          "IDLE",
          `Amei receber seu retorno! 💖 Já mandei pra ${instance.defaultProfessionalName.split(" ")[0]} ver.\n\n_Quando precisar de novo, é só dar um oi por aqui!_`,
          { notifyProfessionalText: notifyText }
        );
      }
    }

    // ===== COMANDOS GLOBAIS =====
    if (resolution.intent === "MENU") {
      return showMainMenu();
    }

    if (resolution.intent === "HANDOFF") {
      return triggerHandoff("keyword");
    }

    // ===== ESTADO: CONFIRMAÇÃO DE LEMBRETE 24H =====
    if (session.currentState === "AWAITING_REMINDER_CONFIRM") {
      const aptId = session.context.pendingReminderAppointmentId;
      if (resolution.intent === "CONFIRM_YES" && aptId) {
        await WhatsAppSalonData.confirmAppointmentByClient(
          instance.orgId,
          aptId,
          session.context.pendingReminderDispatchKey,
          supabase
        );
        const template = instance.defaultConfirmationMessage || DEFAULT_CONFIRMATION_MESSAGE;
        const msg = interpolateMessageTokens(template, {
          cliente: session.clientName || inbound.pushName || "Querida",
          servico: "seu atendimento",
          data: "",
          horario: "",
          valor: "",
        });
        session.context.pendingReminderAppointmentId = undefined;
        session.context.pendingReminderDispatchKey = undefined;
        return finish("IDLE", `✅ *Presença confirmada!*\n\n${msg}`);
      }

      if (resolution.intent === "RESCHEDULE_OR_CANCEL" && aptId) {
        session.context.selectedAppointmentId = aptId;
        session.context.pendingReminderAppointmentId = undefined;
        return this.handleAppointmentCancelCheck(instance, session, aptId, finish, supabase);
      }
    }

    // ===== ATALHOS DIRETOS (FAQ, SITE, AGENDAMENTOS, ETC.) =====
    if (/\b(site|pagina|portal|link)\b/.test(normalized) && !expectingFreeText) {
      const siteUrl = getPublicSiteUrl();
      return finish(
        "MAIN_MENU",
        `Aqui estão os atalhos do nosso site ✨\n\n` +
          `• Início: ${siteUrl}\n` +
          `• Serviços e triagem: ${siteUrl}/#servicos\n` +
          `• Meus agendamentos e propostas: ${siteUrl}/meus-agendamentos\n\n` +
          `_Se preferir, pode continuar tudo por aqui mesmo! Digite *menu*._`
      );
    }
    if (resolution.intent === "FAQ_LOCATION") return this.replyFaqTopic(1, instance, finish);
    if (resolution.intent === "FAQ_HOURS") return this.replyFaqTopic(2, instance, finish);
    if (resolution.intent === "FAQ_PAYMENT") return this.replyFaqTopic(3, instance, finish);
    if (resolution.intent === "FAQ_POLICY") return this.replyFaqTopic(4, instance, finish);
    if (resolution.intent === "FAQ") return finish("MORE_MENU", getMoreMenuText(instance));

    // ===== ESTADO: IDLE (PRIMEIRA MENSAGEM) =====
    if (session.currentState === "IDLE") {
      // Responder "0" após receber uma proposta leva direto para falar com a Gleicy
      if (resolution.extractedNumber === 0) {
        return triggerHandoff("proposal_question", "Cliente respondeu 0 para falar sobre a proposta.");
      }
      // Se já mandou o nome do procedimento logo de cara (ex: "quero fazer loiro")
      const serviceMatch = await tryMatchServiceByText();
      if (serviceMatch) return serviceMatch;

      if (resolution.intent === "SHOW_SERVICES") {
        return this.showServicesList(instance, session, 0, finish, supabase);
      }
      if (resolution.intent === "BOOKING") {
        return this.showAgendaOverview(instance, session, finish, supabase);
      }
      if (resolution.intent === "TRIAGE") {
        return this.showServicesList(instance, session, 0, finish, supabase, "Qual procedimento você deseja avaliar?");
      }
      if (resolution.intent === "MY_APPOINTMENTS") {
        return this.showMyAppointments(instance, session, inbound.contactPhone, finish, supabase);
      }
      return showMainMenu();
    }

    // ===== ESTADO: MENU PRINCIPAL (4 opções curtas!) =====
    if (session.currentState === "MAIN_MENU") {
      if (resolution.extractedNumber === 0) {
        return triggerHandoff("proposal_question", "Cliente respondeu 0 para falar diretamente com a profissional.");
      }
      if (resolution.extractedNumber === 1) {
        return this.showServicesList(instance, session, 0, finish, supabase);
      }
      if (resolution.extractedNumber === 2) {
        return this.showAgendaOverview(instance, session, finish, supabase);
      }
      if (resolution.extractedNumber === 3) {
        return finish("MORE_MENU", getMoreMenuText(instance));
      }
      if (resolution.extractedNumber === 4) {
        return triggerHandoff("menu_option");
      }

      // Palavras-chave diretas ou nome aproximado de serviço
      const serviceMatch = await tryMatchServiceByText();
      if (serviceMatch) return serviceMatch;

      if (resolution.intent === "SHOW_SERVICES") {
        return this.showServicesList(instance, session, 0, finish, supabase);
      }
      if (resolution.intent === "BOOKING") {
        return this.showAgendaOverview(instance, session, finish, supabase);
      }
      if (resolution.intent === "TRIAGE") {
        return this.showServicesList(instance, session, 0, finish, supabase, "Qual procedimento você deseja avaliar?");
      }
      if (resolution.intent === "MY_APPOINTMENTS") {
        return this.showMyAppointments(instance, session, inbound.contactPhone, finish, supabase);
      }
      if (resolution.intent === "GREETING") {
        return showMainMenu();
      }
    }

    // ===== ESTADO: SUBMENU "MEU HORÁRIO / DÚVIDAS" =====
    if (session.currentState === "MORE_MENU" || session.currentState === "FAQ_MENU") {
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) return showMainMenu();
      if (resolution.extractedNumber === 1 || resolution.intent === "MY_APPOINTMENTS") {
        return this.showMyAppointments(instance, session, inbound.contactPhone, finish, supabase);
      }
      if (resolution.extractedNumber === 2) return this.replyFaqTopic(1, instance, finish);
      if (resolution.extractedNumber === 3) return this.replyFaqTopic(3, instance, finish);
      if (resolution.extractedNumber === 4) return this.replyFaqTopic(4, instance, finish);
      if (resolution.extractedNumber === 5) return triggerHandoff("menu_option");
    }

    // ===== ESTADO: LISTA SIMPLIFICADA DE SERVIÇOS =====
    if (session.currentState === "SERVICES_MENU") {
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) {
        return showMainMenu();
      }
      const ids = session.context.serviceIds || [];
      if (resolution.extractedNumber && resolution.extractedNumber >= 1 && resolution.extractedNumber <= ids.length) {
        return this.selectServiceAndShowDates(
          instance,
          session,
          ids[resolution.extractedNumber - 1],
          finish,
          supabase
        );
      }
      // Também permite escrever o nome aproximado mesmo estando na lista!
      const serviceMatch = await tryMatchServiceByText();
      if (serviceMatch) return serviceMatch;
    }

    // ===== ESTADO: ESCOLHA DE DATA (ANTES DA TRIAGEM!) =====
    if (session.currentState === "AVAILABILITY_DATE") {
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) {
        return this.showServicesList(instance, session, 0, finish, supabase);
      }
      // Permite pedir para repetir a lista de dias (ex: "Quais os dias que vc passou?")
      if (
        session.context.selectedServiceId &&
        /\b(quais|repete|lista|passou|mostra|ver dias|dias disponiveis)\b/.test(normalized) &&
        !matchDateFromText(inbound.rawText, session.context.availableDates || [])
      ) {
        return this.showAvailableDates(instance, session, finish, supabase);
      }
      const dates = session.context.availableDates || [];
      // Se não havia serviço escolhido ainda (veio de "Ver horários livres") e digitou o nome de um serviço
      if (!session.context.selectedServiceId) {
        if (resolution.extractedNumber === 1) {
          return this.showServicesList(instance, session, 0, finish, supabase);
        }
        const serviceMatch = await tryMatchServiceByText();
        if (serviceMatch) return serviceMatch;
      } else {
        if (resolution.extractedNumber === dates.length + 1) {
          return finish(
            "PRE_RESERVATION_PERIOD",
            `Sem problemas! Qual período você prefere pra entrarmos na lista de espera?\n\n` +
              `1️⃣ Manhã\n2️⃣ Tarde\n3️⃣ Qualquer horário`
          );
        }
        if (resolution.extractedNumber && resolution.extractedNumber >= 1 && resolution.extractedNumber <= dates.length) {
          return this.showAvailableSlots(instance, session, dates[resolution.extractedNumber - 1], finish, supabase);
        }
        // Entende perguntas naturais como "Quais horários tem no dia 4 (30/12)", "30/12", "quarta", "amanhã"
        const matchedDate = matchDateFromText(inbound.rawText, dates);
        if (matchedDate) {
          return this.showAvailableSlots(instance, session, matchedDate, finish, supabase);
        }
      }
    }

    // ===== ESTADO: ESCOLHA DE HORÁRIO =====
    if (session.currentState === "AVAILABILITY_SLOT") {
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) {
        return this.showAvailableDates(instance, session, finish, supabase);
      }
      const slots = session.context.availableSlots || [];
      const chosenSlotByNumber =
        resolution.extractedNumber && resolution.extractedNumber >= 1 && resolution.extractedNumber <= slots.length
          ? slots[resolution.extractedNumber - 1]
          : null;
      const chosenSlotByText = !chosenSlotByNumber
        ? matchSlotFromText(inbound.rawText, slots)
        : null;
      const chosenSlot = chosenSlotByNumber || chosenSlotByText;

      if (chosenSlot) {
        session.context.selectedSlot = chosenSlot;

        // Se o procedimento EXIGE triagem -> mostra introdução amigável ANTES das perguntas!
        if (session.context.selectedServiceRequiresTriage) {
          return this.showTriageIntro(instance, session, finish, supabase);
        }

        // Se NÃO exige triagem -> pede nome (se não souber) ou confirma direto
        if (!session.clientName) {
          return finish(
            "BOOKING_CLIENT_NAME",
            `Perfeito: *${formatIsoDateBR(session.context.selectedDate || "")} às ${session.context.selectedSlot}* ✨\n\n` +
              `Qual é o seu *nome completo* para deixarmos reservado?`
          );
        }
        return this.showBookingConfirm(instance, session, finish);
      }

      // Se a cliente pedir outro dia direto (ex: "ver dia 28/12") mesmo estando na tela de horários
      const dates = session.context.availableDates || [];
      const switchDate = matchDateFromText(inbound.rawText, dates);
      if (switchDate) {
        return this.showAvailableSlots(instance, session, switchDate, finish, supabase);
      }
    }

    // ===== ESTADO: INTRODUÇÃO AMIGÁVEL DA TRIAGEM (POR QUÊ + 1 MIN) =====
    if (session.currentState === "TRIAGE_INTRO") {
      if (resolution.extractedNumber === 1 || resolution.intent === "CONFIRM_YES") {
        return this.startGuidedTriage(instance, session, finish, supabase);
      }
      if (resolution.extractedNumber === 2) {
        const siteUrl = getPublicSiteUrl();
        const srvQuery = session.context.selectedServiceId
          ? `/?triagem=${session.context.selectedServiceId}#servicos`
          : `/#servicos`;
        return finish(
          "IDLE",
          `Combinado! Você pode responder a triagem de *${session.context.selectedServiceTitle || "seu procedimento"}* com calma pelo site:\n` +
            `👉 ${siteUrl}${srvQuery}\n\n` +
            `Assim que enviar, a ${instance.defaultProfessionalName.split(" ")[0]} já analisa seu cabelo e confirma sua preferência *${formatIsoDateBR(session.context.selectedDate || "")} às ${session.context.selectedSlot || ""}*! 💖`
        );
      }
      if (resolution.extractedNumber === 0 || resolution.intent === "BACK") {
        return this.showAvailableDates(instance, session, finish, supabase);
      }
    }

    // ===== ESTADO: NOME DA CLIENTE PARA AGENDAMENTO DIRETO =====
    if (session.currentState === "BOOKING_CLIENT_NAME") {
      const name = inbound.rawText.trim();
      if (name.length < 2) {
        return finish("BOOKING_CLIENT_NAME", `Pode me dizer seu *nome completo*?`, {
          resetInvalid: false,
        });
      }
      session.clientName = name;
      return this.showBookingConfirm(instance, session, finish);
    }

    // Helper: só passa supabaseClient quando explicitamente definido (evita `{ supabaseClient: undefined }` quebrar getClient!)
    const serverDeps = supabase !== undefined ? { supabaseClient: supabase } : undefined;

    // ===== ESTADO: CONFIRMAR CRIAÇÃO DE AGENDAMENTO DIRETO =====
    if (session.currentState === "BOOKING_CONFIRM") {
      if (resolution.intent === "CONFIRM_YES") {
        const date = session.context.selectedDate!;
        const time = session.context.selectedSlot!;
        const duration = session.context.selectedServiceDurationMin || 60;
        const [h, m] = time.split(":").map(Number);
        const endTotal = h * 60 + m + duration;
        const endTime = `${String(Math.floor(endTotal / 60)).padStart(2, "0")}:${String(endTotal % 60).padStart(2, "0")}`;

        const created = await createPublicAppointment(
          {
            orgId: instance.orgId,
            professionalId: instance.defaultProfessionalId,
            serviceId: session.context.selectedServiceId,
            serviceTitle: session.context.selectedServiceTitle || "Atendimento",
            clientName: session.clientName || inbound.pushName || "Cliente WhatsApp",
            clientPhone: inbound.contactPhone,
            date,
            startTime: time,
            endTime,
            totalDurationMin: duration,
            price: session.context.selectedServicePrice || 0,
            status: "pending_confirmation",
          },
          serverDeps
        );

        if (created.status >= 400) {
          return finish(
            "MAIN_MENU",
            `Ops, não consegui finalizar esse horário (${created.body?.error || "indisponível"}).\n\nDigite *1* para escolher outro ou *4* para falar com a ${instance.defaultProfessionalName.split(" ")[0]}.`
          );
        }

        const portalUrl = `${getPublicSiteUrl()}/meus-agendamentos`;
        const notifyText =
          `📅 *Novo Agendamento pelo Bot WhatsApp!*\n` +
          `👤 *Cliente:* ${session.clientName} (${inbound.contactPhone})\n` +
          `💇‍♀️ *Serviço:* ${session.context.selectedServiceTitle}\n` +
          `🗓️ *Data:* ${formatIsoDateBR(date)} às ${time}`;

        session.context = {};
        return finish(
          "IDLE",
          `🎉 *Horário reservado, ${session.clientName?.split(" ")[0] || "querida"}!*\n\n` +
            `• *${created.body?.appointment?.serviceTitle || "Atendimento"}*\n` +
            `• *${formatIsoDateBR(date)} às ${time}*\n\n` +
            `Você pode acompanhar tudo em: ${portalUrl}\n` +
            `_Qualquer coisa, é só mandar um oi aqui! ✨_`,
          { notifyProfessionalText: notifyText }
        );
      }

      if (resolution.intent === "CONFIRM_NO" || resolution.intent === "BACK") {
        return showMainMenu();
      }
    }

    // ===== ESTADO: PRÉ-RESERVA =====
    if (session.currentState === "PRE_RESERVATION_PERIOD") {
      if (resolution.extractedNumber === 0 || resolution.intent === "BACK") return showMainMenu();
      const map: Record<number, "morning" | "afternoon" | "any"> = {
        1: "morning",
        2: "afternoon",
        3: "any",
      };
      if (resolution.extractedNumber && map[resolution.extractedNumber]) {
        session.context.preReservationPeriod = map[resolution.extractedNumber];
        if (!session.clientName) {
          return finish("PRE_RESERVATION_NAME", `Perfeito! Qual é o seu *nome completo*?`);
        }
        return this.completePreReservation(instance, session, inbound.contactPhone, finish, supabase);
      }
    }

    if (session.currentState === "PRE_RESERVATION_NAME") {
      const name = inbound.rawText.trim();
      if (name.length < 2) {
        return finish("PRE_RESERVATION_NAME", `Pode me dizer seu *nome completo*?`, { resetInvalid: false });
      }
      session.clientName = name;
      return this.completePreReservation(instance, session, inbound.contactPhone, finish, supabase);
    }

    // ===== ESTADO: TRIAGEM GUIADA =====
    if (session.currentState === "TRIAGE_STEP") {
      return this.handleTriageStepAnswer(instance, session, inbound, resolution, finish, supabase);
    }

    // ===== ESTADO: FOTO DE INSPIRAÇÃO OPCIONAL (RESULTADO DESEJADO) =====
    if (session.currentState === "TRIAGE_INSPIRATION_PHOTO") {
      if (inbound.messageType === "image") {
        const uploadedUrl = inbound.rawMessagePayload
          ? await WhatsAppSalonData.uploadWhatsAppPhotoToR2(
              instance.instanceName,
              inbound.rawMessagePayload
            )
          : null;
        if (uploadedUrl) {
          session.context.triageInspirationPhoto = uploadedUrl;
        }
        if (!session.clientName) {
          return finish("TRIAGE_CLIENT_NAME", `Amei a referência! ✨ Só me diz seu *nome completo* pra finalizar:`);
        }
        return this.showTriageSummary(session, finish);
      }

      const skipInspiration =
        resolution.intent === "SKIP" ||
        resolution.intent === "CONFIRM_NO" ||
        resolution.extractedNumber === 1 ||
        /\b(nao|pular|sem foto|depois|nenhuma|nao quero|nao tenho|seguir|continuar|pronto)\b/.test(
          normalized
        );

      if (skipInspiration) {
        if (!session.clientName) {
          return finish("TRIAGE_CLIENT_NAME", `Sem problemas! 😊 Só me diz seu *nome completo* pra finalizar:`);
        }
        return this.showTriageSummary(session, finish);
      }

      return finish(
        "TRIAGE_INSPIRATION_PHOTO",
        `Se quiser, é só mandar a *foto do resultado desejado* aqui no chat 📸\n` +
          `Ou digite *1* (ou *"pular"*) para seguir sem foto!`,
        { resetInvalid: false }
      );
    }

    if (session.currentState === "TRIAGE_CLIENT_NAME") {
      const name = inbound.rawText.trim();
      if (name.length < 2) {
        return finish("TRIAGE_CLIENT_NAME", `Qual é o seu *nome completo* pra enviarmos pra Gleicy?`, {
          resetInvalid: false,
        });
      }
      session.clientName = name;
      return this.showTriageSummary(session, finish);
    }

    if (session.currentState === "TRIAGE_CONFIRM") {
      if (resolution.intent === "CONFIRM_YES") {
        const form = await WhatsAppSalonData.getTriageForm(
          instance.orgId,
          session.context.triageFormId,
          supabase,
          session.context.selectedServiceTitle
        );
        const questionById = new Map((form?.questions || []).map((q) => [q.id, q]));
        const orderById = new Map((form?.questions || []).map((q, idx) => [q.id, q.order ?? idx + 1]));

        const answersList = Object.entries(session.context.triageAnswers || {})
          .map(([questionId, val]) => {
            const q = questionById.get(questionId);
            const questionTitle = q?.title || "Pergunta";
            const isPhotoQuestion = q?.type === "photo_upload";

            if (isPhotoQuestion) {
              const isUrl = typeof val === "string" && /^https?:\/\//.test(val);
              return {
                questionId,
                questionTitle,
                answerText: isUrl ? "Foto enviada acima 📸" : String(val),
                photoUrls: isUrl ? [val] : undefined,
              };
            }

            return {
              questionId,
              questionTitle,
              answerText: Array.isArray(val) ? val.join(", ") : String(val),
              selectedOptionLabels: Array.isArray(val) ? val : undefined,
            };
          })
          .sort(
            (a, b) =>
              (orderById.get(a.questionId) ?? 999) - (orderById.get(b.questionId) ?? 999)
          );
        const photoArr = session.context.triagePhotos || [];
        const serviceTitle = session.context.selectedServiceTitle || "Avaliação Capilar";
        const profFirst = instance.defaultProfessionalName.split(" ")[0];
        const res = await createPublicTriageSubmission(
          {
            orgId: instance.orgId,
            formId: session.context.triageFormId || "default-triage",
            serviceId: session.context.selectedServiceId || "",
            serviceTitle,
            clientName: session.clientName || inbound.pushName || "Cliente WhatsApp",
            clientPhone: inbound.contactPhone,
            preferredDate: session.context.selectedDate,
            preferredTimeSlot: session.context.selectedSlot,
            answers: answersList,
            photos: {
              currentHairRoot: photoArr[0],
              currentHairLength: photoArr[1],
              inspirationDesired: session.context.triageInspirationPhoto || photoArr[2],
            },
          },
          serverDeps
        );

        if (res.status >= 400) {
          console.error("[WhatsApp Bot] Erro ao salvar triagem:", res.status, res.body);
          return finish(
            "MAIN_MENU",
            `Ops, não consegui enviar sua triagem agora. Você pode preencher pelo site: ${getPublicSiteUrl()}`
          );
        }

        const dateLine = session.context.selectedDate
          ? `\n🗓️ *Data preferida:* ${formatIsoDateBR(session.context.selectedDate)} ${session.context.selectedSlot ? `às ${session.context.selectedSlot}` : ""}`
          : "";

        const totalPhotos = photoArr.length + (session.context.triageInspirationPhoto ? 1 : 0);
        const notifyText =
          `📋 *Nova Triagem Recebida pelo WhatsApp!*\n` +
          `👤 *Cliente:* ${session.clientName} (${inbound.contactPhone})\n` +
          `💇‍♀️ *Serviço:* ${serviceTitle}` +
          dateLine +
          `\n📸 *Fotos:* ${totalPhotos}`;

        const firstName = session.clientName?.split(" ")[0] || "querida";
        session.context = {};
        return finish(
          "IDLE",
          `Prontinho, *${firstName}*! Recebemos tudo com carinho 💖\n\n` +
            `Agora a *${profFirst}* vai analisar suas respostas` +
            (totalPhotos > 0 ? ` e suas fotos` : ``) +
            ` com atenção para entender exatamente o que é preciso para chegar no resultado final do seu *${serviceTitle}*.\n\n` +
            `Ela vai te responder por aqui mesmo *dentro de algumas horas* com sua avaliação e proposta personalizada! ✨`,
          { notifyProfessionalText: notifyText }
        );
      }

      if (resolution.intent === "CONFIRM_NO") {
        return this.startGuidedTriage(instance, session, finish, supabase);
      }
    }

    // ===== ESTADO: MEUS AGENDAMENTOS =====
    if (session.currentState === "MY_APPOINTMENTS") {
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) return showMainMenu();
      const aptIds = session.context.appointmentIds || [];
      if (resolution.extractedNumber && resolution.extractedNumber >= 1 && resolution.extractedNumber <= aptIds.length) {
        session.context.selectedAppointmentId = aptIds[resolution.extractedNumber - 1];
        return finish(
          "APPOINTMENT_ACTION",
          `O que você precisa fazer?\n\n` +
            `1️⃣ Confirmar presença\n` +
            `2️⃣ Remarcar ou cancelar\n` +
            `0️⃣ Voltar`
        );
      }
    }

    if (session.currentState === "APPOINTMENT_ACTION") {
      const aptId = session.context.selectedAppointmentId;
      if (resolution.intent === "BACK" || resolution.extractedNumber === 0) return showMainMenu();
      if (aptId && (resolution.extractedNumber === 1 || resolution.intent === "CONFIRM_YES")) {
        await WhatsAppSalonData.confirmAppointmentByClient(instance.orgId, aptId, undefined, supabase);
        return finish("IDLE", `✅ *Presença confirmada!* Te esperamos no *${instance.salonName}* ✨`);
      }
      if (aptId && (resolution.extractedNumber === 2 || resolution.intent === "RESCHEDULE_OR_CANCEL")) {
        return this.handleAppointmentCancelCheck(instance, session, aptId, finish, supabase);
      }
    }

    if (session.currentState === "CANCEL_CONFIRM_24H") {
      const aptId = session.context.selectedAppointmentId;
      if (aptId && resolution.intent === "CONFIRM_YES") {
        await WhatsAppSalonData.cancelAppointmentByClient(
          instance.orgId,
          aptId,
          "[Cancelado pela cliente via WhatsApp Bot]",
          supabase
        );
        const notifyText =
          `⚠️ *Agendamento Cancelado via WhatsApp*\n` +
          `👤 *Cliente:* ${session.clientName || inbound.contactPhone}\n` +
          `🆔 *ID:* ${aptId}`;
        session.context = {};
        return finish(
          "IDLE",
          `Prontinho, seu cancelamento foi registrado. Se quiser escolher outra data depois, é só mandar um oi! 🌿`,
          { notifyProfessionalText: notifyText }
        );
      }
      if (resolution.intent === "CONFIRM_NO" || resolution.extractedNumber === 2) {
        return triggerHandoff("cancel_under_24h", "Cliente solicitou atendimento sobre cancelamento/remarcação.");
      }
    }

    // ===== FALLBACK GENTIL (tenta casar nome de serviço antes de dizer que não entendeu!) =====
    const lateMatch = await tryMatchServiceByText();
    if (lateMatch) return lateMatch;

    const attempts = (session.context.invalidAttempts || 0) + 1;
    session.context.invalidAttempts = attempts;

    if (attempts >= 2) {
      return finish(
        "MAIN_MENU",
        `Não entendi certinho 😊\n\n` + getMainMenuText(instance, session.clientName?.split(" ")[0]),
        { resetInvalid: true }
      );
    }

    return finish(
      session.currentState,
      `Desculpe, não entendi essa parte 😊 Pode responder com o *número* da opção, *menu* para voltar ou *atendente* para falar com a ${instance.defaultProfessionalName.split(" ")[0]}.`,
      { resetInvalid: false }
    );
  }

  private static async replyFaqTopic(
    topic: number,
    instance: WhatsAppInstanceContext,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>
  ): Promise<BotEngineOutput> {
    const cfg = instance.botConfig;
    let reply = "";

    switch (topic) {
      case 1:
        reply =
          `📍 *${instance.salonName}*\n` +
          `• ${instance.salonAddress || `${instance.salonCity} - ${instance.salonState}`}\n` +
          `• ${cfg.businessHoursText || "Terça a Sábado, das 09h às 18h."}\n` +
          (cfg.mapsUrl ? `• Mapa: ${cfg.mapsUrl}\n` : "") +
          `\n_Digite *1* para ver serviços ou *menu* para voltar._`;
        break;
      case 2:
        reply =
          `⏰ *Horários*\n${cfg.businessHoursText || "Terça a Sábado, das 09h às 18h."}\n\n_Digite *2* para ver datas livres ou *menu*._`;
        break;
      case 3:
        reply =
          `💳 *Pagamento*\n${cfg.paymentInfoText || "Aceitamos Pix, cartão e dinheiro."}\n` +
          `⚡ *${instance.pixDiscountPercent}% de desconto no Pix* em propostas!\n\n_Digite *menu* para voltar._`;
        break;
      case 4:
        reply =
          `📋 *Política de Remarcação (24h)*\n\n${cfg.cancellationPolicyText || DEFAULT_CONFIRMATION_MESSAGE}\n\n_Digite *menu* para voltar._`;
        break;
      default:
        reply = `Qual procedimento você gostaria? Digite *1* para ver os serviços ✨`;
        break;
    }

    return finish("MORE_MENU", reply);
  }

  /**
   * Lista visualmente simplificada dos serviços disponíveis.
   */
  private static async showServicesList(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    page: number,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null,
    customTitle?: string
  ): Promise<BotEngineOutput> {
    const { services, campaign } = await WhatsAppSalonData.getActiveServices(instance.orgId, supabase);

    if (services.length === 0) {
      return finish(
        "MAIN_MENU",
        `Veja nossos serviços aqui: ${getPublicSiteUrl()}\n\n_Ou digite *4* para falar com a ${instance.defaultProfessionalName.split(" ")[0]}._`
      );
    }

    const slice = services.slice(0, SERVICES_PER_PAGE);
    session.context.serviceIds = slice.map((s) => s.service.id);
    session.context.servicePage = page;

    const lines = slice.map((item, idx) => {
      const price = formatCompactPrice(item.effectivePrice, item.service.priceType);
      const promo = item.hasPromo ? " 🔥" : "";
      return `${idx + 1}. ${item.service.title} • ${price}${promo}`;
    });

    const header =
      customTitle ||
      (campaign ? `🔥 *Serviços (${campaign.name}):*` : `✨ *Nossos serviços:*`);

    return finish(
      "SERVICES_MENU",
      `${header}\n\n${lines.join("\n")}\n\n` +
        `Qual te interessou? _Digite o número ou o nome 💖_\n` +
        `🌐 Ver com fotos: ${getPublicSiteUrl()}/#servicos`
    );
  }

  /**
   * Exibe apenas as datas com agenda aberta e alerta que os horários variam conforme o procedimento.
   */
  private static async showAgendaOverview(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    session.context.selectedServiceId = undefined;
    const days = await WhatsAppSalonData.getOpenAvailableDays(instance.orgId, 7, supabase);

    if (days.length === 0) {
      return finish(
        "MAIN_MENU",
        `No momento nossa agenda online está sem datas abertas, mas posso te colocar na lista de espera! 😊\n\n` +
          `Digite *1* para escolher o procedimento desejado.`
      );
    }

    const lines = days.map(
      (d) => `• ${formatIsoDateBR(d.date).slice(0, 5)} (${getWeekdayNameBR(d.date)})`
    );

    return finish(
      "AVAILABILITY_DATE",
      `📅 *Próximos dias com agenda aberta:*\n\n${lines.join("\n")}\n\n` +
        `_Os horários livres exatos variam conforme a duração de cada procedimento 😉_\n\n` +
        `Qual procedimento você quer fazer? _Escreva o nome (ex: corte, loiros) ou digite *1* para ver a lista!_`
    );
  }

  /**
   * Seleciona o serviço e já leva direto para escolha de DATA (antes da triagem!).
   */
  private static async selectServiceAndShowDates(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    serviceId: string,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const { services } = await WhatsAppSalonData.getActiveServices(instance.orgId, supabase);
    const found = services.find((s) => s.service.id === serviceId);
    if (!found) {
      return this.showServicesList(instance, session, 0, finish, supabase);
    }

    session.context.selectedServiceId = found.service.id;
    session.context.selectedServiceTitle = found.service.title;
    session.context.selectedServiceRequiresTriage = found.service.requiresTriage;
    session.context.selectedServicePrice = found.effectivePrice;
    session.context.selectedServiceDurationMin = found.totalDurationMin;
    session.context.triageFormId = found.service.triageFormId;

    return this.showAvailableDates(instance, session, finish, supabase, found.effectivePrice, found.service.priceType);
  }

  private static async showAvailableDates(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null,
    priceValue?: number,
    priceType?: string
  ): Promise<BotEngineOutput> {
    const [{ services, campaign }] = await Promise.all([
      WhatsAppSalonData.getActiveServices(instance.orgId, supabase),
    ]);
    const foundService = services.find((s) => s.service.id === session.context.selectedServiceId)?.service;

    const feasibleDays = foundService
      ? await WhatsAppSalonData.getDatesWithAvailableSlots(
          {
            orgId: instance.orgId,
            service: foundService,
            defaultProfessionalId: instance.defaultProfessionalId,
            maxParallelInPause: instance.maxParallelInPause,
            campaign,
            limit: 12,
          },
          supabase
        )
      : (await WhatsAppSalonData.getOpenAvailableDays(instance.orgId, 7, supabase)).map((d) => ({
          date: d.date,
          slots: [],
        }));

    session.context.availableDates = feasibleDays.map((d) => d.date);

    const srvTitle = session.context.selectedServiceTitle || "seu atendimento";
    const priceNote =
      priceValue !== undefined ? ` _(${formatCompactPrice(priceValue, priceType)})_` : "";

    if (feasibleDays.length === 0) {
      return finish(
        "PRE_RESERVATION_PERIOD",
        `Ótima escolha: *${srvTitle}*${priceNote} ✨\n\n` +
          `No momento não encontrei horário livre que comporte a duração completa desse procedimento na agenda online. Quer entrar na lista de espera?\n` +
          `1️⃣ Manhã\n2️⃣ Tarde\n3️⃣ Qualquer horário`
      );
    }

    const lines = feasibleDays.map(
      (d, idx) => `${idx + 1}. ${formatIsoDateBR(d.date).slice(0, 5)} (${getWeekdayNameBR(d.date)})`
    );

    return finish(
      "AVAILABILITY_DATE",
      `Ótima escolha: *${srvTitle}*${priceNote} ✨\n\n` +
        `Primeiro, qual dia fica melhor pra você?\n` +
        `_Ao escolher o dia, te mostro os horários livres — e dá pra trocar se precisar 😉_\n\n` +
        `${lines.join("\n")}\n` +
        `${feasibleDays.length + 1}. Outra data (lista de espera)\n` +
        `0. Ver outros serviços`
    );
  }

  private static async showAvailableSlots(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    date: string,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const [{ services, campaign }, days] = await Promise.all([
      WhatsAppSalonData.getActiveServices(instance.orgId, supabase),
      WhatsAppSalonData.getOpenAvailableDays(instance.orgId, 14, supabase),
    ]);

    const foundService = services.find((s) => s.service.id === session.context.selectedServiceId)?.service;
    const dayCfg = days.find((d) => d.date === date);

    if (!foundService) {
      return this.showServicesList(instance, session, 0, finish, supabase);
    }

    const slots = await WhatsAppSalonData.getAvailableSlotsForDate(
      {
        orgId: instance.orgId,
        service: foundService,
        date,
        professionalId: dayCfg?.professionalId || instance.defaultProfessionalId,
        openTime: dayCfg?.startTime,
        closeTime: dayCfg?.endTime,
        breakStart: dayCfg?.breakStart,
        breakEnd: dayCfg?.breakEnd,
        maxParallelInPause: instance.maxParallelInPause,
        campaign,
      },
      supabase
    );

    session.context.selectedDate = date;

    if (slots.length === 0) {
      return finish(
        "AVAILABILITY_DATE",
        `😕 Nesse dia (${formatIsoDateBR(date).slice(0, 5)}) não cabe *${foundService.title}*.\n\n` +
          `Digite o número de outro dia da lista ou *0* para voltar.`
      );
    }

    const limited = slots.slice(0, 12);
    session.context.availableSlots = limited;
    const lines = limited.map((slot, idx) => `${idx + 1}. ${slot}`);

    return finish(
      "AVAILABILITY_SLOT",
      `⏰ Horários livres em *${formatIsoDateBR(date).slice(0, 5)} (${getWeekdayNameBR(date)})*:\n\n` +
        `${lines.join("\n")}\n\n` +
        `Qual horário prefere? _Digite o número ou *0* para ver outro dia._`
    );
  }

  /**
   * Explicação leve e acolhedora do porquê da triagem antes de começar as perguntas.
   */
  private static async showTriageIntro(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const form = await WhatsAppSalonData.getTriageForm(
      instance.orgId,
      session.context.triageFormId,
      supabase,
      session.context.selectedServiceTitle
    );

    if (!form || form.questions.length === 0) {
      return finish(
        "IDLE",
        `Anotado *${formatIsoDateBR(session.context.selectedDate || "")} às ${session.context.selectedSlot}*! ✨\n\n` +
          `Para finalizar a avaliação do seu cabelo, preencha rapidinho aqui: ${getPublicSiteUrl()}`
      );
    }

    session.context.triageFormId = form.id;
    const profFirst = instance.defaultProfessionalName.split(" ")[0];
    const srvName = session.context.selectedServiceTitle || "seu procedimento";
    const qCount = form.questions.length;

    return finish(
      "TRIAGE_INTRO",
      `Anotado: *${srvName}* no dia *${formatIsoDateBR(session.context.selectedDate || "").slice(0, 5)} às ${session.context.selectedSlot}* 💛\n\n` +
        `Antes de confirmar, preciso te fazer *${qCount} perguntinhas rapidinhas* (leva cerca de 1 minutinho!).\n\n` +
        `A *${profFirst}* vai analisar suas respostas para entender certinho o que é preciso para chegar no resultado final do seu *${srvName}* — e te responde dentro de algumas horas! ✨\n\n` +
        `Podemos começar?\n` +
        `1. Sim, vamos lá!\n` +
        `2. Prefiro fazer pelo site`
    );
  }

  private static async showBookingConfirm(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>
  ): Promise<BotEngineOutput> {
    return finish(
      "BOOKING_CONFIRM",
      `Confira se está certinho ✨\n\n` +
        `• *Nome:* ${session.clientName}\n` +
        `• *Serviço:* ${session.context.selectedServiceTitle}\n` +
        `• *Dia:* ${formatIsoDateBR(session.context.selectedDate || "")} às *${session.context.selectedSlot}*\n` +
        `• *Valor:* ${formatBRL(session.context.selectedServicePrice || 0)}\n\n` +
        `1️⃣ Confirmar\n` +
        `2️⃣ Cancelar`
    );
  }

  private static async completePreReservation(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    contactPhone: string,
    finish: (state: BotState, reply: string, opts?: any) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const periodMap: Record<string, "manha" | "tarde" | "qualquer"> = {
      morning: "manha",
      afternoon: "tarde",
      any: "qualquer",
    };

    const serverDeps = supabase !== undefined ? { supabaseClient: supabase } : undefined;
    await createPublicPreReservation(
      {
        orgId: instance.orgId,
        serviceId: session.context.selectedServiceId,
        serviceName: session.context.selectedServiceTitle || "Atendimento",
        clientName: session.clientName || "Cliente WhatsApp",
        clientPhone: contactPhone,
        preferredPeriod: periodMap[session.context.preReservationPeriod || "any"] || "qualquer",
      },
      serverDeps
    );

    const notifyText =
      `🗓️ *Nova Pré-Reserva (Lista de Espera) via WhatsApp*\n` +
      `👤 *Cliente:* ${session.clientName} (${contactPhone})\n` +
      `💇‍♀️ *Serviço:* ${session.context.selectedServiceTitle || "Atendimento"}\n` +
      `🕒 *Período:* ${session.context.preReservationPeriod || "any"}`;

    session.context = {};
    return finish(
      "IDLE",
      `Prontinho! Te coloquei na lista de espera 💖\n\nAssim que abrir uma vaga no seu período, a ${instance.defaultProfessionalName.split(" ")[0]} te chama por aqui!`,
      { notifyProfessionalText: notifyText }
    );
  }

  private static async startGuidedTriage(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const form = await WhatsAppSalonData.getTriageForm(
      instance.orgId,
      session.context.triageFormId,
      supabase,
      session.context.selectedServiceTitle
    );

    if (!form || form.questions.length === 0) {
      return finish(
        "MAIN_MENU",
        `Preencha rapidinho sua avaliação no site:\n👉 ${getPublicSiteUrl()}`
      );
    }

    session.context.triageFormId = form.id;
    session.context.triageQuestionIndex = 0;
    session.context.triageAnswers = {};
    session.context.triagePhotos = [];

    return finish(
      "TRIAGE_STEP",
      this.formatTriageQuestion(form.questions[0], 0, form.questions.length)
    );
  }

  private static formatTriageQuestion(q: any, index: number, total: number): string {
    let text = `*${index + 1}/${total}* — ${q.title || q.label}\n`;

    if (q.type === "photo_upload") {
      text += `\n📸 Mande uma *foto do seu cabelo* em luz natural` + (q.required ? `.` : ` ou digite *pular*.`);
      return text;
    }

    if (Array.isArray(q.options) && q.options.length > 0) {
      text +=
        "\n" +
        q.options
          .map((opt: any, i: number) => `${i + 1}. ${typeof opt === "string" ? opt : opt.label}`)
          .join("\n");
      if (q.type === "multiple_choice") {
        text += `\n\n_Pode marcar mais de um número (ex: 1, 3)._`;
      }
    } else {
      text += `\n_Pode responder com suas palavras ou digitar *1* (ou "pular") para não responder 😊_`;
    }
    return text;
  }

  private static async handleTriageStepAnswer(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    inbound: InboundBotMessage,
    resolution: any,
    finish: (state: BotState, reply: string, opts?: any) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const form = await WhatsAppSalonData.getTriageForm(
      instance.orgId,
      session.context.triageFormId,
      supabase,
      session.context.selectedServiceTitle
    );
    if (!form) return finish("MAIN_MENU", `Formulário indisponível. Acesse ${getPublicSiteUrl()}`);

    const idx = session.context.triageQuestionIndex ?? 0;
    const question = form.questions[idx];
    if (!question) {
      return this.showTriageSummary(session, finish);
    }

    const answers = session.context.triageAnswers || {};

    if (question.type === "photo_upload") {
      if (inbound.messageType === "image") {
        const uploadedUrl = inbound.rawMessagePayload
          ? await WhatsAppSalonData.uploadWhatsAppPhotoToR2(instance.instanceName, inbound.rawMessagePayload)
          : null;
        if (uploadedUrl) {
          session.context.triagePhotos = [...(session.context.triagePhotos || []), uploadedUrl];
          answers[question.id] = uploadedUrl;
        } else {
          answers[question.id] = "Foto enviada no WhatsApp";
        }
      } else if (resolution.intent === "SKIP") {
        answers[question.id] = "Cliente preferiu enviar depois";
      } else {
        return finish(
          "TRIAGE_STEP",
          `📸 Pode mandar uma *foto do cabelo* aqui mesmo ou digitar *pular* pra seguir!`,
          { resetInvalid: false }
        );
      }
    } else if (Array.isArray(question.options) && question.options.length > 0) {
      const nums: number[] =
        resolution.extractedNumbers?.length > 0
          ? resolution.extractedNumbers
          : resolution.extractedNumber
            ? [resolution.extractedNumber]
            : [];
      const valid = nums.filter((n) => n >= 1 && n <= question.options!.length);
      if (valid.length === 0) {
        return finish(
          "TRIAGE_STEP",
          `Escolha um número de *1 a ${question.options.length}*:\n\n` +
            this.formatTriageQuestion(question, idx, form.questions.length),
          { resetInvalid: false }
        );
      }
      answers[question.id] =
        question.type === "multiple_choice"
          ? valid.map((n) => {
              const opt = question.options![n - 1];
              return typeof opt === "string" ? opt : opt.label;
            })
          : (() => {
              const opt = question.options[valid[0] - 1];
              return typeof opt === "string" ? opt : opt.label;
            })();
    } else {
      const textAnswer = inbound.rawText.trim();
      const normAnswer = normalizeBotText(textAnswer);
      const wantsToSkip =
        resolution.intent === "SKIP" ||
        resolution.intent === "CONFIRM_NO" ||
        resolution.extractedNumber === 1 ||
        normAnswer === "1" ||
        /\b(pular|nao quero|nao sei|nao tenho|sem resposta|prefiro nao|depois|nenhum|nenhuma)\b/.test(
          normAnswer
        );

      if (wantsToSkip) {
        answers[question.id] = "Cliente preferiu não responder";
      } else if (textAnswer.length < 2) {
        return finish(
          "TRIAGE_STEP",
          `Pode escrever só um pouquinho mais ou digitar *1* (ou *"pular"*) para seguir 😊`,
          { resetInvalid: false }
        );
      } else {
        answers[question.id] = textAnswer;
      }
    }

    session.context.triageAnswers = answers;
    const nextIdx = idx + 1;
    session.context.triageQuestionIndex = nextIdx;

    if (nextIdx < form.questions.length) {
      return finish(
        "TRIAGE_STEP",
        this.formatTriageQuestion(form.questions[nextIdx], nextIdx, form.questions.length)
      );
    }

    // Antes do resumo final, oferece envio OPCIONAL de foto de inspiração do resultado desejado
    const srvName = session.context.selectedServiceTitle || "seu procedimento";
    return finish(
      "TRIAGE_INSPIRATION_PHOTO",
      `Última coisinha (opcional) 💖\n\n` +
        `Você tem alguma *foto de inspiração* do resultado que gostaria no seu *${srvName}*?\n\n` +
        `📸 Pode mandar a foto aqui agora mesmo\n` +
        `1. Pular essa parte`
    );
  }

  private static async showTriageSummary(
    session: WhatsAppSessionRecord,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>
  ): Promise<BotEngineOutput> {
    const dateLine = session.context.selectedDate
      ? `• *Dia desejado:* ${formatIsoDateBR(session.context.selectedDate)} às ${session.context.selectedSlot || ""}\n`
      : "";
    const inspLine = session.context.triageInspirationPhoto
      ? `• *Foto de inspiração:* anexada ✅\n`
      : "";
    return finish(
      "TRIAGE_CONFIRM",
      `Tudo prontinho pra enviar! ✨\n\n` +
        `• *Nome:* ${session.clientName}\n` +
        `• *Serviço:* ${session.context.selectedServiceTitle || "Avaliação"}\n` +
        dateLine +
        inspLine +
        `\n1. Enviar agora\n` +
        `2. Refazer respostas`
    );
  }

  private static async showMyAppointments(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    contactPhone: string,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    const [lookup, pending] = await Promise.all([
      lookupClientPortalRecords(
        contactPhone,
        supabase !== undefined ? { supabaseClient: supabase, orgId: instance.orgId } : { orgId: instance.orgId }
      ),
      WhatsAppSalonData.getPendingTriagesByPhone(instance.orgId, contactPhone, supabase),
    ]);

    const todayISO = getBrazilDateParts().isoDate;
    const upcoming = (lookup.body.appointments || []).filter(
      (a) => a.status !== "cancelled" && a.status !== "completed" && a.date >= todayISO
    );
    const activeProposals = (lookup.body.proposals || []).filter(
      (p) => p.status === "sent" || p.status === "draft"
    );

    if (
      upcoming.length === 0 &&
      activeProposals.length === 0 &&
      pending.triages.length === 0 &&
      pending.preReservations.length === 0
    ) {
      return finish(
        "MAIN_MENU",
        `Não achei agendamentos futuros nesse número ainda 😊\n\n` +
          `Quer agendar? Digite *1* para ver os serviços ou *2* para ver os dias livres! ✨\n` +
          `🌐 Portal: ${getPublicSiteUrl()}/meus-agendamentos`
      );
    }

    const baseUrl = getPublicSiteUrl();
    const profFirst = instance.defaultProfessionalName.split(" ")[0];
    let msg = `Seus registros no *${instance.salonName}* ✨\n\n`;

    if (activeProposals.length > 0) {
      msg += `📜 *Propostas prontas:*\n`;
      for (const prop of activeProposals.slice(0, 3)) {
        msg += `• ${prop.title} (${formatCompactPrice(prop.totalWithDiscount)})\n  ${baseUrl}/proposta/${prop.id}\n`;
      }
      msg += `\n`;
    }

    if (pending.triages.length > 0) {
      msg += `📋 *Aguardando proposta da ${profFirst}:*\n`;
      for (const t of pending.triages.slice(0, 5)) {
        const pref = t.preferredDate
          ? ` • ${formatIsoDateBR(t.preferredDate).slice(0, 5)}${t.preferredTimeSlot ? ` às ${t.preferredTimeSlot}` : ""}`
          : "";
        msg += `• ${t.serviceTitle}${pref} _(em análise)_\n`;
      }
      msg += `\n`;
    }

    if (pending.preReservations.length > 0) {
      msg += `⏳ *Lista de espera:*\n`;
      for (const p of pending.preReservations.slice(0, 3)) {
        const periodLabel =
          p.preferredPeriod === "manha"
            ? "manhã"
            : p.preferredPeriod === "tarde"
              ? "tarde"
              : "qualquer horário";
        msg += `• ${p.serviceName} _(${periodLabel})_\n`;
      }
      msg += `\n`;
    }

    if (upcoming.length > 0) {
      msg += `📅 *Agendamentos:*\n`;
      session.context.appointmentIds = upcoming.slice(0, 5).map((a) => a.id);
      upcoming.slice(0, 5).forEach((apt, idx) => {
        const statusText = apt.clientConfirmedAt ? " ✅" : "";
        msg += `${idx + 1}. ${formatIsoDateBR(apt.date).slice(0, 5)} às ${apt.startTime} • ${apt.serviceTitle}${statusText}\n`;
      });
      msg += `\n_Digite o número do agendamento para confirmar ou remarcar, ou *0* para voltar._`;
      return finish("MY_APPOINTMENTS", msg);
    }

    return finish(
      "MAIN_MENU",
      msg +
        `_Assim que a ${profFirst} finalizar sua avaliação, te enviamos por aqui!_\n` +
        `🌐 Acompanhar no site: ${baseUrl}/meus-agendamentos`
    );
  }

  private static async handleAppointmentCancelCheck(
    instance: WhatsAppInstanceContext,
    session: WhatsAppSessionRecord,
    appointmentId: string,
    finish: (state: BotState, reply: string) => Promise<BotEngineOutput>,
    supabase?: SupabaseClient | null
  ): Promise<BotEngineOutput> {
    let hoursUntil = 48;
    let aptLabel = "seu agendamento";

    if (supabase) {
      const { data: apt } = await supabase
        .from("appointments")
        .select("date, start_time, service_title")
        .eq("id", appointmentId)
        .eq("org_id", instance.orgId)
        .maybeSingle();

      if (apt?.date) {
        const aptMs = parseBrazilDateTimeToUtcMs(apt.date, apt.start_time || "09:00");
        hoursUntil = (aptMs - Date.now()) / (1000 * 60 * 60);
        aptLabel = `${apt.service_title || "Atendimento"} (${formatIsoDateBR(apt.date).slice(0, 5)} às ${apt.start_time})`;
      }
    }

    if (hoursUntil < 24) {
      return finish(
        "CANCEL_CONFIRM_24H",
        `⚠️ *${aptLabel}*\n\n` +
          `Como faltam menos de *24 horas*, nossa política prevê *50% como crédito* válido por 15 dias para remarcar.\n\n` +
          `1️⃣ Cancelar ciente da política\n` +
          `2️⃣ Falar com a ${instance.defaultProfessionalName.split(" ")[0]}`
      );
    }

    return finish(
      "CANCEL_CONFIRM_24H",
      `Você está no prazo gratuito (mais de 24h) para cancelar *${aptLabel}*.\n\n` +
        `1️⃣ Confirmar cancelamento\n` +
        `2️⃣ Falar com a ${instance.defaultProfessionalName.split(" ")[0]} para remarcar`
    );
  }
}
