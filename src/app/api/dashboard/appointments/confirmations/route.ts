import { NextRequest, NextResponse } from "next/server";
import { AppointmentStatus } from "@/types/appointment";
import { requireStaffAuth } from "@/lib/supabase/staffAuth";
import {
  listPendingConfirmations,
  reviewPendingAppointment,
} from "@/lib/appointmentConfirmations";

const ALLOWED_STATUS_FILTERS: ReadonlySet<string> = new Set([
  "pending_triage",
  "pending_confirmation",
  "pending_proposal",
  "proposal_sent",
  "confirmed",
  "in_service",
  "completed",
  "cancelled",
  "declined",
  "uncommitted_quote",
  "all",
]);

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.authorized) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status }
    );
  }

  const statusParam = req.nextUrl.searchParams.get("status");
  const statusFilter: AppointmentStatus | "all" =
    statusParam && ALLOWED_STATUS_FILTERS.has(statusParam)
      ? (statusParam as AppointmentStatus | "all")
      : "pending_confirmation";

  const result = await listPendingConfirmations(statusFilter);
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

  const reviewedBy =
    typeof body.reviewedBy === "string" && body.reviewedBy.trim()
      ? body.reviewedBy.trim()
      : auth.name || "Gleicy Ronha";

  const result = await reviewPendingAppointment({
    appointmentId: typeof body.appointmentId === "string" ? body.appointmentId : "",
    decision: body.decision,
    declineReason: typeof body.declineReason === "string" ? body.declineReason : "",
    reviewedBy,
    sendWhatsappViaApi: Boolean(body.sendWhatsappViaApi),
  });

  return NextResponse.json(result.body, { status: result.status });
}
