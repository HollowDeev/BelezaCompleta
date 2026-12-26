import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { computeAiCostReport } from "@/lib/whatsapp/aiCostEstimator";

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  // Telemetria financeira de custo de IA é exclusiva do Super Admin do SaaS
  if (auth.role !== "super_admin") {
    return NextResponse.json(
      { error: "Acesso restrito ao Super Admin do SaaS." },
      { status: 403 }
    );
  }

  try {
    const daysParam = Number(req.nextUrl.searchParams.get("days") || 30);
    const periodDays = Number.isFinite(daysParam)
      ? Math.min(180, Math.max(1, Math.round(daysParam)))
      : 30;
    const usdParam = Number(req.nextUrl.searchParams.get("usdToBrl") || 6.0);
    const usdToBrl = Number.isFinite(usdParam) && usdParam > 0 ? usdParam : 6.0;
    const orgIdParam = (req.nextUrl.searchParams.get("orgId") || "all").trim();

    const serverClient = createServerSupabaseClient();
    if (!serverClient) {
      return NextResponse.json({
        success: true,
        organizations: [],
        selectedOrgId: orgIdParam,
        report: computeAiCostReport([], { periodDays, usdToBrl }),
      });
    }

    const sinceIso = new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000).toISOString();

    let logsQuery = serverClient
      .from("whatsapp_message_logs")
      .select(
        "direction, contact_phone, message_type, content_text, matched_intent, char_count, estimated_tokens, media_duration_seconds, would_trigger_ai, created_at"
      )
      .gte("created_at", sinceIso)
      .order("created_at", { ascending: true })
      .limit(10000);

    if (orgIdParam && orgIdParam !== "all") {
      logsQuery = logsQuery.eq("org_id", orgIdParam);
    }

    const [logsRes, orgsRes] = await Promise.all([
      logsQuery,
      serverClient.from("organizations").select("id, name").order("name", { ascending: true }),
    ]);

    if (logsRes.error) {
      return NextResponse.json(
        { success: false, error: logsRes.error.message || "Erro ao consultar telemetria." },
        { status: 500 }
      );
    }

    const report = computeAiCostReport((logsRes.data || []) as any[], { periodDays, usdToBrl });
    return NextResponse.json({
      success: true,
      organizations: orgsRes.data || [],
      selectedOrgId: orgIdParam,
      report,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Erro interno ao calcular estimativa de IA." },
      { status: 500 }
    );
  }
}
