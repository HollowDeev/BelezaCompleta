/**
 * Motor Determinístico de Resolução de Intenções (100% sem IA nesta fase).
 * Implementa a interface desacoplada IntentResolver para permitir um futuro AiIntentAdapter
 * apenas como fallback opcional quando botConfig.aiEnabled === true.
 */

import type {
  IntentResolutionInput,
  IntentResolutionResult,
  IntentResolver,
} from "@/types/whatsapp";
import {
  extractMultipleNumbers,
  extractNumericChoice,
  normalizeBotText,
} from "./textNormalization";

const MENU_COMMANDS = new Set([
  "menu",
  "inicio",
  "comecar",
  "opcoes",
  "menu principal",
  "#bot",
  "reiniciar",
]);

const BACK_COMMANDS = new Set(["voltar", "anterior", "retornar"]);

const CANCEL_FLOW_COMMANDS = new Set(["sair", "cancelar fluxo", "encerrar", "parar"]);

const SKIP_COMMANDS = new Set(["pular", "nao tenho", "sem foto", "depois"]);

const GREETING_WORDS = new Set([
  "oi",
  "ola",
  "bom dia",
  "boa tarde",
  "boa noite",
  "oii",
  "oiii",
  "e ai",
  "tudo bem",
  "hello",
  "hi",
]);

const HANDOFF_KEYWORDS = [
  "atendente",
  "humano",
  "humana",
  "pessoa",
  "falar com a gleicy",
  "falar com gleicy",
  "chamar gleicy",
  "especialista",
  "ajuda humana",
  "falar com alguem",
];

const CONFIRM_YES_PATTERNS = [
  "sim",
  "confirmo",
  "confirmar",
  "confirmado",
  "vou sim",
  "estarei la",
  "pode confirmar",
  "ok",
  "beleza",
  "combinado",
  "certo",
];

const CONFIRM_NO_PATTERNS = ["nao", "nao vou", "nao posso", "recusar"];

function includesAnyPhrase(normalized: string, phrases: string[]): boolean {
  return phrases.some((phrase) => {
    if (phrase.includes(" ")) {
      return normalized.includes(phrase);
    }
    const regex = new RegExp(`(?:^|\\s)${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|\\s|[?!.,])`);
    return regex.test(normalized);
  });
}

