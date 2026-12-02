/**
 * Utilitário central de normalização, validação, formatação e comparação segura
 * de telefones brasileiros.
 */

export function normalizeBrazilianPhone(phone?: string | null): string {
  if (!phone) return "";
  let digits = String(phone).replace(/\D/g, "");
  // Remove DDI 55 apenas quando houver mais de 11 dígitos (preserva DDD 55 válido de 10-11 dígitos)
  if (digits.startsWith("55") && digits.length > 11) {
    digits = digits.slice(2);
  }
  return digits;
}

export function isPlaceholderBrazilianPhone(phone?: string | null): boolean {
  const digits = normalizeBrazilianPhone(phone);
  if (!digits) return false;
  return /^(\d)\1+$/.test(digits) || digits.startsWith("00");
}

export function isValidBrazilianPhone(phone?: string | null): boolean {
  const digits = normalizeBrazilianPhone(phone);
  if (digits.length !== 10 && digits.length !== 11) {
    return false;
  }
  return !isPlaceholderBrazilianPhone(digits);
}

export function phonesMatch(phoneA?: string | null, phoneB?: string | null): boolean {
  const a = normalizeBrazilianPhone(phoneA);
  const b = normalizeBrazilianPhone(phoneB);

  // Nunca permite correspondência com entradas vazias, inválidas, placeholders ou com menos de 10 dígitos
  if (
    a.length < 10 ||
    b.length < 10 ||
    isPlaceholderBrazilianPhone(a) ||
    isPlaceholderBrazilianPhone(b)
  ) {
    return false;
  }

  if (a === b) {
    return true;
  }

  // Tolerância controlada apenas para o 9º dígito brasileiro no mesmo DDD (10 vs 11 dígitos)
  if ((a.length === 10 && b.length === 11) || (a.length === 11 && b.length === 10)) {
    const phone10 = a.length === 10 ? a : b;
    const phone11 = a.length === 11 ? a : b;

    const sameDdd = phone11.slice(0, 2) === phone10.slice(0, 2);
    const hasNinthDigit = phone11[2] === "9";
    const sameSubscriber = phone11.slice(3) === phone10.slice(2);

    return sameDdd && hasNinthDigit && sameSubscriber;
  }

  return false;
}

export function formatBrazilianPhoneInput(value: string): string {
  const digits = normalizeBrazilianPhone(value).slice(0, 11);
  if (!digits) return "";
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7, 11)}`;
}

export function validateOptionalBrazilianPhone(phone?: string | null): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = (phone || "").trim();
  if (!trimmed) {
    return { valid: true, normalized: "" };
  }
  const normalized = normalizeBrazilianPhone(trimmed);
  if (!isValidBrazilianPhone(trimmed)) {
    return {
      valid: false,
      normalized,
      error: "Informe um WhatsApp válido com DDD (10 ou 11 dígitos) ou deixe o campo vazio.",
    };
  }
  return { valid: true, normalized };
}
