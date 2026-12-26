import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const status = await EvolutionWhatsAppService.getConnectionState();
    return NextResponse.json(status);
  } catch (error: any) {
    return NextResponse.json(
      {
        instanceName: process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon",
        state: "close",
        error: error.message,
      },
      { status: 500 }
    );
  }
}
