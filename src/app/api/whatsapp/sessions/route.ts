import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const serverClient = createServerSupabaseClient();
    if (!serverClient) {
      return NextResponse.json({
        success: true,
        sessions: [],
        dispatches: [],
        logs: [],
      });
    }

    const [sessionsRes, dispatchesRes, logsRes] = await Promise.all([
      serverClient
        .from("whatsapp_sessions")
        .select("*")
        .eq("org_id", auth.orgId)
        .order("updated_at", { ascending: false })
        .limit(40),
      serverClient
        .from("whatsapp_notification_dispatches")
        .select("*")
        .eq("org_id", auth.orgId)
        .order("created_at", { ascending: false })
        .limit(30),
      serverClient
        .from("whatsapp_message_logs")
        .select("*")
        .eq("org_id", auth.orgId)
        .order("created_at", { ascending: false })
        .limit(30),
    ]);

    return NextResponse.json({
      success: true,
      sessions: sessionsRes.data || [],
      dispatches: dispatchesRes.data || [],
      logs: logsRes.data || [],
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Erro ao listar sessões WhatsApp." },
      { status: 500 }
    );
  }
}