export class DeterministicIntentResolver implements IntentResolver {
  public async resolve(input: IntentResolutionInput): Promise<IntentResolutionResult> {
    const normalized = input.normalizedText || normalizeBotText(input.rawText);

    // 1. Mensagens não-textuais sem legenda (áudio, foto, vídeo, documento)
    if (input.messageType === "audio" && !normalized) {
      return {
        intent: "UNSUPPORTED_AUDIO",
        confidence: 1,
        resolverSource: "deterministic_fsm",
      };
    }

    if (
      (input.messageType === "image" ||
        input.messageType === "video" ||
        input.messageType === "document") &&
      !normalized
    ) {
      return {
        intent: "MEDIA_ATTACHMENT",
        confidence: 1,
        resolverSource: "deterministic_fsm",
      };
    }

    // 2. Comandos globais de saída/menu/atendente (funcionam até em passos de texto livre)
    if (MENU_COMMANDS.has(normalized) || CANCEL_FLOW_COMMANDS.has(normalized)) {
      return {
        intent: "MENU",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, HANDOFF_KEYWORDS) || normalized === "gleicy") {
      return {
        intent: "HANDOFF",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    // 3. Se estamos coletando texto livre (nome ou pergunta aberta da triagem), não roubar palavras comuns
    if (input.expectingFreeText) {
      if (BACK_COMMANDS.has(normalized)) {
        return { intent: "BACK", confidence: 1, resolverSource: "deterministic_fsm" };
      }
      if (SKIP_COMMANDS.has(normalized)) {
        return { intent: "SKIP", confidence: 1, resolverSource: "deterministic_fsm" };
      }
      return {
        intent: "FREE_TEXT_STEP",
        confidence: 1,
        resolverSource: "deterministic_fsm",
      };
    }

    // 4. Navegação secundária
    if (BACK_COMMANDS.has(normalized)) {
      return { intent: "BACK", confidence: 1, resolverSource: "deterministic_keyword" };
    }

    if (SKIP_COMMANDS.has(normalized)) {
      return { intent: "SKIP", confidence: 1, resolverSource: "deterministic_keyword" };
    }

    // 5. Estado especial de confirmação de lembrete 24h ou confirmação de agendamento/cancelamento
    if (
      input.sessionState === "AWAITING_REMINDER_CONFIRM" ||
      input.sessionState === "BOOKING_CONFIRM" ||
      input.sessionState === "TRIAGE_INTRO" ||
      input.sessionState === "TRIAGE_CONFIRM" ||
      input.sessionState === "CANCEL_CONFIRM_24H"
    ) {
      const num = extractNumericChoice(normalized);
      if (num === 1 || includesAnyPhrase(normalized, CONFIRM_YES_PATTERNS)) {
        return {
          intent: "CONFIRM_YES",
          confidence: 1,
          extractedNumber: 1,
          resolverSource: "deterministic_fsm",
        };
      }
      if (
        num === 2 ||
        includesAnyPhrase(normalized, ["remarcar", "reagendar", "desmarcar", "cancelar", "refazer"]) ||
        includesAnyPhrase(normalized, CONFIRM_NO_PATTERNS)
      ) {
        return {
          intent:
            input.sessionState === "AWAITING_REMINDER_CONFIRM"
              ? "RESCHEDULE_OR_CANCEL"
              : "CONFIRM_NO",
          confidence: 1,
          extractedNumber: 2,
          resolverSource: "deterministic_fsm",
        };
      }
    }

    // 6. Opção numérica única ou múltipla (ex: "1", "1.", "opção 2", "1, 3")
    const singleNum = extractNumericChoice(normalized);
    if (singleNum !== null) {
      return {
        intent: "NUMERIC_OPTION",
        confidence: 1,
        extractedNumber: singleNum,
        extractedNumbers: [singleNum],
        resolverSource: "deterministic_fsm",
      };
    }

    const multiNums = extractMultipleNumbers(normalized);
    if (multiNums.length > 1 && input.sessionState === "TRIAGE_STEP") {
      return {
        intent: "NUMERIC_OPTION",
        confidence: 1,
        extractedNumber: multiNums[0],
        extractedNumbers: multiNums,
        resolverSource: "deterministic_fsm",
      };
    }

    // 7. Atalhos diretos por palavras-chave (funcionam em IDLE, MAIN_MENU, FAQ_MENU, etc.)
    if (
      includesAnyPhrase(normalized, [
        "meus agendamentos",
        "meu agendamento",
        "meu horario",
        "proposta",
        "orcamento",
        "reagendar",
        "remarcar",
        "desmarcar",
        "cancelar",
      ])
    ) {
      return {
        intent: "MY_APPOINTMENTS",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (
      includesAnyPhrase(normalized, [
        "triagem",
        "avaliacao",
        "diagnostico",
        "teste de mecha",
      ])
    ) {
      return {
        intent: "TRIAGE",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (
      includesAnyPhrase(normalized, [
        "agendar",
        "agendamento",
        "marcar",
        "horario",
        "horarios",
        "vaga",
        "vagas",
        "disponibilidade",
        "encaixe",
      ])
    ) {
      return {
        intent: "BOOKING",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (
      includesAnyPhrase(normalized, [
        "servicos",
        "servico",
        "catalogo",
        "preco",
        "precos",
        "valor",
        "valores",
        "quanto custa",
        "mechas",
        "cachos",
        "corte",
        "tratamento",
        "black friday",
        "promocao",
        "promocoes",
      ])
    ) {
      return {
        intent: "SHOW_SERVICES",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, ["endereco", "localizacao", "onde fica", "mapa", "como chegar"])) {
      return {
        intent: "FAQ_LOCATION",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, ["funcionamento", "que horas abre", "que horas fecha", "dias de atendimento"])) {
      return {
        intent: "FAQ_HOURS",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, ["pix", "cartao", "parcelamento", "pagamento", "formas de pagamento", "desconto"])) {
      return {
        intent: "FAQ_PAYMENT",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, ["politica", "regra", "regras", "taxa", "multa"])) {
      return {
        intent: "FAQ_POLICY",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (includesAnyPhrase(normalized, ["duvida", "duvidas", "faq", "informacoes", "informacao"])) {
      return {
        intent: "FAQ",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    if (
      GREETING_WORDS.has(normalized) ||
      /^(oi|ola|bom dia|boa tarde|boa noite)\b/.test(normalized)
    ) {
      return {
        intent: "GREETING",
        confidence: 1,
        resolverSource: "deterministic_keyword",
      };
    }

    return {
      intent: "UNKNOWN",
      confidence: 0,
      resolverSource: "deterministic_keyword",
    };
  }
}

export const defaultIntentResolver = new DeterministicIntentResolver();
