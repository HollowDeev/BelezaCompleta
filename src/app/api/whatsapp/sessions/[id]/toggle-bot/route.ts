import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const action: "pause" | "resume" = body?.action === "pause" ? "pause" : "resume";
    const pauseMinutes =
      typeof body?.pauseMinutes === "number" && body.pauseMinutes >= 15
        ? body.pauseMinutes
        : 480;

    const serverClient = createServerSupabaseClient();
    if (!serverClient) {
      return NextResponse.json(
        { success: false, error: "Supabase server client não configurado." },
        { status: 503 }
      );
    }

    const { data: existing, error: findErr } = await serverClient
      .from("whatsapp_sessions")
      .select("id, org_id")
      .eq("id", id)
      .maybeSingle();

    if (findErr || !existing) {
      return NextResponse.json({ success: false, error: "Sessão não encontrada." }, { status: 404 });
    }

    if (auth.role !== "super_admin" && existing.org_id !== auth.orgId) {
      return NextResponse.json({ success: false, error: "Acesso negado." }, { status: 403 });
    }

    const now = new Date();
    const patch =
      action === "pause"
        ? {
            current_state: "HUMAN_HANDOFF",
            human_takeover_until: new Date(now.getTime() + pauseMinutes * 60 * 1000).toISOString(),
            human_takeover_reason: "dashboard_pause",
            updated_at: now.toISOString(),
          }
        : {
            current_state: "MAIN_MENU",
            human_takeover_until: null,
            human_takeover_reason: null,
            updated_at: now.toISOString(),
          };

    const { data: updated, error: updateErr } = await serverClient
      .from("whatsapp_sessions")
      .update(patch)
      .eq("id", id)
      .select("*")
      .single();

    if (updateErr) {
      return NextResponse.json({ success: false, error: updateErr.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      action,
      session: updated,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Erro ao alternar status do bot na conversa." },
      { status: 500 }
    );
  }
}
