import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { UserRole } from "@/types/salon";

const STAFF_ROLES: UserRole[] = ["super_admin", "salon_owner", "professional"];
const DEFAULT_GLEICY_ORG_ID = "11111111-1111-4111-8111-111111111111";

export interface AuthenticatedStaffContext {
  ok: true;
  userId: string;
  email: string;
  role: UserRole;
  orgId: string;
  profileName: string;
}

export interface AuthFailure {
  ok: false;
  status: 401 | 403 | 503;
  error: string;
}

export type StaffAuthResult = AuthenticatedStaffContext | AuthFailure;

export function safeSecretEquals(provided: string | null | undefined, expected: string | null | undefined): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function extractBearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

/**
 * Valida JWT Bearer do Supabase e verifica papel staff (super_admin, salon_owner, professional).
 */
export async function requireStaffAuth(req: NextRequest): Promise<StaffAuthResult> {
  const token = extractBearerToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      error: "Autenticação obrigatória. Envie o header Authorization: Bearer <token>.",
    };
  }

  const supabase = createServerSupabaseClient();
  if (!supabase) {
    return {
      ok: false,
      status: 503,
      error: "Supabase server client não configurado.",
    };
  }

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData?.user) {
    return {
      ok: false,
      status: 401,
      error: "Sessão inválida ou expirada.",
    };
  }

  const user = userData.user;

  const { data: profileRow } = await supabase
    .from("profiles")
    .select("id, org_id, name, email, role, is_active")
    .or(`id.eq.${user.id},email.eq.${user.email || ""}`)
    .limit(1)
    .maybeSingle();

  const role = (profileRow?.role || user.user_metadata?.role || "client") as UserRole;
  const isActive = profileRow ? profileRow.is_active !== false : true;

  if (!isActive || !STAFF_ROLES.includes(role)) {
    return {
      ok: false,
      status: 403,
      error: "Acesso negado. Apenas membros da equipe autorizados podem executar esta ação.",
    };
  }

  return {
    ok: true,
    userId: user.id,
    email: user.email || profileRow?.email || "",
    role,
    orgId: profileRow?.org_id || DEFAULT_GLEICY_ORG_ID,
    profileName: profileRow?.name || user.user_metadata?.name || user.email || "Especialista",
  };
}

/**
 * Valida o segredo compartilhado do webhook da Evolution API.
 * Aceita header `x-webhook-secret`, `apikey` ou query param `?secret=`.
 */
export function verifyWebhookSecret(req: NextRequest): { ok: boolean; error?: string } {
  const expectedSecrets = [
    process.env.EVOLUTION_WEBHOOK_SECRET,
    process.env.WHATSAPP_WEBHOOK_SECRET,
    process.env.EVOLUTION_API_KEY,
  ].filter((v): v is string => Boolean(v && v.trim().length > 0));

  if (expectedSecrets.length === 0) {
    if (process.env.NODE_ENV === "production") {
      return { ok: false, error: "EVOLUTION_WEBHOOK_SECRET não configurado em produção." };
    }
    return { ok: true };
  }

  const providedCandidates = [
    req.headers.get("x-webhook-secret"),
    req.headers.get("apikey"),
    req.nextUrl.searchParams.get("secret"),
  ].filter((v): v is string => Boolean(v && v.trim().length > 0));

  for (const provided of providedCandidates) {
    for (const expected of expectedSecrets) {
      if (safeSecretEquals(provided.trim(), expected.trim())) {
        return { ok: true };
      }
    }
  }

  return { ok: false, error: "Segredo do webhook ausente ou inválido." };
}

/**
 * Valida acesso ao Cron de notificações:
 * aceita `Authorization: Bearer <CRON_SECRET>` ou sessão staff autenticada (botão manual do painel).
 */
export async function verifyCronOrStaffAuth(
  req: NextRequest
): Promise<{ ok: true; source: "cron" | "staff"; orgId?: string } | AuthFailure> {
  const token = extractBearerToken(req);
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (cronSecret && token && safeSecretEquals(token, cronSecret)) {
    return { ok: true, source: "cron" };
  }

  const staffAuth = await requireStaffAuth(req);
  if (staffAuth.ok) {
    return { ok: true, source: "staff", orgId: staffAuth.orgId };
  }

  return staffAuth;
}
