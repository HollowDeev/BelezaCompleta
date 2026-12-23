import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient, isServerSupabaseConfigured } from "@/lib/supabase/server";

export type StaffRole = "super_admin" | "salon_owner" | "professional";

const ALLOWED_STAFF_ROLES: ReadonlySet<string> = new Set([
  "super_admin",
  "salon_owner",
  "professional",
]);

export interface StaffAuthSuccess {
  authorized: true;
  isLocalMode: boolean;
  userId?: string;
  email?: string;
  name?: string;
  role: StaffRole;
}

export interface StaffAuthFailure {
  authorized: false;
  status: 401 | 403 | 500;
  error: string;
}

export type StaffAuthResult = StaffAuthSuccess | StaffAuthFailure;

export interface StaffAuthDeps {
  supabaseClient?: SupabaseClient | null;
  isConfigured?: () => boolean;
}

type RequestLike = {
  headers: {
    get(name: string): string | null;
  };
};

async function findProfileByIdOrEmail(
  client: SupabaseClient,
  userId: string,
  email?: string
): Promise<{ id?: string; name?: string; email?: string; role?: string; is_active?: boolean } | null> {
  const byIdQuery = client
    .from("profiles")
    .select("id, name, email, role, is_active")
    .eq("id", userId);

  const byIdRes =
    typeof (byIdQuery as any).maybeSingle === "function"
      ? await (byIdQuery as any).maybeSingle()
      : await (byIdQuery as any).single();

  if (byIdRes?.data) {
    return byIdRes.data;
  }

  if (email) {
    const byEmailQuery = client
      .from("profiles")
      .select("id, name, email, role, is_active")
      .eq("email", email);

    const byEmailRes =
      typeof (byEmailQuery as any).maybeSingle === "function"
        ? await (byEmailQuery as any).maybeSingle()
        : await (byEmailQuery as any).single();

    if (byEmailRes?.data) {
      return byEmailRes.data;
    }
  }

  return null;
}

/**
 * Valida acesso de staff em rotas `/api/dashboard/*`.
 * - Quando Supabase não está configurado (modo local/offline ou testes sem env)
 *   e nenhum client override é injetado, autoriza como modo local (`salon_owner`).
 * - Quando Supabase está configurado ou `deps.supabaseClient` é fornecido,
 *   exige Bearer token válido via `auth.getUser(token)` e perfil ativo com role de staff.
 */
export async function requireStaffAuth(
  req: RequestLike,
  deps?: StaffAuthDeps
): Promise<StaffAuthResult> {
  const hasExplicitClient = Boolean(deps && "supabaseClient" in deps);

  let client: SupabaseClient | null = null;
  if (hasExplicitClient) {
    client = deps!.supabaseClient ?? null;
    if (!client) {
      return {
        authorized: true,
        isLocalMode: true,
        name: "Gleicy Ronha",
        role: "salon_owner",
      };
    }
  } else {
    const configured = deps?.isConfigured
      ? deps.isConfigured()
      : isServerSupabaseConfigured();

    if (!configured) {
      return {
        authorized: true,
        isLocalMode: true,
        name: "Gleicy Ronha",
        role: "salon_owner",
      };
    }

    client = createServerSupabaseClient();
    if (!client) {
      return {
        authorized: true,
        isLocalMode: true,
        name: "Gleicy Ronha",
        role: "salon_owner",
      };
    }
  }

  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim();

  if (!token) {
    return {
      authorized: false,
      status: 401,
      error: "Autenticação necessária.",
    };
  }

  try {
    const { data: userData, error: userErr } = await client.auth.getUser(token);
    if (userErr || !userData?.user) {
      return {
        authorized: false,
        status: 401,
        error: "Sessão inválida ou expirada.",
      };
    }

    const user = userData.user;
    const profile = await findProfileByIdOrEmail(client, user.id, user.email);

    if (!profile || profile.is_active === false) {
      return {
        authorized: false,
        status: 403,
        error: "Acesso restrito à equipe do salão.",
      };
    }

    const role = String(profile.role || "");
    if (!ALLOWED_STAFF_ROLES.has(role)) {
      return {
        authorized: false,
        status: 403,
        error: "Permissão insuficiente para acessar o painel administrativo.",
      };
    }

    return {
      authorized: true,
      isLocalMode: false,
      userId: user.id,
      email: profile.email || user.email,
      name: profile.name || "Gleicy Ronha",
      role: role as StaffRole,
    };
  } catch (err) {
    console.error("Erro inesperado em requireStaffAuth:", err);
    return {
      authorized: false,
      status: 500,
      error: "Erro ao validar autenticação da equipe.",
    };
  }
}
