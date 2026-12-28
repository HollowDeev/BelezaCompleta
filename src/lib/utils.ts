import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { normalizeBrazilianPhone } from "@/lib/phone";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBRL(value: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(value);
}

export function formatTimeHHmm(minutesFromMidnight: number): string {
  const hours = Math.floor(minutesFromMidnight / 60);
  const mins = minutesFromMidnight % 60;
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

export function parseHHmmToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + (m || 0);
}

export function generateWhatsAppLink(phone: string, text: string): string {
  const cleaned = normalizeBrazilianPhone(phone);
  const encoded = encodeURIComponent(text);
  return `https://wa.me/55${cleaned}?text=${encoded}`;
}

export function toLocalDateIso(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDaysToIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(y, m - 1, d + deltaDays);
  return toLocalDateIso(dt);
}

export function isActiveAppointment(apt: {
  status?: string;
  isUncommittedQuote?: boolean;
}): boolean {
  return (
    apt.status !== "cancelled" &&
    apt.status !== "declined" &&
    apt.status !== "pending_proposal" &&
    apt.status !== "uncommitted_quote" &&
    !apt.isUncommittedQuote
  );
}
