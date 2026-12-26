import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";

export async function POST(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const result = await EvolutionWhatsAppService.getOrConnectInstance();
    return NextResponse.json(result);
  } catch (error: any) {
    return NextResponse.json(
      { success: false, state: "close", error: error.message },
      { status: 500 }
    );
  }
}
