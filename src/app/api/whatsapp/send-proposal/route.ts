import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { mapProposalRow } from "@/lib/clientPortalLookup";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import type { LuxuryProposal } from "@/types";

export async function POST(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json().catch(() => null);
    const proposalId: string | undefined = body?.proposalId || body?.proposal?.id;

    if (!proposalId) {
      return NextResponse.json(
        { success: false, error: "Identificador da proposta (proposalId) ausente." },
        { status: 400 }
      );
    }

    const serverClient = createServerSupabaseClient();
    let proposal: LuxuryProposal | null = null;

    if (serverClient) {
      const { data: row, error: fetchErr } = await serverClient
        .from("proposals")
        .select("*")
        .eq("id", proposalId)
        .maybeSingle();

      if (fetchErr || !row) {
        return NextResponse.json(
          { success: false, error: "Proposta não encontrada no servidor." },
          { status: 404 }
        );
      }

      if (auth.role !== "super_admin" && row.org_id && row.org_id !== auth.orgId) {
        return NextResponse.json(
          { success: false, error: "Acesso negado para proposta de outra organização." },
          { status: 403 }
        );
      }

      proposal = mapProposalRow(row);
    } else if (body?.proposal?.clientPhone) {
      proposal = body.proposal as LuxuryProposal;
    }

    if (!proposal || !proposal.clientPhone) {
      return NextResponse.json(
        { success: false, error: "Proposta sem telefone de cliente cadastrado." },
        { status: 400 }
      );
    }

    const result = await WhatsAppEventEngine.sendProposalNotification(proposal);
    return NextResponse.json(result);
  } catch (error: any) {
    console.error("Erro em /api/whatsapp/send-proposal:", error);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }
}
