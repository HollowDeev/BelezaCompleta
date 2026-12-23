import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/supabase/staffAuth";
import {
  listCancellationRequests,
  resendCancellationWhatsApp,
  reviewCancellationRequest,
} from "@/lib/cancellationRequests";
import { CancellationRequestStatus } from "@/types/cancellation";

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.authorized) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status }
    );
  }

  const statusParam = req.nextUrl.searchParams.get("status");
  const validStatus: CancellationRequestStatus | undefined =
    statusParam === "pending" ||
    statusParam === "approved" ||
    statusParam === "rejected"
      ? statusParam
      : undefined;

  const result = await listCancellationRequests(validStatus);
  return NextResponse.json(result.body, { status: result.status });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.authorized) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status }
    );
  }

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, error: "Corpo da requisição inválido." },
      { status: 400 }
    );
  }

  const requestId = typeof body.requestId === "string" ? body.requestId : "";

  if (body.action === "resend_whatsapp") {
    const result = await resendCancellationWhatsApp({
      requestId,
      sendWhatsappViaApi:
        body.sendWhatsappViaApi === undefined ? true : Boolean(body.sendWhatsappViaApi),
    });
    return NextResponse.json(result.body, { status: result.status });
  }

  const reviewedBy =
    typeof body.reviewedBy === "string" && body.reviewedBy.trim()
      ? body.reviewedBy.trim()
      : auth.name || "Gleicy Ronha";

  const result = await reviewCancellationRequest({
    requestId,
    decision: body.decision,
    adminResponse: typeof body.adminResponse === "string" ? body.adminResponse : "",
    reviewedBy,
    sendWhatsappViaApi: Boolean(body.sendWhatsappViaApi),
  });

  return NextResponse.json(result.body, { status: result.status });
}
