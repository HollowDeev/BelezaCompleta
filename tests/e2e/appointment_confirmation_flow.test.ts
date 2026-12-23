import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockServerState = vi.hoisted(() => ({
  isConfigured: false,
  supabaseClient: null as any,
}));

vi.mock("@/lib/supabase/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/supabase/server")>();
  return {
    ...actual,
    isServerSupabaseConfigured: () => mockServerState.isConfigured,
    createServerSupabaseClient: () => mockServerState.supabaseClient,
  };
});

import { readFileSync } from "fs";
import { resolve } from "path";
import { Appointment, AppointmentStatus } from "@/types/appointment";
import { ServiceItem } from "@/types/service";
import { SalonStore } from "@/lib/storage/localStore";
import { getPendingUntriagedBadgeCount } from "@/lib/appointments/badges";
import {
  DEFAULT_CONFIRMATION_MESSAGE,
  interpolateMessageTokens,
} from "@/lib/whatsapp/confirmation";
import {
  calculateAvailableSlots,
  calculateDaySlotGrid,
  hasAppointmentSlotConflict,
  validateProposalScheduleFeasibility,
} from "@/lib/scheduling/engine";
import {
  createPublicAppointment,
  getPublicBusySlots,
  approvePublicProposal,
} from "@/lib/publicServerActions";
import {
  listPendingConfirmations,
  reviewPendingAppointment,
} from "@/lib/appointmentConfirmations";
import {
  createClientCancellationRequest,
  reviewCancellationRequest,
} from "@/lib/cancellationRequests";
import { lookupClientPortalRecords } from "@/lib/clientPortalLookup";
import { requireStaffAuth } from "@/lib/supabase/staffAuth";
import {
  GET as confirmationsGet,
  PATCH as confirmationsPatch,
} from "@/app/api/dashboard/appointments/confirmations/route";
import {
  GET as cancellationsGet,
  PATCH as cancellationsPatch,
} from "@/app/api/dashboard/cancellations/route";
import { GET as cronNotificationsGet } from "@/app/api/cron/notifications/route";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import { DEFAULT_GLEICY_ID, DEFAULT_ORG_ID, DEFAULT_SERVICE_ID } from "@/lib/supabase/api";

// ============================================================================
// Shared In-Memory Supabase Mock & Test Helpers
// ============================================================================

