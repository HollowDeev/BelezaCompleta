/**
 * Motor de Telemetria e Estimativa de Custo de IA para WhatsApp (FinOps).
 * Analisa logs reais de whatsapp_message_logs e projeta o custo mensal em US$ e R$
 * para Modo Híbrido (IA apenas em fallback/áudio) vs Modo 100% IA (todas as conversas).
 */

import type { InboundMessageType } from "@/types/whatsapp";

export interface TelemetryLogInput {
  direction: "inbound" | "outbound";
  contact_phone: string;
  message_type: string;
  content_text?: string | null;
  matched_intent?: string | null;
  char_count?: number | null;
  estimated_tokens?: number | null;
  media_duration_seconds?: number | null;
  would_trigger_ai?: boolean | null;
  created_at: string;
}

export interface AiModelPricing {
  id: string;
  name: string;
  provider: string;
  inputPer1MUsd: number;
  outputPer1MUsd: number;
  note: string;
}

export interface ModelCostEstimate {
  modelId: string;
  modelName: string;
  provider: string;
  note: string;
  hybridMonthlyUsd: number;
  hybridMonthlyBrl: number;
  fullAiMonthlyUsd: number;
  fullAiMonthlyBrl: number;
  whisperMonthlyUsd: number;
  whisperMonthlyBrl: number;
  hybridTotalWithAudioBrl: number;
  fullAiTotalWithAudioBrl: number;
}

export interface AiCostTelemetryReport {
  periodDays: number;
  observedDays: number;
  usdToBrl: number;
  metrics: {
    uniqueContacts: number;
    totalInboundMessages: number;
    debouncedInboundTurns: number;
    debounceSavingsPercent: number;
    totalAudioMessages: number;
    totalAudioMinutes: number;
    hybridTriggerCount: number;
    hybridTriggerPercent: number;
    unknownIntentCount: number;
    projectedMonthlyTurns: number;
    projectedMonthlyHybridTurns: number;
    projectedMonthlyAudioMinutes: number;
  };
  models: ModelCostEstimate[];
}

// Preços de referência por 1M de tokens (Pay-as-you-go)
export const REFERENCE_AI_MODELS: AiModelPricing[] = [
  {
    id: "gpt-4.1-nano",
    name: "GPT-4.1-nano",
    provider: "OpenAI",
    inputPer1MUsd: 0.1,
    outputPer1MUsd: 0.4,
    note: "Ultra-econômico para FAQ, triagem e redirecionamento",
  },
  {
    id: "gpt-4o-mini",
    name: "GPT-4o-mini",
    provider: "OpenAI",
    inputPer1MUsd: 0.15,
    outputPer1MUsd: 0.6,
    note: "Excelente custo-benefício e português super natural",
  },
  {
    id: "gpt-4.1-mini",
    name: "GPT-4.1-mini",
    provider: "OpenAI",
    inputPer1MUsd: 0.4,
    outputPer1MUsd: 1.6,
    note: "Alta precisão para regras complexas de agenda e química",
  },
  {
    id: "gemini-flash",
    name: "Gemini Flash",
    provider: "Google",
    inputPer1MUsd: 0.75,
    outputPer1MUsd: 3.75,
    note: "Multimodal nativo (texto + áudio + foto de cabelo)",
  },
];

// Whisper via Groq (~US$ 0.04/h) vs OpenAI (~US$ 0.36/h). Usamos taxa conservadora intermediária de US$ 0.003/min (~US$ 0.18/h)
const WHISPER_USD_PER_MINUTE = 0.003;
const SYSTEM_PROMPT_AND_HISTORY_INPUT_TOKENS = 950;
const AVG_AI_OUTPUT_TOKENS = 160;
const DEBOUNCE_WINDOW_MS = 10_000;

/**
 * Estima tokens em português (~3.8 caracteres por token).
 */
export function estimatePortugueseTokens(text?: string | null): number {
  const clean = (text || "").trim();
  if (!clean) return 0;
  return Math.max(1, Math.ceil(clean.length / 3.8));
}

/**
 * Determina se uma mensagem recebida teria acionado a camada de IA no Modo Híbrido
 * (quando o bot determinístico não entende, recebe áudio ou texto livre fora de opção).
 */
