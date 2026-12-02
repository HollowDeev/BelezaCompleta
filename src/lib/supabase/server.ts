import { createClient, SupabaseClient } from "@supabase/supabase-js";

export function isServerSupabaseConfigured(): boolean {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    "";

  return Boolean(
    supabaseUrl &&
      supabaseUrl.startsWith("http") &&
      key &&
      key.length > 20
  );
}

/**
 * Cria cliente Supabase exclusivamente para uso server-side (Route Handlers / Server Actions).
 * Prefere SUPABASE_SERVICE_ROLE_KEY para operar mesmo após endurecimento de RLS,
 * com fallback seguro para NEXT_PUBLIC_SUPABASE_ANON_KEY ou null se não configurado.
 */
export function createServerSupabaseClient(): SupabaseClient | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
  const key = serviceKey || anonKey;

  if (!supabaseUrl || !supabaseUrl.startsWith("http") || !key || key.length <= 20) {
    return null;
  }

  return createClient(supabaseUrl, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
