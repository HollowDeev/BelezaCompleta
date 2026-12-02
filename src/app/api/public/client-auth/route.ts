import { NextRequest, NextResponse } from "next/server";
import { handlePublicClientAuth } from "@/lib/publicServerActions";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, message: "Corpo da requisição inválido." },
      { status: 400 }
    );
  }

  const result = await handlePublicClientAuth(body);
  return NextResponse.json(result.body, { status: result.status });
}