export function wouldMessageTriggerHybridAi(
  messageType: InboundMessageType | string,
  matchedIntent?: string | null
): boolean {
  if (messageType === "audio") return true;
  if (!matchedIntent) return false;
  return (
    matchedIntent === "UNKNOWN" ||
    matchedIntent === "UNSUPPORTED_AUDIO" ||
    matchedIntent === "FREE_TEXT_STEP"
  );
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Processa os logs reais do período e projeta o custo mensal em US$ e R$.
 */
export function computeAiCostReport(
  logs: TelemetryLogInput[],
  options?: { periodDays?: number; usdToBrl?: number }
): AiCostTelemetryReport {
  const periodDays = Math.max(1, options?.periodDays || 30);
  const usdToBrl = options?.usdToBrl || 6.0;

  const inboundLogs = logs
    .filter((l) => l.direction === "inbound")
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  const uniqueContactsSet = new Set<string>();
  let totalAudioMessages = 0;
  let totalAudioSeconds = 0;
  let unknownIntentCount = 0;

  // Simula agrupamento (debounce de 10s por contato) para medir turnos reais de IA
  const lastTurnByPhone = new Map<string, { ts: number; triggeredHybrid: boolean }>();
  let debouncedInboundTurns = 0;
  let hybridTriggerCount = 0;
  let totalInboundUserTokens = 0;

  for (const log of inboundLogs) {
    uniqueContactsSet.add(log.contact_phone);

    const ts = new Date(log.created_at).getTime();
    const isAudio = log.message_type === "audio";
    if (isAudio) {
      totalAudioMessages += 1;
      // Se Evolution não enviou duration, assume média conservadora de 25s por áudio
      const secs = Number(log.media_duration_seconds || 0) > 0 ? Number(log.media_duration_seconds) : 25;
      totalAudioSeconds += secs;
    }

    if (log.matched_intent === "UNKNOWN") {
      unknownIntentCount += 1;
    }

    const msgTokens =
      Number(log.estimated_tokens || 0) > 0
        ? Number(log.estimated_tokens)
        : estimatePortugueseTokens(log.content_text);
    totalInboundUserTokens += msgTokens;

    const triggersHybrid =
      Boolean(log.would_trigger_ai) ||
      wouldMessageTriggerHybridAi(log.message_type, log.matched_intent);

    const prev = lastTurnByPhone.get(log.contact_phone);
    if (!prev || ts - prev.ts > DEBOUNCE_WINDOW_MS) {
      debouncedInboundTurns += 1;
      if (triggersHybrid) hybridTriggerCount += 1;
      lastTurnByPhone.set(log.contact_phone, { ts, triggeredHybrid: triggersHybrid });
    } else {
      // Mesmo turno agrupado: se qualquer mensagem do bloco precisaria de IA, conta 1 vez só
      if (triggersHybrid && !prev.triggeredHybrid) {
        hybridTriggerCount += 1;
        prev.triggeredHybrid = true;
      }
      prev.ts = ts;
    }
  }

  // Calcula quantos dias reais de dados existem para projetar corretamente para 30 dias
  let observedDays = periodDays;
  if (inboundLogs.length >= 2) {
    const firstMs = new Date(inboundLogs[0].created_at).getTime();
    const lastMs = new Date(inboundLogs[inboundLogs.length - 1].created_at).getTime();
    const spanDays = (lastMs - firstMs) / (1000 * 60 * 60 * 24);
    observedDays = Math.min(periodDays, Math.max(1, Math.ceil(spanDays)));
  } else if (inboundLogs.length === 1) {
    observedDays = 1;
  }

  const monthlyFactor = 30 / observedDays;
  const totalInboundMessages = inboundLogs.length;
  const totalAudioMinutes = round2(totalAudioSeconds / 60);

  const projectedMonthlyTurns = Math.round(debouncedInboundTurns * monthlyFactor);
  const projectedMonthlyHybridTurns = Math.round(hybridTriggerCount * monthlyFactor);
  const projectedMonthlyAudioMinutes = round2(totalAudioMinutes * monthlyFactor);

  const avgUserTokensPerTurn =
    debouncedInboundTurns > 0 ? Math.ceil(totalInboundUserTokens / debouncedInboundTurns) : 40;
  const avgInputTokensPerTurn = SYSTEM_PROMPT_AND_HISTORY_INPUT_TOKENS + avgUserTokensPerTurn;

  const whisperMonthlyUsd = round4(projectedMonthlyAudioMinutes * WHISPER_USD_PER_MINUTE);
  const whisperMonthlyBrl = round2(whisperMonthlyUsd * usdToBrl);

  const models: ModelCostEstimate[] = REFERENCE_AI_MODELS.map((m) => {
    const calcUsd = (turns: number) => {
      const inCost = ((turns * avgInputTokensPerTurn) / 1_000_000) * m.inputPer1MUsd;
      const outCost = ((turns * AVG_AI_OUTPUT_TOKENS) / 1_000_000) * m.outputPer1MUsd;
      return round4(inCost + outCost);
    };

    const hybridMonthlyUsd = calcUsd(projectedMonthlyHybridTurns);
    const fullAiMonthlyUsd = calcUsd(projectedMonthlyTurns);
    const hybridMonthlyBrl = round2(hybridMonthlyUsd * usdToBrl);
    const fullAiMonthlyBrl = round2(fullAiMonthlyUsd * usdToBrl);

    return {
      modelId: m.id,
      modelName: m.name,
      provider: m.provider,
      note: m.note,
      hybridMonthlyUsd,
      hybridMonthlyBrl,
      fullAiMonthlyUsd,
      fullAiMonthlyBrl,
      whisperMonthlyUsd,
      whisperMonthlyBrl,
      hybridTotalWithAudioBrl: round2(hybridMonthlyBrl + whisperMonthlyBrl),
      fullAiTotalWithAudioBrl: round2(fullAiMonthlyBrl + whisperMonthlyBrl),
    };
  });

  const debounceSavingsPercent =
    totalInboundMessages > 0
      ? round2(((totalInboundMessages - debouncedInboundTurns) / totalInboundMessages) * 100)
      : 0;

  const hybridTriggerPercent =
    debouncedInboundTurns > 0
      ? round2((hybridTriggerCount / debouncedInboundTurns) * 100)
      : 0;

  return {
    periodDays,
    observedDays,
    usdToBrl,
    metrics: {
      uniqueContacts: uniqueContactsSet.size,
      totalInboundMessages,
      debouncedInboundTurns,
      debounceSavingsPercent,
      totalAudioMessages,
      totalAudioMinutes,
      hybridTriggerCount,
      hybridTriggerPercent,
      unknownIntentCount,
      projectedMonthlyTurns,
      projectedMonthlyHybridTurns,
      projectedMonthlyAudioMinutes,
    },
    models,
  };
}
