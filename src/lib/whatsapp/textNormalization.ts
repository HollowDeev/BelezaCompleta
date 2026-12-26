/**
 * Utilitários determinísticos de normalização de texto, extração de opções numéricas
 * e manipulação segura de datas/horários no fuso America/Sao_Paulo (BRT).
 */

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  um: 1,
  uma: 1,
  dois: 2,
  duas: 2,
  tres: 3,
  quatro: 4,
  cinco: 5,
  seis: 6,
  sete: 7,
  oito: 8,
  nove: 9,
  dez: 10,
};

/**
 * Normaliza texto de entrada do WhatsApp para matching determinístico:
 * - converte emojis numéricos (1️⃣ -> 1)
 * - remove acentos (NFD)
 * - converte para minúsculas e colapsa espaços
 */
export function normalizeBotText(input: string): string {
  if (!input) return "";
  return input
    .replace(/([0-9])\uFE0F?\u20E3/g, "$1")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.,:/?-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extrai escolha numérica única de entradas como:
 * "1", "01", "1.", "1)", "1️⃣", "opcao 1", "numero 2", "um", "dois"
 */
export function extractNumericChoice(normalized: string): number | null {
  if (!normalized) return null;
  const cleaned = normalized.replace(/^[#*]+/, "").trim();

  // Número puro ou com pontuação simples (ex: "1", "01", "1.", "1)", "1 -")
  const directMatch = cleaned.match(/^(\d{1,2})\s*[.)\-:]?$/);
  if (directMatch) {
    return Number(directMatch[1]);
  }

  // Prefixos comuns: "opcao 1", "op 2", "numero 3", "item 4", "escolho 1"
  const prefixMatch = cleaned.match(
    /^(?:opcao|op|numero|num|n|item|escolho|quero a|quero o|quero)\s*(?:numero\s*|n\s*)?(\d{1,2})\s*[.)\-]?$/
  );
  if (prefixMatch) {
    return Number(prefixMatch[1]);
  }

  // Número por extenso
  if (cleaned in NUMBER_WORDS) {
    return NUMBER_WORDS[cleaned];
  }

  const wordPrefix = cleaned.match(/^(?:opcao|numero)\s+(\w+)$/);
  if (wordPrefix && wordPrefix[1] in NUMBER_WORDS) {
    return NUMBER_WORDS[wordPrefix[1]];
  }

  return null;
}

/**
 * Extrai múltiplos números de entradas como "1, 3", "1 e 2", "1 2 4".
 */
export function extractMultipleNumbers(normalized: string): number[] {
  if (!normalized) return [];
  const matches = normalized.match(/\b\d{1,2}\b/g);
  if (!matches) return [];
  const unique = new Set<number>();
  for (const m of matches) {
    unique.add(Number(m));
  }
  return Array.from(unique);
}

/**
 * Retorna data/hora atual no fuso America/Sao_Paulo independente do timezone do servidor (UTC na Vercel/Docker).
 */
export function getBrazilDateParts(referenceDate: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  isoDate: string;
  minutesSinceMidnight: number;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = formatter.formatToParts(referenceDate);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);

  const year = get("year");
  const month = get("month");
  const day = get("day");
  const hour = get("hour") === 24 ? 0 : get("hour");
  const minute = get("minute");

  const isoDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    isoDate,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

/**
 * Converte data YYYY-MM-DD + hora HH:mm no horário de Brasília (-03:00) para timestamp UTC (ms).
 */
export function parseBrazilDateTimeToUtcMs(dateISO: string, timeHHmm: string = "09:00"): number {
  const cleanDate = (dateISO || "").trim().slice(0, 10);
  const cleanTime = (timeHHmm || "09:00").trim().slice(0, 5);
  // Brasil aboliu horário de verão desde 2019 => America/Sao_Paulo é UTC-03:00 fixo
  return new Date(`${cleanDate}T${cleanTime}:00-03:00`).getTime();
}

export function formatIsoDateBR(dateISO: string): string {
  if (!dateISO || !dateISO.includes("-")) return dateISO || "";
  const parts = dateISO.slice(0, 10).split("-");
  if (parts.length !== 3) return dateISO;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function getWeekdayNameBR(dateISO: string): string {
  const ms = parseBrazilDateTimeToUtcMs(dateISO, "12:00");
  if (isNaN(ms)) return "";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
  })
    .format(new Date(ms))
    .replace(/\.$/, "");
}

