import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { mapAppointmentRow } from "@/lib/clientPortalLookup";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import type { Appointment } from "@/types";

export async function POST(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json().catch(() => null);
    const appointmentId: string | undefined = body?.appointmentId || body?.appointment?.id;

    if (!appointmentId) {
      return NextResponse.json(
        { success: false, error: "Identificador do agendamento (appointmentId) ausente." },
        { status: 400 }
      );
    }

    const serverClient = createServerSupabaseClient();
    let appointment: Appointment | null = null;
    let customTemplate: string | undefined = typeof body?.template === "string" ? body.template : undefined;

    if (serverClient) {
      const { data: row, error: fetchErr } = await serverClient
        .from("appointments")
        .select("*, profiles(name), services(title)")
        .eq("id", appointmentId)
        .maybeSingle();

      if (fetchErr || !row) {
        return NextResponse.json(
          { success: false, error: "Agendamento não encontrado." },
          { status: 404 }
        );
      }

      if (auth.role !== "super_admin" && row.org_id && row.org_id !== auth.orgId) {
        return NextResponse.json(
          { success: false, error: "Acesso negado para agendamento de outra organização." },
          { status: 403 }
        );
      }

      appointment = mapAppointmentRow(row);

      if (!customTemplate && row.org_id) {
        const { data: orgRow } = await serverClient
          .from("organizations")
          .select("settings")
          .eq("id", row.org_id)
          .maybeSingle();
        customTemplate = orgRow?.settings?.defaultConfirmationMessage;
      }
    } else if (body?.appointment?.clientPhone) {
      appointment = body.appointment as Appointment;
    }

    if (!appointment || !appointment.clientPhone) {
      return NextResponse.json(
        { success: false, error: "Agendamento sem telefone de cliente cadastrado." },
        { status: 400 }
      );
    }

    const result = await WhatsAppEventEngine.sendAppointmentConfirmation(appointment, {
      template: customTemplate,
    });

    return NextResponse.json(result);
  } catch (error: any) {
    console.error("Erro em /api/whatsapp/send-confirmation:", error);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    );
  }
}
