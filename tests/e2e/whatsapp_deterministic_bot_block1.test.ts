import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  extractNumericChoice,
  extractMultipleNumbers,
  matchDateFromText,
  matchSlotFromText,
  normalizeBotText,
  parseBrazilDateTimeToUtcMs,
} from "@/lib/whatsapp/textNormalization";
import { DeterministicIntentResolver } from "@/lib/whatsapp/intentResolver";
import { DeterministicWhatsAppBotEngine } from "@/lib/whatsapp/botEngine";
import { resetInMemoryWhatsAppStore, WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import {
  computeAiCostReport,
  estimatePortugueseTokens,
  wouldMessageTriggerHybridAi,
} from "@/lib/whatsapp/aiCostEstimator";

describe("Bloco 1 — Normalização e Parser Determinístico (Sem IA)", () => {
  it("normalizes accents, emojis and extracts numeric choices", () => {
    expect(normalizeBotText("Opção 1️⃣")).toBe("opcao 1");
    expect(extractNumericChoice(normalizeBotText("1️⃣"))).toBe(1);
    expect(extractNumericChoice(normalizeBotText("1."))).toBe(1);
    expect(extractNumericChoice(normalizeBotText("Opção 2"))).toBe(2);
    expect(extractNumericChoice(normalizeBotText("UM"))).toBe(1);
    expect(extractNumericChoice(normalizeBotText("0"))).toBe(0);
    expect(extractMultipleNumbers(normalizeBotText("1, 3 e 4"))).toEqual([1, 3, 4]);

    const dates = ["2026-12-26", "2026-12-28", "2026-12-29", "2026-12-30"];
    expect(matchDateFromText("Quais horários tem no dia 4 (30/12)", dates)).toBe("2026-12-30");
    expect(matchDateFromText("tem vaga na segunda?", dates)).toBe("2026-12-28");
    expect(matchDateFromText("dia 29/12", dates)).toBe("2026-12-29");
    expect(matchSlotFromText("pode ser as 14h?", ["09:00", "14:00", "16:30"])).toBe("14:00");
    expect(matchSlotFromText("prefiro 16:30", ["09:00", "14:00", "16:30"])).toBe("16:30");
  });

  it("resolves keywords without accents and respects free-text triage step", async () => {
    const resolver = new DeterministicIntentResolver();

    const loc = await resolver.resolve({
      orgId: "org-1",
      sessionState: "MAIN_MENU",
      normalizedText: normalizeBotText("Qual o endereço? Onde fica?"),
      rawText: "Qual o endereço? Onde fica?",
      messageType: "text",
      botConfig: {},
    });
    expect(loc.intent).toBe("FAQ_LOCATION");

    const freeText = await resolver.resolve({
      orgId: "org-1",
      sessionState: "TRIAGE_STEP",
      normalizedText: normalizeBotText("Fiz progressiva e quero saber sobre mechas"),
      rawText: "Fiz progressiva e quero saber sobre mechas",
      messageType: "text",
      botConfig: {},
      expectingFreeText: true,
    });
    expect(freeText.intent).toBe("FREE_TEXT_STEP");

    const audio = await resolver.resolve({
      orgId: "org-1",
      sessionState: "MAIN_MENU",
      normalizedText: "",
      rawText: "",
      messageType: "audio",
      botConfig: {},
    });
    expect(audio.intent).toBe("UNSUPPORTED_AUDIO");
  });

  it("converts America/Sao_Paulo date+time consistently to UTC ms", () => {
    // 14:00 BRT = 17:00 UTC
    const ms = parseBrazilDateTimeToUtcMs("2026-12-25", "14:00");
    expect(new Date(ms).toISOString()).toBe("2026-12-25T17:00:00.000Z");
  });
});

describe("Bloco 1 — Fluxos da Máquina de Estados Determinística", () => {
  beforeEach(() => {
    resetInMemoryWhatsAppStore();
    vi.restoreAllMocks();
  });

  it("greets on first contact, answers FAQ, handles audio and activates persistent handoff", async () => {
    const first = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11988887777",
        remoteJid: "5511988887777@s.whatsapp.net",
        pushName: "Beatriz",
        messageType: "text",
        rawText: "Oi boa tarde",
      },
      { supabaseClient: null }
    );

    expect(first.stateAfter).toBe("MAIN_MENU");
    expect(first.reply).toContain("Beatriz");
    expect(first.reply).toContain("1️⃣");
    expect(first.reply).toContain("4️⃣");

    const audioRes = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11988887777",
        remoteJid: "5511988887777@s.whatsapp.net",
        messageType: "audio",
        rawText: "",
      },
      { supabaseClient: null }
    );
    expect(audioRes.reply).toContain("áudio");

    const faq = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11988887777",
        remoteJid: "5511988887777@s.whatsapp.net",
        messageType: "text",
        rawText: "Qual o endereço?",
      },
      { supabaseClient: null }
    );
    expect(faq.stateAfter).toBe("MORE_MENU");
    expect(faq.reply).toContain("Salto");

    const handoff = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11988887777",
        remoteJid: "5511988887777@s.whatsapp.net",
        messageType: "text",
        rawText: "quero falar com a gleicy",
      },
      { supabaseClient: null }
    );
    expect(handoff.stateAfter).toBe("HUMAN_HANDOFF");
    expect(handoff.notifyProfessionalText).toContain("Beatriz");

    // Próxima mensagem deve ficar em silêncio durante handoff
    const silent = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11988887777",
        remoteJid: "5511988887777@s.whatsapp.net",
        messageType: "text",
        rawText: "estou esperando",
      },
      { supabaseClient: null }
    );
    expect(silent.reply).toBeUndefined();
    expect(silent.stateAfter).toBe("HUMAN_HANDOFF");
  });

  it("handles reminder '1' confirmation without colliding with main menu", async () => {
    await WhatsAppSessionStore.setProactiveState(
      "11111111-1111-4111-8111-111111111111",
      "gleicy-salon",
      "11977776666",
      "AWAITING_REMINDER_CONFIRM",
      {
        pendingReminderAppointmentId: "apt-confirm-1",
        pendingReminderDispatchKey: "reminder_24h:apt-confirm-1:2026-12-23",
      },
      null
    );

    const res = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11977776666",
        remoteJid: "5511977776666@s.whatsapp.net",
        messageType: "text",
        rawText: "1",
      },
      { supabaseClient: null }
    );

    expect(res.matchedIntent).toBe("CONFIRM_YES");
    expect(res.reply).toContain("Presença confirmada");
    expect(res.stateAfter).toBe("IDLE");
  });

  it("captures post-care photo without menu error and guarantees idempotency", async () => {
    await WhatsAppSessionStore.setProactiveState(
      "11111111-1111-4111-8111-111111111111",
      "gleicy-salon",
      "11966665555",
      "POST_CARE_FEEDBACK",
      { postCareAppointmentId: "apt-post-1" },
      null
    );

    const photoRes = await DeterministicWhatsAppBotEngine.handleMessage(
      {
        instanceName: "gleicy-salon",
        contactPhone: "11966665555",
        remoteJid: "5511966665555@s.whatsapp.net",
        messageType: "image",
        rawText: "",
      },
      { supabaseClient: null }
    );
    expect(photoRes.reply).toContain("Amei receber seu retorno");
    expect(photoRes.notifyProfessionalText).toContain("Feedback Pós-Atendimento");

    const firstIdemp = await WhatsAppSessionStore.recordInboundIdempotent(
      {
        orgId: "11111111-1111-4111-8111-111111111111",
        instanceName: "gleicy-salon",
        externalMessageId: "MSG-ID-999",
        contactPhone: "11966665555",
        messageType: "text",
        contentText: "oi",
      },
      null
    );
    const secondIdemp = await WhatsAppSessionStore.recordInboundIdempotent(
      {
        orgId: "11111111-1111-4111-8111-111111111111",
        instanceName: "gleicy-salon",
        externalMessageId: "MSG-ID-999",
        contactPhone: "11966665555",
        messageType: "text",
        contentText: "oi",
      },
      null
    );
    expect(firstIdemp.isDuplicate).toBe(false);
    expect(secondIdemp.isDuplicate).toBe(true);
  });

  it("preserves @lid JIDs and rejects placeholder Brazilian phones in sanitizePhone", () => {
    expect(EvolutionWhatsAppService.sanitizePhone("1234567890@lid")).toBe("1234567890@lid");
    expect(EvolutionWhatsAppService.sanitizePhone("11111111111")).toBe("");
    expect(EvolutionWhatsAppService.sanitizePhone("00000000000")).toBe("");
    expect(EvolutionWhatsAppService.sanitizePhone("(11) 98765-4321")).toBe("5511987654321");
  });

  it("computes AI cost telemetry report with debounce grouping, audio minutes and hybrid vs full AI", () => {
    expect(estimatePortugueseTokens("Oi, quanto custa mechas?")).toBeGreaterThan(3);
    expect(wouldMessageTriggerHybridAi("audio", "UNSUPPORTED_AUDIO")).toBe(true);
    expect(wouldMessageTriggerHybridAi("text", "NUMERIC_OPTION")).toBe(false);
    expect(wouldMessageTriggerHybridAi("text", "UNKNOWN")).toBe(true);

    const baseTime = new Date("2026-12-01T14:00:00.000Z").getTime();
    const report = computeAiCostReport(
      [
        // 3 mensagens picadas em 5s -> devem agrupar em 1 único turno!
        {
          direction: "inbound",
          contact_phone: "11999990001",
          message_type: "text",
          content_text: "Oi",
          matched_intent: "GREETING",
          created_at: new Date(baseTime).toISOString(),
        },
        {
          direction: "inbound",
          contact_phone: "11999990001",
          message_type: "text",
          content_text: "boa tarde",
          matched_intent: "GREETING",
          created_at: new Date(baseTime + 2000).toISOString(),
        },
        {
          direction: "inbound",
          contact_phone: "11999990001",
          message_type: "text",
          content_text: "meu cabelo tem química estranha e caiu um pouco",
          matched_intent: "UNKNOWN",
          would_trigger_ai: true,
          created_at: new Date(baseTime + 5000).toISOString(),
        },
        // 1 áudio de 60s em outro dia
        {
          direction: "inbound",
          contact_phone: "11999990002",
          message_type: "audio",
          media_duration_seconds: 60,
          matched_intent: "UNSUPPORTED_AUDIO",
          would_trigger_ai: true,
          created_at: new Date(baseTime + 24 * 60 * 60 * 1000).toISOString(),
        },
        // 1 opção numérica simples em outro turno (não aciona IA híbrida)
        {
          direction: "inbound",
          contact_phone: "11999990002",
          message_type: "text",
          content_text: "1",
          matched_intent: "NUMERIC_OPTION",
          would_trigger_ai: false,
          created_at: new Date(baseTime + 25 * 60 * 60 * 1000).toISOString(),
        },
      ],
      { periodDays: 30, usdToBrl: 6.0 }
    );

    expect(report.metrics.totalInboundMessages).toBe(5);
    expect(report.metrics.debouncedInboundTurns).toBe(3); // 3 picadas viraram 1 + 1 áudio + 1 opção
    expect(report.metrics.debounceSavingsPercent).toBe(40);
    expect(report.metrics.totalAudioMessages).toBe(1);
    expect(report.metrics.totalAudioMinutes).toBe(1);
    expect(report.metrics.hybridTriggerCount).toBe(2);
    expect(report.models.length).toBeGreaterThanOrEqual(4);
    for (const model of report.models) {
      expect(model.fullAiTotalWithAudioBrl).toBeGreaterThanOrEqual(model.hybridTotalWithAudioBrl);
    }
  });
});