/**
 * Tenta casar uma data digitada livremente (ex: "quais horarios tem no dia 4 (30/12)",
 * "30/12", "dia 30", "quarta", "amanha", "hoje", "opcao 4") com uma lista de datas ISO (YYYY-MM-DD).
 */
export function matchDateFromText(
  rawText: string,
  availableDates: string[]
): string | null {
  if (!rawText || availableDates.length === 0) return null;
  const normalized = normalizeBotText(rawText);

  // 1. Data explícita DD/MM (ex: "30/12" ou "09/01")
  const ddMmMatch = normalized.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (ddMmMatch) {
    const dd = String(Number(ddMmMatch[1])).padStart(2, "0");
    const mm = String(Number(ddMmMatch[2])).padStart(2, "0");
    const target = availableDates.find((iso) => iso.endsWith(`-${mm}-${dd}`));
    if (target) return target;
  }

  // 2. "hoje" ou "amanha"
  const todayIso = getBrazilDateParts().isoDate;
  if (/\bhoje\b/.test(normalized)) {
    const hit = availableDates.find((iso) => iso === todayIso);
    if (hit) return hit;
  }
  if (/\bamanha\b/.test(normalized)) {
    const tomorrowMs = parseBrazilDateTimeToUtcMs(todayIso, "12:00") + 24 * 60 * 60 * 1000;
    const tomorrowIso = getBrazilDateParts(new Date(tomorrowMs)).isoDate;
    const hit = availableDates.find((iso) => iso === tomorrowIso);
    if (hit) return hit;
  }

  // 3. Dia da semana (ex: "segunda", "terca", "quarta", "sabado")
  const weekdayMap: Array<{ pattern: RegExp; key: string }> = [
    { pattern: /\bseg(?:unda)?\b/, key: "seg" },
    { pattern: /\bter(?:ca)?\b/, key: "ter" },
    { pattern: /\bqua(?:rta)?\b/, key: "qua" },
    { pattern: /\bqui(?:nta)?\b/, key: "qui" },
    { pattern: /\bsex(?:ta)?\b/, key: "sex" },
    { pattern: /\bsab(?:ado)?\b/, key: "sab" },
    { pattern: /\bdom(?:ingo)?\b/, key: "dom" },
  ];
  for (const w of weekdayMap) {
    if (w.pattern.test(normalized)) {
      const hit = availableDates.find((iso) => normalizeBotText(getWeekdayNameBR(iso)).startsWith(w.key));
      if (hit) return hit;
    }
  }

  // 4. "dia 4" / "opcao 4" / "numero 4" dentro do texto
  const optionInText = normalized.match(/\b(?:dia|opcao|op|numero|num)\s*(\d{1,2})\b/);
  if (optionInText) {
    const n = Number(optionInText[1]);
    if (n >= 1 && n <= availableDates.length) {
      return availableDates[n - 1];
    }
    // Ou "dia 30" (número do dia do mês)
    const dd = String(n).padStart(2, "0");
    const byDay = availableDates.find((iso) => iso.endsWith(`-${dd}`));
    if (byDay) return byDay;
  }

  return null;
}

/**
 * Tenta casar um horário digitado livremente (ex: "14:00", "14h", "as 9h30", "9:30")
 * com uma lista de slots HH:mm.
 */
export function matchSlotFromText(
  rawText: string,
  availableSlots: string[]
): string | null {
  if (!rawText || availableSlots.length === 0) return null;
  const normalized = normalizeBotText(rawText);

  const hmMatch = normalized.match(/\b(\d{1,2})\s*[:h]\s*(\d{2})?\b/);
  if (!hmMatch) return null;

  const hh = String(Number(hmMatch[1])).padStart(2, "0");
  const mm = hmMatch[2] ? hmMatch[2] : "00";
  const candidate = `${hh}:${mm}`;
  return availableSlots.find((s) => s === candidate) || null;
}
