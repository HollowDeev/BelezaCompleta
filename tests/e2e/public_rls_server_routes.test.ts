import { describe, it, expect } from "vitest";
import {
  getPublicBusySlots,
  getPublicProposalById,
  recordPublicProposalFirstView,
  approvePublicProposal,
  createPublicAppointment,
  createPublicTriageSubmission,
  createPublicPreReservation,
  handlePublicClientAuth,
} from "@/lib/publicServerActions";

function createInMemorySupabase(seed?: {
  appointments?: Record<string, any>[];
  proposals?: Record<string, any>[];
  triage_submissions?: Record<string, any>[];
  pre_reservations?: Record<string, any>[];
  salon_clients?: Record<string, any>[];
  services?: Record<string, any>[];
}) {
  const db: Record<string, Record<string, any>[]> = {
    appointments: [...(seed?.appointments || [])],
    proposals: [...(seed?.proposals || [])],
    triage_submissions: [...(seed?.triage_submissions || [])],
    pre_reservations: [...(seed?.pre_reservations || [])],
    salon_clients: [...(seed?.salon_clients || [])],
    services: [...(seed?.services || [])],
  };

  let idCounter = 1;

  const client = {
    from(table: string) {
      let mode: "select" | "insert" | "upsert" | "update" = "select";
      let payload: any = null;
      let conflictCol: string | null = null;
      const eqFilters: Array<[string, any]> = [];
      const neqFilters: Array<[string, any]> = [];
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
          const res = execute();
          if (!res.data || res.data.length === 0) {
            return { data: null, error: { message: "Not found" } };
          }
          return { data: res.data[0], error: null };
        },
        async maybeSingle() {
          const res = execute();
          return { data: res.data?.[0] ?? null, error: null };
        },
        then(resolve: any) {
          return Promise.resolve(execute()).then(resolve);
        },
      };

      return chain;
    },
  };

  return { client: client as any, db };
}

