import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockServerSupabaseState = vi.hoisted(() => ({
  isConfigured: false,
  supabaseClient: null as any,
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    isServerSupabaseConfigured: () => mockServerSupabaseState.isConfigured,
    createServerSupabaseClient: () => mockServerSupabaseState.supabaseClient,
  };
});

import {
  formatTimeUntilAppointment,
  canRequestCancellation,
  buildCancellationWhatsAppMessage,
  createClientCancellationRequest,
  reviewCancellationRequest,
  resendCancellationWhatsApp,
} from "@/lib/cancellationRequests";
import {
  GET as dashboardCancellationsGet,
  PATCH as dashboardCancellationsPatch,
} from "@/app/api/dashboard/cancellations/route";

function createMockSupabase(options: {
  clients?: any[];
  appointments?: any[];
  cancellationRequests?: any[];
  profiles?: any[];
  usersByToken?: Record<string, { id: string; email?: string }>;
}) {
  const state = {
    clients: [...(options.clients || [])],
    appointments: [...(options.appointments || [])],
    cancellationRequests: [...(options.cancellationRequests || [])],
    profiles: [...(options.profiles || [])],
  };

  const makeQuery = (table: string) => {
    const eqFilters: Array<{ col: string; val: any }> = [];
    const neqFilters: Array<{ col: string; val: any }> = [];
    let pendingUpdate: Record<string, any> | null = null;
    let pendingInsert: Record<string, any> | null = null;

    const applyFilters = (rows: any[]) =>
      rows.filter(
        (row) =>
          eqFilters.every((f) => row[f.col] === f.val) &&
          neqFilters.every((f) => row[f.col] !== f.val)
      );

    const getSource = () =>
      table === "appointments"
        ? state.appointments
        : table === "cancellation_requests"
          ? state.cancellationRequests
          : table === "profiles"
            ? state.profiles
            : state.clients;

    const builder: any = {
      select: () => builder,
      order: () => builder,
      eq: (col: string, val: any) => {
        eqFilters.push({ col, val });
        return builder;
      },
      neq: (col: string, val: any) => {
        neqFilters.push({ col, val });
        return builder;
      },
      ilike: () => builder,
      insert: (payload: Record<string, any>) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: Record<string, any>) => {
        pendingUpdate = payload;
        return builder;
      },
      single: async () => {
        if (table === "cancellation_requests" && pendingInsert) {
          const inserted = {
            id: `cr-${state.cancellationRequests.length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...pendingInsert,
          };
          state.cancellationRequests.push(inserted);
          return { data: inserted, error: null };
        }
        if (table === "cancellation_requests" && pendingUpdate) {
          const matched = applyFilters(state.cancellationRequests);
          if (!matched[0]) return { data: null, error: { message: "Not found" } };
          Object.assign(matched[0], pendingUpdate);
          return { data: matched[0], error: null };
        }
        const matched = applyFilters(getSource());
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: "Not found" } };
      },
      maybeSingle: async () => {
        const matched = applyFilters(getSource());
        return { data: matched[0] ?? null, error: null };
      },
      then: (resolve: (val: any) => void) => {
        if (table === "appointments" && pendingUpdate) {
          const matched = applyFilters(state.appointments);
          matched.forEach((row) => Object.assign(row, pendingUpdate));
          return resolve({ data: matched, error: null });
        }
        if (table === "cancellation_requests" && pendingUpdate) {
          const matched = applyFilters(state.cancellationRequests);
          matched.forEach((row) => Object.assign(row, pendingUpdate));
          return resolve({ data: matched, error: null });
        }
        return resolve({ data: applyFilters(getSource()), error: null });
      },
    };
    return builder;
  };

  return {
    state,
    client: {
      auth: {
        getUser: async (token: string) => {
          const user = options.usersByToken?.[token];
          if (!user) return { data: { user: null }, error: { message: "Invalid token" } };
          return { data: { user }, error: null };
        },
      },
      from: (table: string) => makeQuery(table),
    } as any,
  };
}

describe("Client Cancellation Requests", () => {
  it("calculates countdown urgency and labels accurately", () => {
    const now = new Date(2026, 11, 22, 10, 0, 0);

    const critical = formatTimeUntilAppointment("2026-12-22", "18:30", now);
    expect(critical.urgency).toBe("critical");
    expect(critical.label).toBe("Faltam 8h 30min");

    const warning = formatTimeUntilAppointment("2026-12-23", "15:00", now);
    expect(warning.urgency).toBe("warning");
    expect(warning.label).toBe("Faltam 1d 5h");

    const normal = formatTimeUntilAppointment("2026-12-26", "10:00", now);
    expect(normal.urgency).toBe("normal");
    expect(normal.label).toBe("Faltam 4d");

    const expired = formatTimeUntilAppointment("2026-12-22", "09:00", now);
    expect(expired.urgency).toBe("expired");
    expect(expired.isPast).toBe(true);
  });

  it("enforces cancellation eligibility rules", () => {
    const now = new Date(2026, 11, 22, 10, 0, 0);

    expect(
      canRequestCancellation(
        { id: "a1", status: "confirmed", date: "2026-12-25", startTime: "14:00" },
        [],
        now
      ).allowed
    ).toBe(true);

    expect(
      canRequestCancellation(
        { id: "a1", status: "cancelled", date: "2026-12-25", startTime: "14:00" },
        [],
        now
      ).allowed
    ).toBe(false);

    expect(
      canRequestCancellation(
        { id: "a1", status: "confirmed", date: "2026-12-22", startTime: "08:00" },
        [],
        now
      ).allowed
    ).toBe(false);

    expect(
      canRequestCancellation(
        { id: "a1", status: "confirmed", date: "2026-12-25", startTime: "14:00" },
        [{ appointmentId: "a1", status: "pending" }],
        now
      ).allowed
    ).toBe(false);
  });

  it("requires valid phone+password and creates cancellation request", async () => {
    const now = () => new Date(2026, 11, 22, 10, 0, 0);
    const { client, state } = createMockSupabase({
      clients: [
        {
          id: "cli-1",
          name: "Mariana Silva",
          phone: "5511988887777",
          password_hash: "segredo123",
        },
      ],
      appointments: [
        {
          id: "apt-1",
          org_id: "11111111-1111-4111-8111-111111111111",
          client_name: "Mariana Silva",
          client_phone: "5511988887777",
          date: "2026-12-25",
          start_time: "14:00",
          end_time: "16:00",
          service_title: "Morena Iluminada",
          price: 850,
          status: "confirmed",
        },
      ],
    });

    const wrongPass = await createClientCancellationRequest(
      {
        phone: "11988887777",
        password: "errada",
        appointmentId: "apt-1",
        reason: "Surgiu um imprevisto no trabalho",
      },
      { supabaseClient: client, now }
    );
    expect(wrongPass.status).toBe(401);

    const shortReason = await createClientCancellationRequest(
      {
        phone: "11988887777",
        password: "segredo123",
        appointmentId: "apt-1",
        reason: "oi",
      },
      { supabaseClient: client, now }
    );
    expect(shortReason.status).toBe(400);

    const created = await createClientCancellationRequest(
      {
        phone: "(11) 98888-7777",
        password: "segredo123",
        appointmentId: "apt-1",
        reason: "Precisei viajar de última hora",
      },
      { supabaseClient: client, now }
    );
    expect(created.status).toBe(201);
    expect(created.body.success).toBe(true);
    expect(created.body.request?.status).toBe("pending");
    expect(state.cancellationRequests).toHaveLength(1);

    // Bloqueia pedido duplicado enquanto estiver pendente
    const duplicate = await createClientCancellationRequest(
      {
        phone: "11988887777",
        password: "segredo123",
        appointmentId: "apt-1",
        reason: "Tentando enviar novamente",
      },
      { supabaseClient: client, now }
    );
    expect(duplicate.status).toBe(409);
  });

  it("approves cancellation, cancels appointment, and prepares WhatsApp response", async () => {
    const sendSpy = vi.fn().mockResolvedValue({ success: true, messageId: "msg-1" });
    const { client, state } = createMockSupabase({
      appointments: [
        {
          id: "apt-1",
          client_name: "Mariana Silva",
          client_phone: "5511988887777",
          date: "2026-12-25",
          start_time: "14:00",
          service_title: "Morena Iluminada",
          status: "confirmed",
        },
      ],
      cancellationRequests: [
        {
          id: "cr-1",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-1",
          client_name: "Mariana Silva",
          client_phone: "5511988887777",
          reason: "Imprevisto familiar",
          status: "pending",
          appointment_date: "2026-12-25",
          appointment_start_time: "14:00",
          appointment_service_title: "Morena Iluminada",
        },
      ],
    });

    const res = await reviewCancellationRequest(
      {
        requestId: "cr-1",
        decision: "approved",
        adminResponse: "Sem problemas, Mari! Vamos reagendar na semana que vem.",
        sendWhatsappViaApi: true,
      },
      { supabaseClient: client, sendWhatsAppViaEvolution: sendSpy }
    );

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.request?.status).toBe("approved");
    expect(state.appointments[0].status).toBe("cancelled");
    expect(res.body.whatsappLink).toContain("wa.me/5511988887777");
    expect(res.body.whatsappMessage).toContain("Sem problemas, Mari!");
    expect(res.body.whatsappApiSent).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects cancellation without cancelling appointment and builds rejection WhatsApp message", async () => {
    const { client, state } = createMockSupabase({
      appointments: [
        {
          id: "apt-2",
          client_name: "Carla Dias",
          client_phone: "5511977776666",
          date: "2026-12-23",
          start_time: "10:00",
          service_title: "Tratamento Capilar",
          status: "confirmed",
        },
      ],
      cancellationRequests: [
        {
          id: "cr-2",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-2",
          client_name: "Carla Dias",
          client_phone: "5511977776666",
          reason: "Quero mudar o dia",
          status: "pending",
          appointment_date: "2026-12-23",
          appointment_start_time: "10:00",
          appointment_service_title: "Tratamento Capilar",
        },
      ],
    });

    const res = await reviewCancellationRequest(
      {
        requestId: "cr-2",
        decision: "rejected",
        adminResponse: "Estamos com menos de 24h, vamos ajustar seu horário por mensagem.",
      },
      { supabaseClient: client }
    );

    expect(res.status).toBe(200);
    expect(res.body.request?.status).toBe("rejected");
    expect(state.appointments[0].status).toBe("confirmed");
    expect(res.body.whatsappLink).toContain("wa.me/5511977776666");
    expect(
      buildCancellationWhatsAppMessage(
        res.body.request!,
        "rejected",
        res.body.request?.adminResponse
      )
    ).toContain("Estamos com menos de 24h");
  });

  afterEach(() => {
    mockServerSupabaseState.isConfigured = false;
    mockServerSupabaseState.supabaseClient = null;
  });

  it("returns 409 when deciding an already-decided cancellation request or approving on a declined appointment", async () => {
    const originalReviewedAt = "2026-12-22T09:00:00Z";
    const { client, state } = createMockSupabase({
      appointments: [
        {
          id: "apt-confirmed-1",
          client_name: "Ana Costa",
          client_phone: "5511966665555",
          date: "2026-12-26",
          start_time: "11:00",
          service_title: "Corte",
          status: "cancelled",
        },
        {
          id: "apt-declined-1",
          client_name: "Bia Lima",
          client_phone: "5511955554444",
          date: "2026-12-27",
          start_time: "15:00",
          service_title: "Hidratação",
          status: "declined",
        },
      ],
      cancellationRequests: [
        {
          id: "cr-already-approved",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-confirmed-1",
          client_name: "Ana Costa",
          client_phone: "5511966665555",
          reason: "Imprevisto",
          status: "approved",
          admin_response: "Já aprovado antes",
          reviewed_by: "Gleicy Ronha",
          reviewed_at: originalReviewedAt,
        },
        {
          id: "cr-stale-on-declined",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-declined-1",
          client_name: "Bia Lima",
          client_phone: "5511955554444",
          reason: "Quero cancelar",
          status: "pending",
        },
      ],
    });

    // Tentativa de decidir novamente um pedido já aprovado -> 409 sem mutar reviewed_at
    const redecideRes = await reviewCancellationRequest(
      {
        requestId: "cr-already-approved",
        decision: "rejected",
        adminResponse: "Mudança indevida",
      },
      { supabaseClient: client }
    );
    expect(redecideRes.status).toBe(409);
    expect(state.cancellationRequests[0].status).toBe("approved");
    expect(state.cancellationRequests[0].reviewed_at).toBe(originalReviewedAt);
    expect(state.cancellationRequests[0].admin_response).toBe("Já aprovado antes");

    // Tentativa de aprovar cancelamento quando o agendamento já está declined -> 409 sem sobrescrever declined
    const staleApproveRes = await reviewCancellationRequest(
      {
        requestId: "cr-stale-on-declined",
        decision: "approved",
      },
      { supabaseClient: client }
    );
    expect(staleApproveRes.status).toBe(409);
    expect(state.appointments[1].status).toBe("declined");
    expect(state.cancellationRequests[1].status).toBe("pending");
  });

  it("supports action resend_whatsapp without altering reviewed_at and enforces staff auth on /api/dashboard/cancellations", async () => {
    const reviewedAt = "2026-12-22T12:30:00Z";
    const sendSpy = vi.fn().mockResolvedValue({ success: true, messageId: "wa-resend-1" });
    const { client, state } = createMockSupabase({
      profiles: [
        { id: "staff-1", name: "Gleicy Ronha", email: "gleicy@salon.com", role: "salon_owner", is_active: true },
        { id: "client-1", name: "Cliente", email: "cli@salon.com", role: "client", is_active: true },
      ],
      usersByToken: {
        "staff-token": { id: "staff-1", email: "gleicy@salon.com" },
        "client-token": { id: "client-1", email: "cli@salon.com" },
      },
      cancellationRequests: [
        {
          id: "cr-approved-resend",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-3",
          client_name: "Fernanda Alves",
          client_phone: "5511944443333",
          reason: "Reagendar",
          status: "approved",
          admin_response: "Tudo certo!",
          reviewed_by: "Gleicy Ronha",
          reviewed_at: reviewedAt,
          appointment_date: "2026-12-28",
          appointment_start_time: "09:30",
          appointment_service_title: "Corte Cachos",
        },
        {
          id: "cr-pending-no-resend",
          org_id: "11111111-1111-4111-8111-111111111111",
          appointment_id: "apt-4",
          client_name: "Paula Mendes",
          client_phone: "5511933332222",
          reason: "Ainda pendente",
          status: "pending",
        },
      ],
    });

    // Reenvio direto via serviço
    const resendOk = await resendCancellationWhatsApp(
      { requestId: "cr-approved-resend", sendWhatsappViaApi: true },
      { supabaseClient: client, sendWhatsAppViaEvolution: sendSpy }
    );
    expect(resendOk.status).toBe(200);
    expect(resendOk.body.success).toBe(true);
    expect(resendOk.body.whatsappApiSent).toBe(true);
    expect(resendOk.body.whatsappLink).toContain("wa.me/5511944443333");
    expect(state.cancellationRequests[0].reviewed_at).toBe(reviewedAt);
    expect(sendSpy).toHaveBeenCalledTimes(1);

    // Reenvio em pedido pendente -> 409
    const resendPending = await resendCancellationWhatsApp(
      { requestId: "cr-pending-no-resend" },
      { supabaseClient: client, sendWhatsAppViaEvolution: sendSpy }
    );
    expect(resendPending.status).toBe(409);

    // Auth nas rotas /api/dashboard/cancellations
    mockServerSupabaseState.isConfigured = true;
    mockServerSupabaseState.supabaseClient = client;

    const unauthGet = await dashboardCancellationsGet(
      new NextRequest("http://localhost:3000/api/dashboard/cancellations")
    );
    expect(unauthGet.status).toBe(401);

    const clientPatch = await dashboardCancellationsPatch(
      new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer client-token",
        },
        body: JSON.stringify({ requestId: "cr-approved-resend", action: "resend_whatsapp" }),
      })
    );
    expect(clientPatch.status).toBe(403);

    const staffGet = await dashboardCancellationsGet(
      new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
        headers: { Authorization: "Bearer staff-token" },
      })
    );
    expect(staffGet.status).toBe(200);

    const staffResendPatch = await dashboardCancellationsPatch(
      new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer staff-token",
        },
        body: JSON.stringify({
          requestId: "cr-approved-resend",
          action: "resend_whatsapp",
          sendWhatsappViaApi: false,
        }),
      })
    );
    expect(staffResendPatch.status).toBe(200);
    const patchJson = await staffResendPatch.json();
    expect(patchJson.success).toBe(true);
    expect(patchJson.whatsappLink).toContain("wa.me/5511944443333");
    expect(state.cancellationRequests[0].reviewed_at).toBe(reviewedAt);
  });
});
