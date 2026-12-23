import { NextRequest, NextResponse } from "next/server";
import { createClientCancellationRequest } from "@/lib/cancellationRequests";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, error: "Corpo da requisição inválido." },
      { status: 400 }
    );
  }

  const result = await createClientCancellationRequest({
    phone: typeof body.phone === "string" ? body.phone : "",
    password: typeof body.password === "string" ? body.password : "",
    appointmentId: typeof body.appointmentId === "string" ? body.appointmentId : "",
    reason: typeof body.reason === "string" ? body.reason : "",
  });

  return NextResponse.json(result.body, { status: result.status });
}