describe("Public Server Routes for RLS Hardening", () => {
  it("getPublicBusySlots strips all PII and excludes cancelled appointments", async () => {
    const { client } = createInMemorySupabase({
      appointments: [
        {
          id: "11111111-1111-4111-8111-111111111101",
          org_id: "11111111-1111-4111-8111-111111111111",
          professional_id: "58f26242-1e53-432e-b924-dea25ee2068a",
          client_name: "Priscila Corrêa da Silva",
          client_phone: "19971131806",
          client_email: "pri@example.com",
          notes: "Observação privada",
          price: 680,
          date: "2026-12-05",
          start_time: "13:30",
          end_time: "14:00",
          total_duration_min: 30,
          status: "confirmed",
          is_uncommitted_quote: false,
          step_blocks: [{ id: "s1", type: "active", startTime: "13:30", endTime: "14:00", durationMin: 30 }],
        },
        {
          id: "11111111-1111-4111-8111-111111111102",
          org_id: "11111111-1111-4111-8111-111111111111",
          professional_id: "58f26242-1e53-432e-b924-dea25ee2068a",
          client_name: "Cancelada",
          client_phone: "11999998888",
          date: "2026-12-06",
          start_time: "09:00",
          end_time: "10:00",
          total_duration_min: 60,
          status: "cancelled",
          is_uncommitted_quote: false,
          step_blocks: [],
        },
      ],
    });

    const res = await getPublicBusySlots({ supabaseClient: client });
    expect(res.status).toBe(200);
    expect(res.body.appointments).toHaveLength(1);

    const slot = res.body.appointments[0];
    expect(slot.date).toBe("2026-12-05");
    expect(slot.startTime).toBe("13:30");
    expect(slot.endTime).toBe("14:00");
    expect(slot.clientName).toBe("");
    expect(slot.clientPhone).toBe("");
    expect(slot.clientEmail).toBeUndefined();
    expect(slot.notes).toBeUndefined();
    expect(slot.price).toBe(0);
    expect(JSON.stringify(res.body)).not.toContain("Priscila");
    expect(JSON.stringify(res.body)).not.toContain("19971131806");
  });

  it("proposals endpoints reject non-UUIDs with 400 and handle get/view/approve via server client", async () => {
    const propId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const triageId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const { client, db } = createInMemorySupabase({
      proposals: [
        {
          id: propId,
          org_id: "11111111-1111-4111-8111-111111111111",
          professional_id: "58f26242-1e53-432e-b924-dea25ee2068a",
          triage_submission_id: triageId,
          client_name: "Ana Paula",
          client_phone: "11988887777",
          title: "Morena Iluminada",
          items: [{ id: "i1", serviceTitle: "Mechas", originalPrice: 500, durationMin: 180 }],
          total_original: 500,
          total_with_discount: 450,
          pix_discount_percent: 5,
          pix_total: 427.5,
          status: "sent",
          first_viewed_at: null,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      triage_submissions: [{ id: triageId, service_id: "22222222-2222-4222-8222-222222222221", status: "pending_review" }],
      pre_reservations: [{ id: "pre-1", triage_submission_id: triageId, client_phone: "11988887777", requested_date: "2026-12-15", status: "pending" }],
    });

    expect((await getPublicProposalById("not-a-uuid", { supabaseClient: client })).status).toBe(400);
    expect((await recordPublicProposalFirstView("not-a-uuid", { supabaseClient: client })).status).toBe(400);
    expect((await approvePublicProposal("not-a-uuid", undefined, { supabaseClient: client })).status).toBe(400);

    const getRes = await getPublicProposalById(propId, { supabaseClient: client });
    expect(getRes.status).toBe(200);
    expect(getRes.body.proposal?.title).toBe("Morena Iluminada");

    const viewRes = await recordPublicProposalFirstView(propId, { supabaseClient: client });
    expect(viewRes.status).toBe(200);
    expect(viewRes.body.proposal?.firstViewedAt).toBeTruthy();

    const approveRes = await approvePublicProposal(
      propId,
      { chosenDate: "2026-12-15", chosenTime: "10:00" },
      { supabaseClient: client }
    );
    expect(approveRes.status).toBe(200);
    expect(db.proposals[0].status).toBe("approved");
    expect(db.appointments).toHaveLength(1);
    expect(db.appointments[0].status).toBe("confirmed");
    expect(db.appointments[0].date).toBe("2026-12-15");
    expect(db.triage_submissions[0].status).toBe("approved");
    expect(db.pre_reservations[0].status).toBe("converted");
  });

  it("handlePublicClientAuth validates phone, verifies password, and omits password_hash", async () => {
    const { client } = createInMemorySupabase({
      salon_clients: [
        {
          id: "cli-1",
          org_id: "11111111-1111-4111-8111-111111111111",
          name: "Priscila Corrêa",
          phone: "19971131806",
          password_hash: "segredo123",
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    });

    const invalidPhone = await handlePublicClientAuth(
      { action: "login", phone: "00000000000", password: "123" },
      { supabaseClient: client }
    );
    expect(invalidPhone.status).toBe(400);

    const wrongPass = await handlePublicClientAuth(
      { action: "login", phone: "(19) 97113-1806", password: "errada" },
      { supabaseClient: client }
    );
    expect(wrongPass.status).toBe(401);
    expect(wrongPass.body.success).toBe(false);

    const okLogin = await handlePublicClientAuth(
      { action: "login", phone: "+55 (19) 97113-1806", password: "segredo123" },
      { supabaseClient: client }
    );
    expect(okLogin.status).toBe(200);
    expect(okLogin.body.success).toBe(true);
    expect(okLogin.body.client?.name).toBe("Priscila Corrêa");
    expect((okLogin.body.client as any)?.password).toBeUndefined();
    expect((okLogin.body.client as any)?.password_hash).toBeUndefined();

    const okRegister = await handlePublicClientAuth(
      { action: "register", name: "Nova Cliente", phone: "(11) 98932-6427", password: "abc" },
      { supabaseClient: client }
    );
    expect(okRegister.status).toBe(200);
    expect(okRegister.body.client?.phone).toBe("11989326427");
    expect((okRegister.body.client as any)?.password_hash).toBeUndefined();
  });

  it("createPublicAppointment, createPublicTriageSubmission, and createPublicPreReservation persist via server client", async () => {
    const { client, db } = createInMemorySupabase();

    const aptRes = await createPublicAppointment(
      {
        clientName: "Camila Souza",
        clientPhone: "(11) 98932-6427",
        date: "2026-12-11",
        startTime: "16:00",
        endTime: "16:55",
        totalDurationMin: 55,
        serviceTitle: "Corte Personalizado",
        price: 190,
      },
      { supabaseClient: client }
    );
    expect(aptRes.status).toBe(200);
    expect(aptRes.body.appointment?.clientPhone).toBe("11989326427");
    expect(db.appointments).toHaveLength(1);
    expect(db.salon_clients).toHaveLength(1);

    const triageRes = await createPublicTriageSubmission(
      {
        clientName: "Camila Souza",
        clientPhone: "(11) 98932-6427",
        serviceTitle: "Morena Iluminada",
        answers: [],
        photos: {},
      },
      { supabaseClient: client }
    );
    expect(triageRes.status).toBe(200);
    expect(triageRes.body.submission?.clientPhone).toBe("11989326427");
    expect(db.triage_submissions).toHaveLength(1);

    const preRes = await createPublicPreReservation(
      {
        orgId: "org-gleicy-ronha",
        professionalId: "user-gleicy-ronha",
        clientName: "Camila Souza",
        clientPhone: "(11) 98932-6427",
        requestedDate: "2026-12-20",
        preferredPeriod: "tarde",
      },
      { supabaseClient: client }
    );
    expect(preRes.status).toBe(200);
    expect(preRes.body.preReservation?.clientPhone).toBe("11989326427");
    expect(db.pre_reservations).toHaveLength(1);
  });
});