function createInMemorySupabase(seed?: {
  appointments?: Record<string, any>[];
  organizations?: Record<string, any>[];
  cancellation_requests?: Record<string, any>[];
  salon_clients?: Record<string, any>[];
  proposals?: Record<string, any>[];
  triage_submissions?: Record<string, any>[];
  pre_reservations?: Record<string, any>[];
  services?: Record<string, any>[];
  profiles?: Record<string, any>[];
  usersByToken?: Record<string, { id: string; email?: string }>;
  asyncDelayMs?: number;
  rpcHandler?: (fnName: string, params: Record<string, any>) => Promise<any> | any;
}) {
  const db: Record<string, Record<string, any>[]> = {
    appointments: (seed?.appointments || []).map((r) => ({ ...r })),
    organizations: (seed?.organizations || []).map((r) => ({ ...r })),
    cancellation_requests: (seed?.cancellation_requests || []).map((r) => ({ ...r })),
    salon_clients: (seed?.salon_clients || []).map((r) => ({ ...r })),
    proposals: (seed?.proposals || []).map((r) => ({ ...r })),
    triage_submissions: (seed?.triage_submissions || []).map((r) => ({ ...r })),
    pre_reservations: (seed?.pre_reservations || []).map((r) => ({ ...r })),
    services: (seed?.services || []).map((r) => ({ ...r })),
    profiles: (seed?.profiles || []).map((r) => ({ ...r })),
  };

  let idCounter = 1;
  const maybeDelay = async () => {
    if (seed?.asyncDelayMs && seed.asyncDelayMs > 0) {
      await new Promise((r) => setTimeout(r, seed.asyncDelayMs));
    }
  };

  const client: any = {
    auth: {
      getUser: async (token: string) => {
        const user = seed?.usersByToken?.[token];
        if (!user) return { data: { user: null }, error: { message: "Invalid JWT" } };
        return { data: { user }, error: null };
      },
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from(table: string) {
      let mode: "select" | "insert" | "upsert" | "update" = "select";
      let payload: any = null;
      let conflictCol: string | null = null;
      const eqFilters: Array<[string, any]> = [];
      const neqFilters: Array<[string, any]> = [];
      const ilikeFilters: Array<[string, string]> = [];
      const isNullCols: string[] = [];
      let limitCount: number | null = null;

      const applyFilters = (rows: Record<string, any>[]) =>
        rows.filter((r) => {
          for (const [k, v] of eqFilters) {
            if (r[k] !== v) return false;
          }
          for (const [k, v] of neqFilters) {
            if (r[k] === v) return false;
          }
          for (const [k, pattern] of ilikeFilters) {
            const regex = new RegExp(
              `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`,
              "i"
            );
            if (!regex.test(String(r[k] || ""))) return false;
          }
          for (const k of isNullCols) {
            if (r[k] !== null && r[k] !== undefined) return false;
          }
          return true;
        });

      const execute = () => {
        const rows = db[table] || (db[table] = []);

        if (mode === "select") {
          let result = applyFilters(rows).map((r) => ({ ...r }));
          if (limitCount !== null) result = result.slice(0, limitCount);
          return { data: result, error: null };
        }

        if (mode === "update") {
          const matched = applyFilters(rows);
          for (const r of matched) {
            Object.assign(r, payload);
          }
          return { data: matched.map((r) => ({ ...r })), error: null };
        }

        if (mode === "upsert" || mode === "insert") {
          const record = { ...payload };
          let existingIdx = -1;
          if (record.id) {
            existingIdx = rows.findIndex((r) => r.id === record.id);
          } else if (conflictCol && record[conflictCol] !== undefined) {
            existingIdx = rows.findIndex((r) => r[conflictCol!] === record[conflictCol!]);
          }

          if (existingIdx >= 0) {
            rows[existingIdx] = { ...rows[existingIdx], ...record };
            return { data: [{ ...rows[existingIdx] }], error: null };
          } else {
            if (!record.id) {
              record.id = `00000000-0000-4000-8000-${String(idCounter++).padStart(12, "0")}`;
            }
            if (!record.created_at) {
              record.created_at = new Date().toISOString();
            }
            rows.push(record);
            return { data: [{ ...record }], error: null };
          }
        }

        return { data: [], error: null };
      };

      const chain: any = {
        select() {
          return chain;
        },
        eq(col: string, val: any) {
          eqFilters.push([col, val]);
          return chain;
        },
        neq(col: string, val: any) {
          neqFilters.push([col, val]);
          return chain;
        },
        ilike(col: string, pattern: string) {
          ilikeFilters.push([col, pattern]);
          return chain;
        },
        is(col: string, val: any) {
          if (val === null) isNullCols.push(col);
          return chain;
        },
        order() {
          return chain;
        },
        limit(n: number) {
          limitCount = n;
          return chain;
        },
        update(data: Record<string, any>) {
          mode = "update";
          payload = data;
          return chain;
        },
        upsert(data: Record<string, any>, opts?: { onConflict?: string }) {
          mode = "upsert";
          payload = data;
          conflictCol = opts?.onConflict || null;
          return chain;
        },
        insert(data: Record<string, any>) {
          mode = "insert";
          payload = data;
          return chain;
        },
        async single() {
          await maybeDelay();
          const res = execute();
          if (!res.data || res.data.length === 0) {
            return { data: null, error: { message: "Not found" } };
          }
          return { data: res.data[0], error: null };
        },
        async maybeSingle() {
          await maybeDelay();
          const res = execute();
          return { data: res.data?.[0] ?? null, error: null };
        },
        then(resolve: any) {
          return maybeDelay().then(() => execute()).then(resolve);
        },
      };

      return chain;
    },
  };

  if (seed?.rpcHandler) {
    client.rpc = (fnName: string, params: Record<string, any>) =>
      Promise.resolve(seed.rpcHandler!(fnName, params));
  }

  return { client: client as any, db };
}

const TEST_SERVICE_60: ServiceItem = {
  id: DEFAULT_SERVICE_ID,
  orgId: DEFAULT_ORG_ID,
  professionalId: DEFAULT_GLEICY_ID,
  title: "Corte & Tratamento",
  slug: "corte-tratamento",
  category: "tratamento",
  description: "Serviço sem triagem",
  price: 220,
  requiresTriage: false,
  steps: [
    {
      id: "step-1",
      order: 1,
      title: "Corte e Finalização",
      type: "active",
      durationMin: 60,
      requiresExclusiveAttention: true,
    },
  ],
};

function makeFutureDate(daysAhead = 10): string {
  const dt = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function makePendingRow(overrides: Partial<Record<string, any>> = {}): Record<string, any> {
  return {
    id: "11111111-1111-4111-8111-111111111101",
    org_id: DEFAULT_ORG_ID,
    professional_id: DEFAULT_GLEICY_ID,
    service_id: DEFAULT_SERVICE_ID,
    service_title: "Corte & Tratamento",
    client_name: "Ana Clara",
    client_phone: "11988887777",
    date: makeFutureDate(10),
    start_time: "10:00",
    end_time: "11:00",
    total_duration_min: 60,
    status: "pending_confirmation",
    price: 220,
    is_uncommitted_quote: false,
    step_blocks: [],
    created_at: "2026-12-20T10:00:00Z",
    ...overrides,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe("Appointment Confirmation Flow (R1-R4)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    mockServerState.isConfigured = false;
    mockServerState.supabaseClient = null;
    vi.restoreAllMocks();
  });

  // --------------------------------------------------------------------------
  // 1. R1: Origem do Agendamento
  // --------------------------------------------------------------------------
  describe("1. R1 — Booking Origin & Forced Status", () => {
    it("forces pending_confirmation on public non-triage booking even if payload sends status=confirmed, while preserving uncommitted_quote", async () => {
      const { client, db } = createInMemorySupabase();
      const targetDate = makeFutureDate(12);

      const maliciousPayload = await createPublicAppointment(
        {
          clientName: "Mariana Maliciosa",
          clientPhone: "(11) 98888-7777",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Hidratação Profunda",
          price: 180,
          status: "confirmed" as AppointmentStatus,
        },
        { supabaseClient: client }
      );

      expect(maliciousPayload.status).toBe(200);
      expect(maliciousPayload.body.appointment?.status).toBe("pending_confirmation");
      expect(db.appointments[0].status).toBe("pending_confirmation");
      expect(db.appointments[0].is_uncommitted_quote).toBe(false);

      const quotePayload = await createPublicAppointment(
        {
          clientName: "Joana Orçamento",
          clientPhone: "(11) 97777-6666",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Orçamento Corte",
          price: 150,
          isUncommittedQuote: true,
          status: "uncommitted_quote",
        },
        { supabaseClient: client }
      );

      expect(quotePayload.status).toBe(200);
      expect(quotePayload.body.appointment?.status).toBe("uncommitted_quote");
      expect(db.appointments[1].status).toBe("uncommitted_quote");
      expect(db.appointments[1].is_uncommitted_quote).toBe(true);
    });

    it("dashboard direct creation (NewAppointmentModal / SalonStore) creates confirmed, and editing preserves pending_confirmation", () => {
      const modalSource = readFileSync(
        resolve(process.cwd(), "src/components/admin/NewAppointmentModal.tsx"),
        "utf-8"
      );
      expect(modalSource).toContain('status: "confirmed"');
      expect(modalSource).toContain("...appointmentToEdit,");

      const directDashboardApt: Appointment = {
        id: "apt-dash-1",
        orgId: DEFAULT_ORG_ID,
        professionalId: DEFAULT_GLEICY_ID,
        professionalName: "Gleicy Ronha",
        serviceId: DEFAULT_SERVICE_ID,
        serviceTitle: "Corte Direto Dashboard",
        clientName: "Cliente Presencial",
        clientPhone: "11966665555",
        date: makeFutureDate(8),
        startTime: "14:00",
        endTime: "15:00",
        totalDurationMin: 60,
        status: "confirmed",
        price: 200,
        paymentStatus: "pending",
        createdAt: new Date().toISOString(),
      };
      SalonStore.saveAppointment(directDashboardApt);

      const pendingApt: Appointment = {
        ...directDashboardApt,
        id: "apt-pending-edit",
        clientName: "Cliente Pendente",
        startTime: "16:00",
        endTime: "17:00",
        status: "pending_confirmation",
      };
      SalonStore.saveAppointment(pendingApt);

      // Edição de horário/preço preserva pending_confirmation
      const editedPending: Appointment = {
        ...pendingApt,
        startTime: "16:30",
        endTime: "17:30",
        price: 250,
      };
      SalonStore.saveAppointment(editedPending);

      const savedDash = SalonStore.getAppointments().find((a) => a.id === "apt-dash-1");
      const savedPending = SalonStore.getAppointments().find((a) => a.id === "apt-pending-edit");
      expect(savedDash?.status).toBe("confirmed");
      expect(savedPending?.status).toBe("pending_confirmation");
      expect(savedPending?.startTime).toBe("16:30");
    });
  });

  // --------------------------------------------------------------------------
  // 2. R2: Disponibilidade, Bloqueio de Horário & Pausa Química / Encaixe
  // --------------------------------------------------------------------------
  describe("2. R2 — Slot Locking, Busy Slots Privacy & Chemical Pause Encaixe", () => {
    it("pending_confirmation blocks engine availability, feasibility, public busy-slots (no PII), and 409s overlapping bookings", async () => {
      const targetDate = makeFutureDate(15);
      const { client } = createInMemorySupabase();

      const first = await createPublicAppointment(
        {
          clientName: "Beatriz Reservante",
          clientPhone: "(19) 97113-1806",
          clientEmail: "bia@secreto.com",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceId: DEFAULT_SERVICE_ID,
          serviceTitle: "Corte & Tratamento",
          price: 220,
          notes: "Nota confidencial",
        },
        { supabaseClient: client }
      );
      expect(first.status).toBe(200);
      const pendingApt = first.body.appointment!;
      expect(pendingApt.status).toBe("pending_confirmation");

      // Busy slots expõe bloqueio sem vazar PII
      const busyRes = await getPublicBusySlots({ supabaseClient: client });
      expect(busyRes.status).toBe(200);
      expect(busyRes.body.appointments).toHaveLength(1);
      expect(busyRes.body.appointments[0].status).toBe("pending_confirmation");
      expect(busyRes.body.appointments[0].clientName).toBe("");
      expect(busyRes.body.appointments[0].clientPhone).toBe("");
      expect(JSON.stringify(busyRes.body)).not.toContain("Beatriz");
      expect(JSON.stringify(busyRes.body)).not.toContain("97113");
      expect(JSON.stringify(busyRes.body)).not.toContain("bia@secreto.com");

      // Motor de agendamento bloqueia 10:00 (e 09:30..10:30 que sobrepõe 10:00..11:00)
      const available = calculateAvailableSlots(
        TEST_SERVICE_60,
        targetDate,
        DEFAULT_GLEICY_ID,
        busyRes.body.appointments
      );
      expect(available.some((s) => s.time === "10:00")).toBe(false);
      expect(available.some((s) => s.time === "09:30")).toBe(false);
      expect(available.some((s) => s.time === "11:00")).toBe(true);

      const grid = calculateDaySlotGrid(
        TEST_SERVICE_60,
        targetDate,
        DEFAULT_GLEICY_ID,
        busyRes.body.appointments
      );
      const slot10 = grid.find((s) => s.time === "10:00");
      expect(slot10?.isAvailable).toBe(false);
      expect(slot10?.status).toBe("occupied");

      const feasibility = validateProposalScheduleFeasibility({
        date: targetDate,
        startTime: "10:30",
        technicalSteps: [
          { id: "ts-1", title: "Aplicação", type: "active", durationMin: 60 },
        ],
        existingAppointments: [pendingApt],
        professionalId: DEFAULT_GLEICY_ID,
      });
      expect(feasibility.isFeasible).toBe(false);

      // Novo cliente tentando horário sobreposto -> 409
      const overlapping = await createPublicAppointment(
        {
          clientName: "Outra Cliente",
          clientPhone: "(11) 95555-4444",
          date: targetDate,
          startTime: "10:30",
          endTime: "11:30",
          totalDurationMin: 60,
          serviceTitle: "Corte & Tratamento",
          price: 220,
        },
        { supabaseClient: client }
      );
      expect(overlapping.status).toBe(409);
    });

    it("enforces chemical pause rules on pending_confirmation: blocks active collision, allows 1 encaixe inside pause, blocks 2nd simultaneous encaixe", async () => {
      const targetDate = makeFutureDate(16);
      const { client } = createInMemorySupabase();

      // Agendamento pendente: 09:00-10:00 ativo, 10:00-12:00 pausa química, 12:00-12:30 ativo
      const mainRes = await createPublicAppointment(
        {
          clientName: "Helena Mechas",
          clientPhone: "(11) 91111-2222",
          date: targetDate,
          startTime: "09:00",
          endTime: "12:30",
          totalDurationMin: 210,
          serviceTitle: "Morena Iluminada",
          price: 650,
          stepBlocks: [
            {
              id: "b1",
              stepId: "s1",
              stepTitle: "Aplicação",
              type: "active",
              startTime: "09:00",
              endTime: "10:00",
              durationMin: 60,
              isParallelSlotAllowed: false,
            },
            {
              id: "b2",
              stepId: "s2",
              stepTitle: "Pausa Química",
              type: "pause",
              startTime: "10:00",
              endTime: "12:00",
              durationMin: 120,
              isParallelSlotAllowed: true,
            },
            {
              id: "b3",
              stepId: "s3",
              stepTitle: "Finalização",
              type: "active",
              startTime: "12:00",
              endTime: "12:30",
              durationMin: 30,
              isParallelSlotAllowed: false,
            },
          ],
        },
        { supabaseClient: client }
      );
      expect(mainRes.status).toBe(200);

      // Colisão com bloco ativo (09:30-10:30) -> 409
      const activeCollide = await createPublicAppointment(
        {
          clientName: "Colisão Ativa",
          clientPhone: "(11) 92222-3333",
          date: targetDate,
          startTime: "09:30",
          endTime: "10:30",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 180,
        },
        { supabaseClient: client }
      );
      expect(activeCollide.status).toBe(409);

      // Encaixe válido dentro da pausa (10:15-11:15) -> 200
      const encaixe1 = await createPublicAppointment(
        {
          clientName: "Encaixe Válido",
          clientPhone: "(11) 93333-4444",
          date: targetDate,
          startTime: "10:15",
          endTime: "11:15",
          totalDurationMin: 60,
          serviceTitle: "Corte Rápido",
          price: 150,
        },
        { supabaseClient: client }
      );
      expect(encaixe1.status).toBe(200);
      expect(encaixe1.body.appointment?.status).toBe("pending_confirmation");

      // Segundo encaixe simultâneo na mesma pausa (10:30-11:30) -> 409
      const encaixe2 = await createPublicAppointment(
        {
          clientName: "Segundo Encaixe",
          clientPhone: "(11) 94444-5555",
          date: targetDate,
          startTime: "10:30",
          endTime: "11:30",
          totalDurationMin: 60,
          serviceTitle: "Escova",
          price: 120,
        },
        { supabaseClient: client }
      );
      expect(encaixe2.status).toBe(409);
    });

    it("releases slot immediately upon decline or approved cancellation so another client can book", async () => {
      const targetDate = makeFutureDate(18);
      const { client } = createInMemorySupabase();

      const booked = await createPublicAppointment(
        {
          clientName: "Cliente Recusada",
          clientPhone: "(11) 95555-1111",
          date: targetDate,
          startTime: "15:00",
          endTime: "16:00",
          totalDurationMin: 60,
          serviceTitle: "Corte & Tratamento",
          price: 220,
        },
        { supabaseClient: client }
      );
      expect(booked.status).toBe(200);
      const aptId = booked.body.appointment!.id;

      // Bloqueado enquanto pendente
      const blockedBusy = await getPublicBusySlots({ supabaseClient: client });
      expect(blockedBusy.body.appointments).toHaveLength(1);

      // Gleicy recusa
      const declineRes = await reviewPendingAppointment(
        { appointmentId: aptId, decision: "decline", declineReason: "Horário indisponível" },
        { supabaseClient: client }
      );
      expect(declineRes.status).toBe(200);

      // Liberado no busy-slots e na engine
      const freedBusy = await getPublicBusySlots({ supabaseClient: client });
      expect(freedBusy.body.appointments).toHaveLength(0);
      const avail = calculateAvailableSlots(
        TEST_SERVICE_60,
        targetDate,
        DEFAULT_GLEICY_ID,
        freedBusy.body.appointments
      );
      expect(avail.some((s) => s.time === "15:00")).toBe(true);

      // Outro cliente consegue agendar o mesmo horário (200)
      const rebook = await createPublicAppointment(
        {
          clientName: "Nova Cliente",
          clientPhone: "(11) 96666-2222",
          date: targetDate,
          startTime: "15:00",
          endTime: "16:00",
          totalDurationMin: 60,
          serviceTitle: "Corte & Tratamento",
          price: 220,
        },
        { supabaseClient: client }
      );
      expect(rebook.status).toBe(200);
      expect(rebook.body.appointment?.status).toBe("pending_confirmation");
    });
  });

  // --------------------------------------------------------------------------
  // 3. R3: Decisões no Dashboard (Confirmar & Recusar com/sem motivo + Portal)
  // --------------------------------------------------------------------------
  describe("3. R3 — Dashboard Confirm & Decline Flows + Client Portal Visibility", () => {
    it("confirms pending_confirmation, records metadata, clears untriaged badge, and interpolates org confirmation message or default", async () => {
      const customTemplate =
        "Oi {cliente}! Confirmado {servico} dia {data} às {horario} ({valor}).";
      const { client } = createInMemorySupabase({
        organizations: [
          {
            id: DEFAULT_ORG_ID,
            settings: { defaultConfirmationMessage: customTemplate },
          },
        ],
        appointments: [
          makePendingRow({
            id: "apt-confirm-custom",
            client_name: "Juliana Ribeiro",
            client_phone: "11999991111",
            date: "2026-12-28",
            start_time: "14:00",
            end_time: "15:00",
            price: 300,
          }),
        ],
      });

      const listBefore = await listPendingConfirmations("pending_confirmation", {
        supabaseClient: client,
      });
      expect(getPendingUntriagedBadgeCount(listBefore.body.appointments)).toBe(1);

      const now = () => new Date("2026-12-23T12:00:00Z");
      const confirmRes = await reviewPendingAppointment(
        { appointmentId: "apt-confirm-custom", decision: "confirm", reviewedBy: "Gleicy Ronha" },
        { supabaseClient: client, now }
      );

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.success).toBe(true);
      expect(confirmRes.body.appointment?.status).toBe("confirmed");
      expect(confirmRes.body.appointment?.confirmedAt).toBe("2026-12-23T12:00:00.000Z");
      expect(confirmRes.body.appointment?.reviewedAt).toBe("2026-12-23T12:00:00.000Z");
      expect(confirmRes.body.appointment?.reviewedBy).toBe("Gleicy Ronha");
      expect(confirmRes.body.whatsappMessage).toContain("Oi Juliana Ribeiro!");
      expect(confirmRes.body.whatsappMessage).toContain("2026-12-28");
      expect(confirmRes.body.whatsappMessage).toContain("14:00");
      expect(confirmRes.body.whatsappLink).toContain("https://wa.me/5511999991111");

      const listAfter = await listPendingConfirmations("pending_confirmation", {
        supabaseClient: client,
      });
      expect(getPendingUntriagedBadgeCount(listAfter.body.appointments)).toBe(0);

      // Fallback para DEFAULT_CONFIRMATION_MESSAGE quando org não tem template customizado
      const { client: clientDefault } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "apt-confirm-default",
            client_name: "Paula Padrão",
            client_phone: "11988882222",
          }),
        ],
      });
      const defaultRes = await reviewPendingAppointment(
        { appointmentId: "apt-confirm-default", decision: "confirm" },
        { supabaseClient: clientDefault }
      );
      expect(defaultRes.status).toBe(200);
      expect(defaultRes.body.whatsappMessage).toBe(
        interpolateMessageTokens(DEFAULT_CONFIRMATION_MESSAGE, {
          cliente: "Paula Padrão",
          servico: "Corte & Tratamento",
          data: defaultRes.body.appointment!.date,
          horario: "10:00",
          valor: "R$ 220,00",
        })
      );
    });

    it.each([
      { label: "with reason", reason: "Agenda fechada para curso externo", expectedReason: "Agenda fechada para curso externo", expectsMotivoText: true },
      { label: "with undefined reason", reason: undefined, expectedReason: undefined, expectsMotivoText: false },
      { label: "with empty reason", reason: "", expectedReason: undefined, expectsMotivoText: false },
      { label: "with whitespace-only reason", reason: "   \n  ", expectedReason: undefined, expectsMotivoText: false },
    ])(
      "declines pending_confirmation ($label), clears badge, builds WhatsApp message, and exposes declined record only to owner phone",
      async ({ reason, expectedReason, expectsMotivoText }) => {
        const ownerPhone = "11977778888";
        const otherPhone = "11911110000";
        const { client } = createInMemorySupabase({
          appointments: [
            makePendingRow({
              id: "apt-decline-case",
              client_name: "Camila Souza",
              client_phone: ownerPhone,
              date: "2026-12-29",
              start_time: "11:00",
              end_time: "12:00",
            }),
          ],
        });

        const res = await reviewPendingAppointment(
          {
            appointmentId: "apt-decline-case",
            decision: "decline",
            declineReason: reason,
          },
          { supabaseClient: client }
        );

        expect(res.status).toBe(200);
        expect(res.body.appointment?.status).toBe("declined");
        expect(res.body.appointment?.declineReason).toBe(expectedReason);
        expect(res.body.appointment?.declinedAt).toBeTruthy();
        expect(res.body.appointment?.reviewedAt).toBeTruthy();
        expect(res.body.whatsappLink).toContain(`wa.me/55${ownerPhone}`);
        if (expectsMotivoText) {
          expect(res.body.whatsappMessage).toContain(`Motivo: ${expectedReason}`);
        } else {
          expect(res.body.whatsappMessage).not.toContain("Motivo:");
        }

        const pendingAfter = await listPendingConfirmations("pending_confirmation", {
          supabaseClient: client,
        });
        expect(getPendingUntriagedBadgeCount(pendingAfter.body.appointments)).toBe(0);

        // Portal da cliente: apenas telefone dono vê o registro recusado e o motivo
        const ownerLookup = await lookupClientPortalRecords("(11) 97777-8888", {
          supabaseClient: client,
        });
        expect(ownerLookup.status).toBe(200);
        expect(ownerLookup.body.appointments).toHaveLength(1);
        expect(ownerLookup.body.appointments[0].status).toBe("declined");
        expect(ownerLookup.body.appointments[0].declineReason).toBe(expectedReason);

        const intruderLookup = await lookupClientPortalRecords(otherPhone, {
          supabaseClient: client,
        });
        expect(intruderLookup.status).toBe(200);
        expect(intruderLookup.body.appointments).toHaveLength(0);
      }
    );
  });

  // --------------------------------------------------------------------------
  // 4. R4: Concorrência, Duplo Envio & Idempotência
  // --------------------------------------------------------------------------
  describe("4. R4 — Concurrency, Double Submission & Idempotency", () => {
    it("Promise.all with multiple concurrent createPublicAppointment on same or overlapping slot allows exactly 1 (200) and rejects rest (409)", async () => {
      const targetDate = makeFutureDate(20);
      const { client, db } = createInMemorySupabase();

      const results = await Promise.all([
        createPublicAppointment(
          {
            clientName: "Cliente A",
            clientPhone: "(11) 91111-1111",
            date: targetDate,
            startTime: "10:00",
            endTime: "11:00",
            totalDurationMin: 60,
            serviceTitle: "Corte",
            price: 200,
          },
          { supabaseClient: client }
        ),
        createPublicAppointment(
          {
            clientName: "Cliente B",
            clientPhone: "(11) 92222-2222",
            date: targetDate,
            startTime: "10:00",
            endTime: "11:00",
            totalDurationMin: 60,
            serviceTitle: "Corte",
            price: 200,
          },
          { supabaseClient: client }
        ),
        createPublicAppointment(
          {
            clientName: "Cliente C",
            clientPhone: "(11) 93333-3333",
            date: targetDate,
            startTime: "10:30",
            endTime: "11:30",
            totalDurationMin: 60,
            serviceTitle: "Hidratação",
            price: 180,
          },
          { supabaseClient: client }
        ),
      ]);

      const successes = results.filter((r) => r.status === 200);
      const conflicts = results.filter((r) => r.status === 409);
      expect(successes).toHaveLength(1);
      expect(conflicts).toHaveLength(2);
      expect(db.appointments).toHaveLength(1);
    });

    it("Promise.all with concurrent [confirm, decline], [confirm, confirm], and [decline, decline] allows exactly 1 (200) and returns 409 for the other", async () => {
      const cases: Array<["confirm" | "decline", "confirm" | "decline"]> = [
        ["confirm", "decline"],
        ["confirm", "confirm"],
        ["decline", "decline"],
      ];

      for (const [d1, d2] of cases) {
        const aptId = `apt-race-${d1}-${d2}`;
        const { client } = createInMemorySupabase({
          appointments: [makePendingRow({ id: aptId })],
        });

        const [r1, r2] = await Promise.all([
          reviewPendingAppointment({ appointmentId: aptId, decision: d1 }, { supabaseClient: client }),
          reviewPendingAppointment({ appointmentId: aptId, decision: d2 }, { supabaseClient: client }),
        ]);

        const statuses = [r1.status, r2.status].sort();
        expect(statuses).toEqual([200, 409]);
      }
    });

    it("handles same-client double submission idempotently (200 reusing existing) while rejecting different service/endTime at same slot (409)", async () => {
      const targetDate = makeFutureDate(21);
      const { client, db } = createInMemorySupabase();

      const first = await createPublicAppointment(
        {
          clientName: "Larissa Duplo Clique",
          clientPhone: "(11) 98932-6427",
          date: targetDate,
          startTime: "14:00",
          endTime: "15:00",
          totalDurationMin: 60,
          serviceId: DEFAULT_SERVICE_ID,
          serviceTitle: "Corte Cachos",
          price: 200,
        },
        { supabaseClient: client }
      );
      expect(first.status).toBe(200);
      const createdId = first.body.appointment!.id;

      // Mesmo cliente, mesmo slot, mesmo serviço/endTime -> idempotente 200 sem duplicar
      const retry = await createPublicAppointment(
        {
          clientName: "Larissa Duplo Clique",
          clientPhone: "+55 11 98932-6427",
          date: targetDate,
          startTime: "14:00",
          endTime: "15:00",
          totalDurationMin: 60,
          serviceId: DEFAULT_SERVICE_ID,
          serviceTitle: "Corte Cachos",
          price: 200,
        },
        { supabaseClient: client }
      );
      expect(retry.status).toBe(200);
      expect(retry.body.appointment?.id).toBe(createdId);
      expect(db.appointments).toHaveLength(1);

      // Mesmo cliente, mesmo horário, serviço/endTime diferente -> 409
      const differentService = await createPublicAppointment(
        {
          clientName: "Larissa Duplo Clique",
          clientPhone: "(11) 98932-6427",
          date: targetDate,
          startTime: "14:00",
          endTime: "16:00",
          totalDurationMin: 120,
          serviceId: "22222222-2222-4222-8222-222222222299",
          serviceTitle: "Alisamento Completo",
          price: 450,
        },
        { supabaseClient: client }
      );
      expect(differentService.status).toBe(409);
      expect(db.appointments).toHaveLength(1);
    });
  });

  // --------------------------------------------------------------------------
  // 5. R4: Transições Inválidas de Status
  // --------------------------------------------------------------------------
  describe("5. R4 — Invalid Status Transitions", () => {
    const nonPendingStatuses: AppointmentStatus[] = [
      "confirmed",
      "declined",
      "cancelled",
      "completed",
      "in_service",
      "uncommitted_quote",
      "pending_proposal",
      "proposal_sent",
      "pending_triage",
    ];

    it.each(nonPendingStatuses)(
      "rejects confirm and decline on '%s' with 409 without mutating the record",
      async (initialStatus) => {
        const aptId = `apt-status-${initialStatus}`;
        const { client, db } = createInMemorySupabase({
          appointments: [
            makePendingRow({
              id: aptId,
              status: initialStatus,
              notes: "Intacto",
            }),
          ],
        });

        const confirmAttempt = await reviewPendingAppointment(
          { appointmentId: aptId, decision: "confirm" },
          { supabaseClient: client }
        );
        expect(confirmAttempt.status).toBe(409);
        expect(db.appointments[0].status).toBe(initialStatus);

        const declineAttempt = await reviewPendingAppointment(
          { appointmentId: aptId, decision: "decline", declineReason: "Teste" },
          { supabaseClient: client }
        );
        expect(declineAttempt.status).toBe(409);
        expect(db.appointments[0].status).toBe(initialStatus);
        expect(db.appointments[0].notes).toBe("Intacto");
      }
    );
  });

  // --------------------------------------------------------------------------
  // 6. R4: Invariantes Cross-Feature com cancellation_requests
  // --------------------------------------------------------------------------
  describe("6. R4 — Cross-Feature Invariants with cancellation_requests", () => {
    it("allows cancellation request on pending_confirmation, frees slot on approval, and blocks subsequent confirm/decline with 409", async () => {
      const targetDate = makeFutureDate(22);
      const now = () => new Date(2026, 11, 22, 10, 0, 0);
      const { client, db } = createInMemorySupabase({
        salon_clients: [
          { id: "cli-1", name: "Bruna", phone: "11988887777", password_hash: "123456" },
        ],
        appointments: [
          makePendingRow({
            id: "apt-cancel-pending",
            client_name: "Bruna",
            client_phone: "11988887777",
            date: targetDate,
            start_time: "10:00",
            end_time: "11:00",
          }),
        ],
      });

      const reqRes = await createClientCancellationRequest(
        {
          phone: "(11) 98888-7777",
          password: "123456",
          appointmentId: "apt-cancel-pending",
          reason: "Preciso remarcar para semana seguinte",
        },
        { supabaseClient: client, now }
      );
      expect(reqRes.status).toBe(201);

      const approveRes = await reviewCancellationRequest(
        { requestId: reqRes.body.request!.id, decision: "approved" },
        { supabaseClient: client }
      );
      expect(approveRes.status).toBe(200);
      expect(db.appointments[0].status).toBe("cancelled");

      // Horário liberado para novo agendamento
      const rebook = await createPublicAppointment(
        {
          clientName: "Outra Pessoa",
          clientPhone: "(11) 97777-6666",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte & Tratamento",
          price: 220,
        },
        { supabaseClient: client }
      );
      expect(rebook.status).toBe(200);

      // Confirmar ou recusar o agendamento já cancelado retorna 409
      expect(
        (
          await reviewPendingAppointment(
            { appointmentId: "apt-cancel-pending", decision: "confirm" },
            { supabaseClient: client }
          )
        ).status
      ).toBe(409);
      expect(
        (
          await reviewPendingAppointment(
            { appointmentId: "apt-cancel-pending", decision: "decline" },
            { supabaseClient: client }
          )
        ).status
      ).toBe(409);
    });

    it("blocks client cancellation request on declined appointment (409)", async () => {
      const { client } = createInMemorySupabase({
        salon_clients: [
          { id: "cli-1", name: "Bruna", phone: "11988887777", password_hash: "123456" },
        ],
        appointments: [
          makePendingRow({
            id: "apt-declined-nocancel",
            client_name: "Bruna",
            client_phone: "11988887777",
            status: "declined",
            date: makeFutureDate(20),
          }),
        ],
      });

      const res = await createClientCancellationRequest(
        {
          phone: "11988887777",
          password: "123456",
          appointmentId: "apt-declined-nocancel",
          reason: "Quero cancelar",
        },
        { supabaseClient: client }
      );
      expect(res.status).toBe(409);
    });

    it("declining pending_confirmation auto-rejects pending cancellation_requests; confirming while pending cancellation exists returns 409; stale cancellation approval on declined returns 409", async () => {
      // Caso A: Confirmar enquanto existe cancellation_request pendente -> 409; Recusar -> auto-rejeita pedido
      const { client, db } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "apt-cross-1",
            client_name: "Diana",
            client_phone: "11977775555",
          }),
        ],
        cancellation_requests: [
          {
            id: "cr-cross-1",
            org_id: DEFAULT_ORG_ID,
            appointment_id: "apt-cross-1",
            client_name: "Diana",
            client_phone: "11977775555",
            reason: "Não vou poder ir",
            status: "pending",
          },
        ],
      });

      const confirmBlocked = await reviewPendingAppointment(
        { appointmentId: "apt-cross-1", decision: "confirm" },
        { supabaseClient: client }
      );
      expect(confirmBlocked.status).toBe(409);
      expect(db.appointments[0].status).toBe("pending_confirmation");

      const declineOk = await reviewPendingAppointment(
        { appointmentId: "apt-cross-1", decision: "decline", declineReason: "Sem vaga" },
        { supabaseClient: client }
      );
      expect(declineOk.status).toBe(200);
      expect(db.appointments[0].status).toBe("declined");
      expect(db.cancellation_requests[0].status).toBe("rejected");

      // Caso B: Pedido obsoleto tentando aprovar cancelamento quando agendamento já foi declined -> 409 sem sobrescrever declined
      const { client: clientStale, db: dbStale } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "apt-already-declined",
            status: "declined",
          }),
        ],
        cancellation_requests: [
          {
            id: "cr-stale-1",
            org_id: DEFAULT_ORG_ID,
            appointment_id: "apt-already-declined",
            client_name: "Ana Clara",
            client_phone: "11988887777",
            reason: "Imprevisto",
            status: "pending",
          },
        ],
      });

      const staleApprove = await reviewCancellationRequest(
        { requestId: "cr-stale-1", decision: "approved" },
        { supabaseClient: clientStale }
      );
      expect(staleApprove.status).toBe(409);
      expect(dbStale.appointments[0].status).toBe("declined");

      // Caso C: Mesmas invariantes no modo local (SalonStore)
      SalonStore.saveAppointment({
        id: "apt-local-cross",
        orgId: DEFAULT_ORG_ID,
        professionalId: DEFAULT_GLEICY_ID,
        professionalName: "Gleicy Ronha",
        serviceTitle: "Corte",
        clientName: "Local",
        clientPhone: "11966664444",
        date: makeFutureDate(10),
        startTime: "10:00",
        endTime: "11:00",
        totalDurationMin: 60,
        status: "pending_confirmation",
        price: 200,
        createdAt: new Date().toISOString(),
      });
      SalonStore.createCancellationRequest({
        orgId: DEFAULT_ORG_ID,
        appointmentId: "apt-local-cross",
        clientName: "Local",
        clientPhone: "11966664444",
        reason: "Cancelamento local",
        status: "pending",
      });

      const localConfirmBlocked = await reviewPendingAppointment(
        { appointmentId: "apt-local-cross", decision: "confirm" },
        { supabaseClient: null }
      );
      expect(localConfirmBlocked.status).toBe(409);

      const localDeclineOk = await reviewPendingAppointment(
        { appointmentId: "apt-local-cross", decision: "decline" },
        { supabaseClient: null }
      );
      expect(localDeclineOk.status).toBe(200);
      expect(SalonStore.getCancellationRequests("pending")).toHaveLength(0);
      expect(SalonStore.getCancellationRequests("rejected")).toHaveLength(1);
    });
  });

  // --------------------------------------------------------------------------
  // 7. Segurança Staff, Validação de Entrada, Cron & Proteção contra Overwrite
  // --------------------------------------------------------------------------
  describe("7. Staff Auth, Input Validation, Cron Notifications & Declined Overwrite Guard", () => {
    it("requireStaffAuth and /api/dashboard/* route handlers reject missing token (401) and role=client (403), allow valid staff (200)", async () => {
      const { client } = createInMemorySupabase({
        profiles: [
          { id: "staff-id", name: "Gleicy Ronha", email: "gleicy@salon.com", role: "salon_owner", is_active: true },
          { id: "client-id", name: "Cliente", email: "cli@salon.com", role: "client", is_active: true },
        ],
        usersByToken: {
          "valid-staff-token": { id: "staff-id", email: "gleicy@salon.com" },
          "valid-client-token": { id: "client-id", email: "cli@salon.com" },
        },
        appointments: [
          makePendingRow({ id: "apt-auth-1" }),
          makePendingRow({ id: "apt-auth-2", start_time: "12:00", end_time: "13:00" }),
        ],
        cancellation_requests: [
          {
            id: "cr-auth-1",
            org_id: DEFAULT_ORG_ID,
            appointment_id: "apt-auth-2",
            client_name: "Ana Clara",
            client_phone: "11988887777",
            reason: "Teste",
            status: "pending",
          },
        ],
      });

      // Unit check on requireStaffAuth
      expect(
        (await requireStaffAuth({ headers: new Headers() }, { supabaseClient: client })).authorized
      ).toBe(false);
      expect(
        await requireStaffAuth(
          { headers: new Headers({ Authorization: "Bearer bad-token" }) },
          { supabaseClient: client }
        )
      ).toMatchObject({ authorized: false, status: 401 });
      expect(
        await requireStaffAuth(
          { headers: new Headers({ Authorization: "Bearer valid-client-token" }) },
          { supabaseClient: client }
        )
      ).toMatchObject({ authorized: false, status: 403 });
      expect(
        await requireStaffAuth(
          { headers: new Headers({ Authorization: "Bearer valid-staff-token" }) },
          { supabaseClient: client }
        )
      ).toMatchObject({ authorized: true, role: "salon_owner" });

      // Route handlers check
      mockServerState.isConfigured = true;
      mockServerState.supabaseClient = client;

      const confUnauth = await confirmationsGet(
        new NextRequest("http://localhost:3000/api/dashboard/appointments/confirmations")
      );
      expect(confUnauth.status).toBe(401);

      const confClient = await confirmationsPatch(
        new NextRequest("http://localhost:3000/api/dashboard/appointments/confirmations", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer valid-client-token",
          },
          body: JSON.stringify({ appointmentId: "apt-auth-1", decision: "confirm" }),
        })
      );
      expect(confClient.status).toBe(403);

      const cancClient = await cancellationsGet(
        new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
          headers: { Authorization: "Bearer valid-client-token" },
        })
      );
      expect(cancClient.status).toBe(403);

      const cancUnauth = await cancellationsPatch(
        new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ requestId: "cr-auth-1", decision: "rejected" }),
        })
      );
      expect(cancUnauth.status).toBe(401);

      const confStaffGet = await confirmationsGet(
        new NextRequest("http://localhost:3000/api/dashboard/appointments/confirmations", {
          headers: { Authorization: "Bearer valid-staff-token" },
        })
      );
      expect(confStaffGet.status).toBe(200);
      expect((await confStaffGet.json()).appointments).toHaveLength(2);

      const cancStaffGet = await cancellationsGet(
        new NextRequest("http://localhost:3000/api/dashboard/cancellations", {
          headers: { Authorization: "Bearer valid-staff-token" },
        })
      );
      expect(cancStaffGet.status).toBe(200);
      expect((await cancStaffGet.json()).requests).toHaveLength(1);

      const confStaffPatch = await confirmationsPatch(
        new NextRequest("http://localhost:3000/api/dashboard/appointments/confirmations", {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer valid-staff-token",
          },
          body: JSON.stringify({ appointmentId: "apt-auth-1", decision: "confirm" }),
        })
      );
      expect(confStaffPatch.status).toBe(200);
    });

    it.each([
      { label: "non-existent calendar date 2026-02-30", patch: { date: "2026-02-30" } },
      { label: "invalid date string", patch: { date: "invalid" } },
      { label: "invalid startTime format", patch: { startTime: "25:00" } },
      { label: "invalid endTime format", patch: { endTime: "9:00" } },
      { label: "endTime equal to startTime", patch: { startTime: "10:00", endTime: "10:00" } },
      { label: "endTime earlier than startTime", patch: { startTime: "11:00", endTime: "10:00" } },
      { label: "totalDurationMin <= 0", patch: { totalDurationMin: 0 } },
      { label: "negative price", patch: { price: -10 } },
      {
        label: "malformed stepBlocks (end <= start)",
        patch: {
          stepBlocks: [
            {
              id: "b1",
              stepId: "s1",
              stepTitle: "Invalido",
              type: "active" as const,
              startTime: "10:30",
              endTime: "10:00",
              durationMin: 30,
              isParallelSlotAllowed: false,
            },
          ],
        },
      },
      {
        label: "malformed stepBlocks (invalid type)",
        patch: {
          stepBlocks: [
            {
              id: "b1",
              stepId: "s1",
              stepTitle: "Invalido",
              type: "unknown" as any,
              startTime: "10:00",
              endTime: "11:00",
              durationMin: 60,
              isParallelSlotAllowed: false,
            },
          ],
        },
      },
    ])("createPublicAppointment rejects $label with 400", async ({ patch }) => {
      const { client } = createInMemorySupabase();
      const basePayload: Partial<Appointment> = {
        clientName: "Teste Validação",
        clientPhone: "(11) 98888-7777",
        date: makeFutureDate(12),
        startTime: "10:00",
        endTime: "11:00",
        totalDurationMin: 60,
        serviceTitle: "Corte",
        price: 200,
        ...patch,
      };

      const res = await createPublicAppointment(basePayload, { supabaseClient: client });
      expect(res.status).toBe(400);
    });

    it("/api/cron/notifications sends 24h reminders only for confirmed appointments, skipping pending_confirmation and declined", async () => {
      const in24h = new Date(Date.now() + 24 * 60 * 60 * 1000);
      const dateStr = `${in24h.getFullYear()}-${String(in24h.getMonth() + 1).padStart(2, "0")}-${String(in24h.getDate()).padStart(2, "0")}`;
      const timeStr = `${String(in24h.getHours()).padStart(2, "0")}:${String(in24h.getMinutes()).padStart(2, "0")}`;

      const { client } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "apt-cron-pending",
            status: "pending_confirmation",
            date: dateStr,
            start_time: timeStr,
            client_phone: "11911112222",
          }),
          makePendingRow({
            id: "apt-cron-declined",
            status: "declined",
            date: dateStr,
            start_time: timeStr,
            client_phone: "11922223333",
          }),
          makePendingRow({
            id: "apt-cron-confirmed",
            status: "confirmed",
            date: dateStr,
            start_time: timeStr,
            client_phone: "11933334444",
          }),
        ],
      });

      mockServerState.isConfigured = true;
      mockServerState.supabaseClient = client;

      vi.spyOn(EvolutionWhatsAppService, "getConnectionState").mockResolvedValue({
        instanceName: "gleicy-salon",
        state: "open",
      });
      const reminderSpy = vi
        .spyOn(WhatsAppEventEngine, "send24hAppointmentReminder")
        .mockResolvedValue({ success: true });

      const res = await cronNotificationsGet(
        new NextRequest("http://localhost:3000/api/cron/notifications")
      );
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.remindersSent).toEqual(["apt-cron-confirmed"]);
      expect(reminderSpy).toHaveBeenCalledTimes(1);
      expect(reminderSpy.mock.calls[0][0].id).toBe("apt-cron-confirmed");
    });

    it("SupabaseDataService.saveAppointment and approvePublicProposal do not overwrite declined appointments", async () => {
      const targetDate = "2026-12-28";
      const propId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const { client, db } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "11111111-1111-4111-8111-111111111999",
            client_name: "Fernanda Recusada",
            client_phone: "11988887777",
            date: targetDate,
            start_time: "10:00",
            end_time: "11:00",
            status: "declined",
            decline_reason: "Horário indisponível",
          }),
        ],
        proposals: [
          {
            id: propId,
            org_id: DEFAULT_ORG_ID,
            professional_id: DEFAULT_GLEICY_ID,
            client_name: "Fernanda Recusada",
            client_phone: "11988887777",
            title: "Proposta Nova",
            items: [{ id: "i1", serviceTitle: "Mechas", originalPrice: 500, durationMin: 60 }],
            total_original: 500,
            total_with_discount: 450,
            pix_discount_percent: 5,
            pix_total: 427.5,
            status: "sent",
            created_at: "2026-12-20T10:00:00Z",
          },
        ],
      });

      // 1. approvePublicProposal não sobrescreve a linha declined existente
      const propApprove = await approvePublicProposal(
        propId,
        { chosenDate: targetDate, chosenTime: "10:00" },
        { supabaseClient: client }
      );
      expect(propApprove.status).toBe(200);
      expect(db.appointments[0].status).toBe("declined");
      expect(db.appointments[0].decline_reason).toBe("Horário indisponível");
      expect(db.appointments).toHaveLength(2);
      expect(db.appointments[1].status).toBe("confirmed");

      // 2. SupabaseDataService.saveAppointment também não sobrescreve a linha declined existente
      const { client: saveClient, db: saveDb } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "11111111-1111-4111-8111-111111111998",
            client_name: "Fernanda Recusada",
            client_phone: "11988887777",
            date: targetDate,
            start_time: "10:00",
            end_time: "11:00",
            status: "declined",
            decline_reason: "Horário indisponível",
          }),
        ],
      });

      vi.resetModules();
      vi.doMock("@/lib/supabase/client", () => ({
        isSupabaseConfigured: true,
        supabase: saveClient,
      }));
      const { SupabaseDataService: MockedDataService } = await import("@/lib/supabase/api");

      await MockedDataService.saveAppointment({
        id: "apt-non-uuid-new",
        orgId: DEFAULT_ORG_ID,
        professionalId: DEFAULT_GLEICY_ID,
        professionalName: "Gleicy Ronha",
        serviceId: DEFAULT_SERVICE_ID,
        serviceTitle: "Novo Corte",
        clientName: "Fernanda Recusada",
        clientPhone: "11988887777",
        date: targetDate,
        startTime: "10:00",
        endTime: "11:00",
        totalDurationMin: 60,
        status: "confirmed",
        price: 200,
        createdAt: new Date().toISOString(),
      });

      expect(saveDb.appointments[0].status).toBe("declined");
      expect(saveDb.appointments[0].decline_reason).toBe("Horário indisponível");
      expect(saveDb.appointments).toHaveLength(2);
      expect(saveDb.appointments[1].status).toBe("confirmed");

      vi.doUnmock("@/lib/supabase/client");
    });
  });

  // --------------------------------------------------------------------------
  // 8. Gate 2 Regression Hardening (F2-F8 & RPC Atomic Contract)
  // --------------------------------------------------------------------------
  describe("8. Gate 2 Regression Hardening (F2-F8 & RPC)", () => {
    it("F2: ignores client-supplied apt.id so an existing confirmed appointment cannot be overwritten (409 on overlap, fresh UUID on free slot)", async () => {
      const targetDate = makeFutureDate(24);
      const existingConfirmedId = "99999999-9999-4999-8999-999999999901";
      const { client, db } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: existingConfirmedId,
            client_name: "Cliente Original Confirmada",
            client_phone: "11988880001",
            date: targetDate,
            start_time: "10:00",
            end_time: "11:00",
            status: "confirmed",
          }),
        ],
      });

      // Tentativa de sobrescrever o agendamento confirmado no mesmo horário usando seu UUID -> 409 e registro intacto
      const conflictAttempt = await createPublicAppointment(
        {
          id: existingConfirmedId,
          clientName: "Atacante",
          clientPhone: "(11) 97777-0002",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 100,
        },
        { supabaseClient: client }
      );
      expect(conflictAttempt.status).toBe(409);
      expect(db.appointments).toHaveLength(1);
      expect(db.appointments[0].status).toBe("confirmed");
      expect(db.appointments[0].client_name).toBe("Cliente Original Confirmada");

      // Mesmo enviando o UUID existente em um horário livre, gera novo UUID sem sobrescrever o confirmado
      const freeSlotAttempt = await createPublicAppointment(
        {
          id: existingConfirmedId,
          clientName: "Cliente Horário Livre",
          clientPhone: "(11) 97777-0003",
          date: targetDate,
          startTime: "15:00",
          endTime: "16:00",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 200,
        },
        { supabaseClient: client }
      );
      expect(freeSlotAttempt.status).toBe(200);
      expect(freeSlotAttempt.body.appointment?.id).not.toBe(existingConfirmedId);
      expect(freeSlotAttempt.body.appointment?.status).toBe("pending_confirmation");
      expect(db.appointments).toHaveLength(2);
      expect(db.appointments[0].status).toBe("confirmed");
      expect(db.appointments[0].client_name).toBe("Cliente Original Confirmada");
    });

    it("F3: rejects pause-only or out-of-range stepBlocks with 400 and ensures hasAppointmentSlotConflict falls back to [startTime, endTime]", async () => {
      const targetDate = makeFutureDate(25);
      const { client } = createInMemorySupabase({
        appointments: [
          makePendingRow({
            id: "11111111-1111-4111-8111-111111111301",
            date: targetDate,
            start_time: "10:00",
            end_time: "11:00",
            status: "pending_confirmation",
          }),
        ],
      });

      // Apenas pause -> 400
      const pauseOnly = await createPublicAppointment(
        {
          clientName: "Bypass Pause",
          clientPhone: "(11) 96666-1111",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 200,
          stepBlocks: [
            {
              id: "p1",
              stepId: "s1",
              stepTitle: "Somente Pausa",
              type: "pause",
              startTime: "10:00",
              endTime: "11:00",
              durationMin: 60,
              isParallelSlotAllowed: true,
            },
          ],
        },
        { supabaseClient: client }
      );
      expect(pauseOnly.status).toBe(400);

      // Bloco ativo fora de [startTime, endTime] -> 400
      const outOfRange = await createPublicAppointment(
        {
          clientName: "Bypass OutOfRange",
          clientPhone: "(11) 96666-2222",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 200,
          stepBlocks: [
            {
              id: "a1",
              stepId: "s1",
              stepTitle: "Ativo Fora",
              type: "active",
              startTime: "14:00",
              endTime: "15:00",
              durationMin: 60,
              isParallelSlotAllowed: false,
            },
          ],
        },
        { supabaseClient: client }
      );
      expect(outOfRange.status).toBe(400);

      // Engine fallback: se stepBlocks não tiver blocos ativos válidos dentro do intervalo, usa [startTime, endTime]
      const conflict = hasAppointmentSlotConflict(
        {
          professionalId: DEFAULT_GLEICY_ID,
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          stepBlocks: [
            {
              id: "p-only",
              stepId: "s1",
              stepTitle: "Pausa",
              type: "pause",
              startTime: "10:00",
              endTime: "11:00",
              durationMin: 60,
              isParallelSlotAllowed: true,
            },
          ],
        },
        [
          {
            id: "apt-existing-1",
            orgId: DEFAULT_ORG_ID,
            professionalId: DEFAULT_GLEICY_ID,
            professionalName: "Gleicy Ronha",
            serviceTitle: "Corte",
            clientName: "Cliente",
            clientPhone: "11988887777",
            date: targetDate,
            startTime: "10:00",
            endTime: "11:00",
            totalDurationMin: 60,
            status: "pending_confirmation",
            price: 200,
            createdAt: "2026-12-20T10:00:00Z",
          },
        ]
      );
      expect(conflict.hasConflict).toBe(true);
    });

    it("F4: serializes cross-feature async races (15ms latency) so declined appointments never leave orphaned pending cancellation_requests", async () => {
      const targetDate = makeFutureDate(26);
      const now = () => new Date(2026, 11, 22, 10, 0, 0);

      // Caso 1: Promise.all([decline, approve cancellation]) com 15ms de latência
      const aptId1 = "11111111-1111-4111-8111-111111111401";
      const reqId1 = "cr-race-1";
      const { client: c1, db: db1 } = createInMemorySupabase({
        asyncDelayMs: 15,
        appointments: [
          makePendingRow({
            id: aptId1,
            date: targetDate,
            client_phone: "11988887777",
            status: "pending_confirmation",
          }),
        ],
        cancellation_requests: [
          {
            id: reqId1,
            org_id: DEFAULT_ORG_ID,
            appointment_id: aptId1,
            client_name: "Ana Clara",
            client_phone: "11988887777",
            reason: "Imprevisto",
            status: "pending",
          },
        ],
      });

      const [declineRes1, approveRes1] = await Promise.all([
        reviewPendingAppointment({ appointmentId: aptId1, decision: "decline" }, { supabaseClient: c1 }),
        reviewCancellationRequest({ requestId: reqId1, decision: "approved" }, { supabaseClient: c1 }),
      ]);
      expect(declineRes1.status).toBe(200);
      expect(approveRes1.status).toBe(409);
      expect(db1.appointments[0].status).toBe("declined");
      expect(db1.cancellation_requests.filter((r) => r.status === "pending")).toHaveLength(0);

      // Caso 2: Promise.all([decline, createClientCancellationRequest]) com 15ms de latência
      const aptId2 = "11111111-1111-4111-8111-111111111402";
      const { client: c2, db: db2 } = createInMemorySupabase({
        asyncDelayMs: 15,
        salon_clients: [
          { id: "cli-race", name: "Ana Clara", phone: "11988887777", password_hash: "123456" },
        ],
        appointments: [
          makePendingRow({
            id: aptId2,
            date: targetDate,
            client_phone: "11988887777",
            status: "pending_confirmation",
          }),
        ],
      });

      const [declineRes2, createCancelRes2] = await Promise.all([
        reviewPendingAppointment({ appointmentId: aptId2, decision: "decline" }, { supabaseClient: c2 }),
        createClientCancellationRequest(
          {
            phone: "11988887777",
            password: "123456",
            appointmentId: aptId2,
            reason: "Quero cancelar durante a recusa",
          },
          { supabaseClient: c2, now }
        ),
      ]);
      expect(declineRes2.status).toBe(200);
      expect(createCancelRes2.status).toBe(409);
      expect(db2.appointments[0].status).toBe("declined");
      expect(db2.cancellation_requests.filter((r) => r.status === "pending")).toHaveLength(0);
    });

    it("F5: differentiates distinct non-UUID serviceIds at same slot (409) while preserving idempotency when omitting serviceTitle and serviceId (200)", async () => {
      const targetDate = makeFutureDate(27);
      const { client, db } = createInMemorySupabase();

      // 1. Omissão de serviceTitle e serviceId duas vezes -> idempotente 200
      const omitted1 = await createPublicAppointment(
        {
          clientName: "Cliente Sem Título",
          clientPhone: "(11) 95555-7777",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          price: 180,
        },
        { supabaseClient: client }
      );
      expect(omitted1.status).toBe(200);

      const omitted2 = await createPublicAppointment(
        {
          clientName: "Cliente Sem Título",
          clientPhone: "11955557777",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          price: 180,
        },
        { supabaseClient: client }
      );
      expect(omitted2.status).toBe(200);
      expect(omitted2.body.appointment?.id).toBe(omitted1.body.appointment?.id);
      expect(db.appointments).toHaveLength(1);

      // 2. Non-UUID serviceIds distintos no mesmo horário -> 409 (não retorna falso 200)
      const nonUuid1 = await createPublicAppointment(
        {
          clientName: "Cliente Serviços",
          clientPhone: "(11) 94444-8888",
          date: targetDate,
          startTime: "13:00",
          endTime: "14:00",
          totalDurationMin: 60,
          serviceId: "srv-corte",
          serviceTitle: "Corte Cachos",
          price: 200,
        },
        { supabaseClient: client }
      );
      expect(nonUuid1.status).toBe(200);

      const nonUuid2 = await createPublicAppointment(
        {
          clientName: "Cliente Serviços",
          clientPhone: "(11) 94444-8888",
          date: targetDate,
          startTime: "13:00",
          endTime: "14:00",
          totalDurationMin: 60,
          serviceId: "srv-escova",
          serviceTitle: "Escova Modelada",
          price: 150,
        },
        { supabaseClient: client }
      );
      expect(nonUuid2.status).toBe(409);
      expect(db.appointments).toHaveLength(2);
    });

    it.each([
      { label: "non-string clientName", patch: { clientName: 12345 as any } },
      { label: "non-string clientPhone", patch: { clientPhone: 12345 as any } },
      { label: "non-string serviceTitle", patch: { serviceTitle: 123 as any } },
      { label: "float totalDurationMin (45.7)", patch: { totalDurationMin: 45.7 } },
    ])("F6 & F8: createPublicAppointment cleanly rejects $label with 400", async ({ patch }) => {
      const { client } = createInMemorySupabase();
      const res = await createPublicAppointment(
        {
          clientName: "Teste Tipos",
          clientPhone: "(11) 98888-7777",
          date: makeFutureDate(28),
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte",
          price: 200,
          ...patch,
        },
        { supabaseClient: client }
      );
      expect(res.status).toBe(400);
    });

    it("RPC create_public_appointment_atomic: verifies parameter marshaling, 200, 409 SLOT_CONFLICT, 400 INVALID_STEP_BLOCKS, PGRST202 fallback, and 500 error", async () => {
      const targetDate = makeFutureDate(29);
      const seenParams: Array<{ fnName: string; params: Record<string, any> }> = [];

      // 1. Marshaling exato + sucesso 200
      const { client: okClient } = createInMemorySupabase({
        rpcHandler: (fnName, params) => {
          seenParams.push({ fnName, params });
          return {
            data: {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-111111111111",
              org_id: params.p_org_id,
              professional_id: params.p_professional_id,
              service_id: params.p_service_id,
              service_title: params.p_service_title,
              client_name: params.p_client_name,
              client_phone: params.p_client_phone,
              date: params.p_date,
              start_time: params.p_start_time,
              end_time: params.p_end_time,
              total_duration_min: params.p_total_duration_min,
              status: "pending_confirmation",
              price: params.p_price,
              is_uncommitted_quote: false,
              step_blocks: params.p_step_blocks,
              created_at: "2026-12-23T15:00:00Z",
            },
            error: null,
          };
        },
      });

      const okRes = await createPublicAppointment(
        {
          id: "99999999-9999-4999-8999-999999999999",
          clientName: "RPC Sucesso",
          clientPhone: "(11) 98888-7777",
          date: targetDate,
          startTime: "10:00",
          endTime: "11:00",
          totalDurationMin: 60,
          serviceTitle: "Corte RPC",
          price: 210,
          status: "confirmed" as AppointmentStatus,
        },
        { supabaseClient: okClient }
      );
      expect(okRes.status).toBe(200);
      expect(okRes.body.appointment?.status).toBe("pending_confirmation");
      expect(seenParams).toHaveLength(1);
      expect(seenParams[0].fnName).toBe("create_public_appointment_atomic");
      expect(seenParams[0].params).toMatchObject({
        p_id: null,
        p_is_uncommitted_quote: false,
        p_org_id: DEFAULT_ORG_ID,
        p_professional_id: DEFAULT_GLEICY_ID,
        p_service_id: DEFAULT_SERVICE_ID,
        p_service_title: "Corte RPC",
        p_client_name: "RPC Sucesso",
        p_client_phone: "11988887777",
        p_date: targetDate,
        p_start_time: "10:00",
        p_end_time: "11:00",
        p_total_duration_min: 60,
        p_price: 210,
      });

      // 2. SLOT_CONFLICT -> 409
      const { client: conflictClient } = createInMemorySupabase({
        rpcHandler: () => ({ data: null, error: { message: "SLOT_CONFLICT" } }),
      });
      expect(
        (
          await createPublicAppointment(
            {
              clientName: "RPC Conflito",
              clientPhone: "(11) 98888-7777",
              date: targetDate,
              startTime: "10:00",
              endTime: "11:00",
              totalDurationMin: 60,
              price: 200,
            },
            { supabaseClient: conflictClient }
          )
        ).status
      ).toBe(409);

      // 3. INVALID_STEP_BLOCKS -> 400
      const { client: badBlocksClient } = createInMemorySupabase({
        rpcHandler: () => ({ data: null, error: { message: "INVALID_STEP_BLOCKS" } }),
      });
      expect(
        (
          await createPublicAppointment(
            {
              clientName: "RPC Bad Blocks",
              clientPhone: "(11) 98888-7777",
              date: targetDate,
              startTime: "10:00",
              endTime: "11:00",
              totalDurationMin: 60,
              price: 200,
            },
            { supabaseClient: badBlocksClient }
          )
        ).status
      ).toBe(400);

      // 4. PGRST202 missing RPC -> fallback para mutex + conflict check JS
      const { client: fallbackClient, db: fallbackDb } = createInMemorySupabase({
        rpcHandler: () => ({
          data: null,
          error: { code: "PGRST202", message: "Could not find the function" },
        }),
      });
      const fb1 = await createPublicAppointment(
        {
          clientName: "Fallback 1",
          clientPhone: "(11) 91111-2222",
          date: targetDate,
          startTime: "11:00",
          endTime: "12:00",
          totalDurationMin: 60,
          price: 200,
        },
        { supabaseClient: fallbackClient }
      );
      expect(fb1.status).toBe(200);
      expect(fallbackDb.appointments).toHaveLength(1);

      const fb2 = await createPublicAppointment(
        {
          clientName: "Fallback 2",
          clientPhone: "(11) 93333-4444",
          date: targetDate,
          startTime: "11:00",
          endTime: "12:00",
          totalDurationMin: 60,
          price: 200,
        },
        { supabaseClient: fallbackClient }
      );
      expect(fb2.status).toBe(409);

      // 5. Erro inesperado de RPC -> 500
      const { client: errClient } = createInMemorySupabase({
        rpcHandler: () => ({ data: null, error: { code: "XX000", message: "db failure" } }),
      });
      expect(
        (
          await createPublicAppointment(
            {
              clientName: "RPC 500",
              clientPhone: "(11) 98888-7777",
              date: targetDate,
              startTime: "12:00",
              endTime: "13:00",
              totalDurationMin: 60,
              price: 200,
            },
            { supabaseClient: errClient }
          )
        ).status
      ).toBe(500);
    });
  });
});
