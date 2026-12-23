import { describe, it, expect, beforeEach, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "fs";
import { resolve } from "path";
import { NextRequest } from "next/server";

vi.mock("next/image", () => ({
  default: (props: any) => React.createElement("img", props),
}));

if (typeof (globalThis as any).document === "undefined") {
  (globalThis as any).document = {
    querySelector: () => null,
    getElementById: () => null,
    createElement: () => ({}),
  };
}

import {
  normalizeBrazilianPhone,
  isValidBrazilianPhone,
  isPlaceholderBrazilianPhone,
  phonesMatch,
  formatBrazilianPhoneInput,
  validateOptionalBrazilianPhone,
} from "@/lib/phone";
import { generateWhatsAppLink } from "@/lib/utils";
import {
  getAppointmentStatusBadge,
  getProposalStatusBadge,
} from "@/lib/appointments/badges";
import { lookupClientPortalRecords } from "@/lib/clientPortalLookup";
import { POST as lookupPost, GET as lookupGet } from "@/app/api/client-portal/lookup/route";
import { SalonStore } from "@/lib/storage/localStore";
import { SupabaseDataService } from "@/lib/supabase/api";
import { Appointment, AppointmentStatus } from "@/types/appointment";
import { LuxuryProposal } from "@/types/proposal";
import { ServiceItem } from "@/types/service";
import { SalonClient } from "@/types/client";
import { TriageSubmission } from "@/types/triage";
import MeusAgendamentosPage from "@/app/meus-agendamentos/page";
import { NewAppointmentModal } from "@/components/admin/NewAppointmentModal";
import { ClientsManagerView } from "@/components/admin/ClientsManagerView";
import { RevenueRiskRadar } from "@/components/admin/RevenueRiskRadar";
import { TriageReviewQueue } from "@/components/admin/TriageReviewQueue";

function makeMockAppointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: `apt-${Math.random().toString(36).slice(2, 8)}`,
    orgId: "11111111-1111-4111-8111-111111111111",
    professionalId: "58f26242-1e53-432e-b924-dea25ee2068a",
    professionalName: "Gleicy Ronha",
    serviceId: "22222222-2222-4222-8222-222222222221",
    serviceTitle: "Corte Especializado",
    clientName: "Cliente Teste",
    clientPhone: "11989326427",
    date: "2026-12-10",
    startTime: "10:00",
    endTime: "11:00",
    totalDurationMin: 60,
    status: "confirmed",
    price: 200,
    createdAt: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function makeMockProposal(overrides: Partial<LuxuryProposal> = {}): LuxuryProposal {
  return {
    id: `prop-${Math.random().toString(36).slice(2, 8)}`,
    orgId: "11111111-1111-4111-8111-111111111111",
    professionalId: "58f26242-1e53-432e-b924-dea25ee2068a",
    clientName: "Cliente Proposta",
    clientPhone: "19971131806",
    title: "Proposta Iluminado",
    subtitle: "Saúde dos Fios",
    projectOverview: "Projeto personalizado",
    desiredResults: ["Brilho intenso"],
    chosenTechnique: "Mechas sutis",
    maintenanceGuidance: "Hidratação mensal",
    includedItems: ["Avaliação"],
    differentials: [],
    technicalCommitment: "Preservação dos cachos",
    items: [],
    totalOriginal: 500,
    totalWithDiscount: 450,
    pixDiscountPercent: 5,
    pixTotal: 427.5,
    creditCardTerms: "Parcelamento no cartão",
    status: "sent",
    expiresAt: "2026-12-20T00:00:00Z",
    createdAt: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function sqlIlikeMatch(value: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regexStr = `^${escaped.replace(/%/g, ".*").replace(/_/g, ".")}$`;
  return new RegExp(regexStr, "i").test(value);
}

function createMockSupabaseClient(
  appointmentRows: Record<string, any>[],
  proposalRows: Record<string, any>[],
  options?: { strictIlike?: boolean; onIlike?: (table: string, col: string, pattern: string) => void }
) {
  const makeQuery = (table: string, rows: Record<string, any>[]) => {
    const chain: any = {
      _ilikeCol: null as string | null,
      _ilikePattern: null as string | null,
      select() {
        return chain;
      },
      ilike(col: string, pattern: string) {
        chain._ilikeCol = col;
        chain._ilikePattern = pattern;
        options?.onIlike?.(table, col, pattern);
        return chain;
      },
      order() {
        return chain;
      },
      then(resolveFn: (val: { data: Record<string, any>[]; error: null }) => any) {
        const filtered = rows.filter((r) => {
          if (!chain._ilikeCol || !chain._ilikePattern) return true;
          const val = String(r[chain._ilikeCol] ?? "");
          if (options?.strictIlike) {
            return sqlIlikeMatch(val, String(chain._ilikePattern));
          }
          // Simula banco retornando inclusive registros vazios para testar filtragem server-side estrita
          return sqlIlikeMatch(val, String(chain._ilikePattern)) || val === "";
        });
        return Promise.resolve({ data: filtered, error: null }).then(resolveFn);
      },
    };
    return chain;
  };

  return {
    from(table: string) {
      if (table === "appointments") return makeQuery("appointments", appointmentRows);
      if (table === "proposals") return makeQuery("proposals", proposalRows);
      throw new Error(`Unexpected table: ${table}`);
    },
  } as any;
}

describe("R1–R5: Normalização de Telefones, Isolamento da 'tati', Portal Server-Side & Badges", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  // =========================================================================
  // 1. normalizeBrazilianPhone, isValidBrazilianPhone & formatBrazilianPhoneInput
  // =========================================================================
  describe("1. normalizeBrazilianPhone, isValidBrazilianPhone & formatBrazilianPhoneInput", () => {
    it("handles empty, null, undefined, whitespace and non-digit placeholders", () => {
      expect(normalizeBrazilianPhone("")).toBe("");
      expect(normalizeBrazilianPhone(null)).toBe("");
      expect(normalizeBrazilianPhone(undefined)).toBe("");
      expect(normalizeBrazilianPhone("   ")).toBe("");
      expect(normalizeBrazilianPhone("---")).toBe("");
      expect(normalizeBrazilianPhone("tati")).toBe("");
      expect(normalizeBrazilianPhone("sem telefone")).toBe("");
    });

    it("strips masks and removes leading DDI 55 ONLY when digits length > 11", () => {
      expect(normalizeBrazilianPhone("(19) 97113-1806")).toBe("19971131806");
      expect(normalizeBrazilianPhone("+55 (19) 97113-1806")).toBe("19971131806");
      expect(normalizeBrazilianPhone("5511989326427")).toBe("11989326427");
      expect(normalizeBrazilianPhone("551189326427")).toBe("1189326427");
      // Preserva DDD 55 (RS) quando possui 10 ou 11 dígitos!
      expect(normalizeBrazilianPhone("5599999999")).toBe("5599999999");
      expect(normalizeBrazilianPhone("(55) 99999-9999")).toBe("55999999999");
    });

    it("validates 10 and 11 digit phones and rejects < 10 digits", () => {
      expect(isValidBrazilianPhone("")).toBe(false);
      expect(isValidBrazilianPhone("12345")).toBe(false);
      expect(isValidBrazilianPhone("971131806")).toBe(false); // 9 digits, missing DDD
      expect(isValidBrazilianPhone("(11) 8932-6427")).toBe(true); // 10 digits
      expect(isValidBrazilianPhone("(11) 98932-6427")).toBe(true); // 11 digits
      expect(isValidBrazilianPhone("+55 19 97113-1806")).toBe(true);
    });

    it("formats masks cleanly including pasted +55 numbers and DDD 55", () => {
      expect(formatBrazilianPhoneInput("")).toBe("");
      expect(formatBrazilianPhoneInput("+55 (19) 97113-1806")).toBe("(19) 97113-1806");
      expect(formatBrazilianPhoneInput("1189326427")).toBe("(11) 8932-6427");
      expect(formatBrazilianPhoneInput("55999999999")).toBe("(55) 99999-9999");
    });

    it("updates generateWhatsAppLink to use normalizeBrazilianPhone", () => {
      expect(generateWhatsAppLink("+55 (19) 97113-1806", "Oi")).toBe(
        "https://wa.me/5519971131806?text=Oi"
      );
      expect(generateWhatsAppLink("(55) 99999-9999", "Oi")).toBe(
        "https://wa.me/5555999999999?text=Oi"
      );
    });
  });

  // =========================================================================
  // 2. phonesMatch (8 vs 9 digits, DDI 55, DDD isolation, zero .includes())
  // =========================================================================
  describe("2. phonesMatch", () => {
    it("rejects empty, whitespace, non-digits, and < 10 digit phones on either side", () => {
      const invalidValues = ["", "   ", "-", "000", "123", "tati", "971131806", null, undefined];
      for (const bad of invalidValues) {
        expect(phonesMatch(bad, "(19) 97113-1806")).toBe(false);
        expect(phonesMatch("(19) 97113-1806", bad)).toBe(false);
        expect(phonesMatch(bad, "(11) 98932-6427")).toBe(false);
        expect(phonesMatch(bad, bad)).toBe(false);
      }
    });

    it("matches masked, unmasked, and +55 DDI equivalents", () => {
      expect(phonesMatch("(19) 97113-1806", "19971131806")).toBe(true);
      expect(phonesMatch("+55 (19) 97113-1806", "(19) 97113-1806")).toBe(true);
      expect(phonesMatch("5511989326427", "11 98932-6427")).toBe(true);
    });

    it("applies controlled 9th-digit tolerance ONLY within the same DDD", () => {
      expect(phonesMatch("(11) 98932-6427", "(11) 8932-6427")).toBe(true);
      expect(phonesMatch("+55 11 98932-6427", "1189326427")).toBe(true);
      expect(phonesMatch("5599999999", "55999999999")).toBe(true);

      // Different DDDs must NOT match
      expect(phonesMatch("(19) 98932-6427", "(11) 8932-6427")).toBe(false);
      // 11-digit number where 3rd digit is not '9' must NOT match 10-digit
      expect(phonesMatch("(11) 88932-6427", "(11) 8932-6427")).toBe(false);
      // Substring partial overlaps must NEVER match
      expect(phonesMatch("11989326427", "1198932642")).toBe(false);
    });
  });

  // =========================================================================
  // 3. Cenário de Isolamento da "tati" (SalonStore, SupabaseDataService, API)
  // =========================================================================
  describe("3. 'tati' Isolation Scenario across Data Layer & Client Portal", () => {
    const tatiInvalidPhones = ["", "   ", "-", "000", "123", "tati"];

    it("never leaks 'tati' appointments or proposals in SalonStore or SupabaseDataService for (19) 97113-1806 and (11) 98932-6427", async () => {
      tatiInvalidPhones.forEach((badPhone, idx) => {
        SalonStore.saveAppointment(
          makeMockAppointment({
            id: `apt-tati-${idx}`,
            clientName: "tati",
            clientPhone: badPhone,
            status: "pending_confirmation",
          })
        );
        SalonStore.saveProposal(
          makeMockProposal({
            id: `prop-tati-${idx}`,
            clientName: "tati",
            clientPhone: badPhone,
          })
        );
      });

      const apt19 = makeMockAppointment({
        id: "apt-client-19",
        clientName: "Cliente Campinas",
        clientPhone: "(19) 97113-1806",
      });
      const apt11 = makeMockAppointment({
        id: "apt-client-11",
        clientName: "Cliente São Paulo",
        clientPhone: "(11) 98932-6427",
      });
      SalonStore.saveAppointment(apt19);
      SalonStore.saveAppointment(apt11);

      const resStore19 = SalonStore.getAppointmentsByClientPhone("(19) 97113-1806");
      expect(resStore19.map((a) => a.id)).toEqual(["apt-client-19"]);
      expect(resStore19.some((a) => a.clientName === "tati")).toBe(false);

      const resStore11 = SalonStore.getAppointmentsByClientPhone("(11) 98932-6427");
      expect(resStore11.map((a) => a.id)).toEqual(["apt-client-11"]);
      expect(resStore11.some((a) => a.clientName === "tati")).toBe(false);

      const resSvc19 = await SupabaseDataService.getAppointmentsByClientPhone("+55 19 97113-1806");
      expect(resSvc19.map((a) => a.id)).toEqual(["apt-client-19"]);

      const resSvc11 = await SupabaseDataService.getAppointmentsByClientPhone("5511989326427");
      expect(resSvc11.map((a) => a.id)).toEqual(["apt-client-11"]);

      const props19 = await SupabaseDataService.getProposalsByClientPhone("(19) 97113-1806");
      expect(props19.some((p) => p.clientName === "tati")).toBe(false);

      // Consultas curtas ou vazias devem retornar vazio
      expect(SalonStore.getAppointmentsByClientPhone("")).toEqual([]);
      expect(SalonStore.getAppointmentsByClientPhone("123")).toEqual([]);
      expect(await SupabaseDataService.getAppointmentsByClientPhone("")).toEqual([]);
      expect(await SupabaseDataService.getAppointmentsByClientPhone("199711318")).toEqual([]);
    });

    it("does not cross-link phone-less 'tati' records in getClients() or auto-register empty phones", async () => {
      const tatiApt = makeMockAppointment({
        id: "apt-tati-empty",
        clientName: "tati",
        clientPhone: "",
      });
      const mariaApt = makeMockAppointment({
        id: "apt-maria-empty",
        clientName: "Maria Sem Telefone",
        clientPhone: "",
      });
      const validApt = makeMockAppointment({
        id: "apt-valid-19",
        clientName: "Juliana",
        clientPhone: "(19) 97113-1806",
        price: 350,
      });

      const clients = await SupabaseDataService.getClients(
        [tatiApt, mariaApt, validApt],
        [],
        []
      );

      // 'tati' sem telefone não deve ser auto-registrada como cliente
      expect(clients.some((c) => c.name === "tati")).toBe(false);
      // Juliana deve ter apenas 1 agendamento (o dela), nunca herdando 'tati'
      const juliana = clients.find((c) => phonesMatch(c.phone, "(19) 97113-1806"));
      expect(juliana).toBeDefined();
      expect(juliana?.totalAppointments).toBe(1);
      expect(juliana?.totalSpent).toBe(350);

      // saveClient deve rejeitar telefone vazio ou < 10 dígitos
      await expect(
        SupabaseDataService.saveClient({
          id: "cli-invalid",
          name: "tati",
          phone: "",
          createdAt: "2026-12-01T00:00:00Z",
        })
      ).rejects.toThrow();
    });
  });

  // =========================================================================
  // 4. Server-Side /api/client-portal/lookup (HTTP 400 / 200 & Strict Filter)
  // =========================================================================
  describe("4. Server-side /api/client-portal/lookup & lookupClientPortalRecords", () => {
    it("returns HTTP 400 via POST and GET for empty or < 10 digit phones", async () => {
      const badInputs = ["", "123", "971131806", "---", "tati"];
      for (const bad of badInputs) {
        const postReq = new NextRequest("http://localhost:3000/api/client-portal/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: bad }),
        });
        const postRes = await lookupPost(postReq);
        expect(postRes.status).toBe(400);
        const postJson = await postRes.json();
        expect(postJson.appointments).toEqual([]);
        expect(postJson.proposals).toEqual([]);

        const getReq = new NextRequest(
          `http://localhost:3000/api/client-portal/lookup?phone=${encodeURIComponent(bad)}`,
          { method: "GET" }
        );
        const getRes = await lookupGet(getReq);
        expect(getRes.status).toBe(400);
      }
    });

    it("filters Supabase rows strictly with phonesMatch and never returns 'tati' or other clients", async () => {
      const mockDb = createMockSupabaseClient(
        [
          {
            id: "apt-tati-db",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "tati",
            client_phone: "",
            date: "2026-12-12",
            start_time: "09:00",
            end_time: "10:00",
            total_duration_min: 60,
            status: "pending_confirmation",
            price: 150,
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            id: "apt-tati-junk",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "tati",
            client_phone: "123",
            date: "2026-12-12",
            start_time: "10:00",
            end_time: "11:00",
            total_duration_min: 60,
            status: "confirmed",
            price: 150,
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            id: "apt-19-db",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Carla Campinas",
            client_phone: "(19) 97113-1806",
            date: "2026-12-15",
            start_time: "14:00",
            end_time: "15:00",
            total_duration_min: 60,
            status: "pending_confirmation",
            price: 280,
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            id: "apt-11-db",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Fernanda SP",
            client_phone: "5511989326427",
            date: "2026-12-16",
            start_time: "16:00",
            end_time: "17:00",
            total_duration_min: 60,
            status: "confirmed",
            price: 320,
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
        [
          {
            id: "prop-tati-db",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "tati",
            client_phone: "",
            title: "Proposta tati",
            total_original: 400,
            total_with_discount: 350,
            pix_discount_percent: 5,
            pix_total: 332.5,
            status: "sent",
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            id: "prop-19-db",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Carla Campinas",
            client_phone: "+55 19 97113-1806",
            title: "Proposta Carla",
            total_original: 600,
            total_with_discount: 550,
            pix_discount_percent: 5,
            pix_total: 522.5,
            status: "sent",
            created_at: "2026-12-01T10:00:00Z",
          },
        ]
      );

      const res19 = await lookupClientPortalRecords("(19) 97113-1806", {
        supabaseClient: mockDb,
      });
      expect(res19.status).toBe(200);
      expect(res19.body.appointments.map((a) => a.id)).toEqual(["apt-19-db"]);
      expect(res19.body.proposals.map((p) => p.id)).toEqual(["prop-19-db"]);

      // Também verifica tolerância de 9º dígito no mesmo DDD 11
      const res11Without9 = await lookupClientPortalRecords("(11) 8932-6427", {
        supabaseClient: mockDb,
      });
      expect(res11Without9.status).toBe(200);
      expect(res11Without9.body.appointments.map((a) => a.id)).toEqual(["apt-11-db"]);
      expect(res11Without9.body.proposals).toEqual([]);
    });

    it("returns HTTP 200 in route handler fallback mode with only matched records", async () => {
      SalonStore.saveAppointment(
        makeMockAppointment({
          id: "apt-tati-fallback",
          clientName: "tati",
          clientPhone: "",
        })
      );
      SalonStore.saveAppointment(
        makeMockAppointment({
          id: "apt-fallback-match",
          clientName: "Isabela",
          clientPhone: "(11) 98888-7777",
        })
      );

      const postReq = new NextRequest("http://localhost:3000/api/client-portal/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "(11) 98888-7777" }),
      });
      const res = await lookupPost(postReq);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.appointments.some((a: Appointment) => a.clientName === "tati")).toBe(false);
    });
  });

  // =========================================================================
  // 5. Badges de Status em Português & /meus-agendamentos
  // =========================================================================
  describe("5. Portuguese Status Badges & /meus-agendamentos Page", () => {
    it("translates all 10 AppointmentStatus and all 4 LuxuryProposal statuses to Portuguese", () => {
      const expectedAppointments: Record<AppointmentStatus, string> = {
        pending_confirmation: "Aguardando Confirmação",
        confirmed: "Horário Confirmado ✓",
        completed: "Atendimento Concluído",
        cancelled: "Cancelado",
        declined: "Recusado pela Gleicy",
        pending_triage: "Aguardando Triagem",
        pending_proposal: "Aguardando Proposta",
        proposal_sent: "Proposta Enviada",
        in_service: "Em Atendimento",
        uncommitted_quote: "Orçamento Sem Compromisso",
      };

      for (const [status, label] of Object.entries(expectedAppointments)) {
        const badge = getAppointmentStatusBadge(status);
        expect(badge.label).toBe(label);
        expect(badge.label).not.toBe(status);
      }

      expect(getProposalStatusBadge("approved").label).toBe("Aprovada ✓");
      expect(getProposalStatusBadge("sent").label).toBe("Aguardando seu aceite");
      expect(getProposalStatusBadge("draft").label).toBe("Em Preparação");
      expect(getProposalStatusBadge("rejected").label).toBe("Recusada");
    });

    it("verifies /meus-agendamentos uses /api/client-portal/lookup, requires 10 digits, and renders cleanly", () => {
      const html = renderToStaticMarkup(React.createElement(MeusAgendamentosPage));
      expect(html).toContain("Meus Agendamentos");
      expect(html).toContain("Acessar Meus Registros");
      expect(html).not.toContain("pending_confirmation");

      const sourcePath = resolve(process.cwd(), "src/app/meus-agendamentos/page.tsx");
      const source = readFileSync(sourcePath, "utf-8");
      expect(source).toContain('fetch("/api/client-portal/lookup"');
      expect(source).not.toContain("SupabaseDataService");
      expect(source).toContain("clean.length < 10");
      expect(source).toContain("getAppointmentStatusBadge");
      expect(source).toContain("getProposalStatusBadge");
    });
  });

  // =========================================================================
  // 6. NewAppointmentModal Validação Opcional de Telefone
  // =========================================================================
  describe("6. NewAppointmentModal Phone Validation & Rendering", () => {
    it("allows empty phone, blocks filled invalid < 10 digits, and accepts >= 10 digits", () => {
      expect(validateOptionalBrazilianPhone("")).toEqual({ valid: true, normalized: "" });
      expect(validateOptionalBrazilianPhone("   ")).toEqual({ valid: true, normalized: "" });

      const bad1 = validateOptionalBrazilianPhone("12345");
      expect(bad1.valid).toBe(false);
      expect(bad1.error).toBeDefined();

      const bad2 = validateOptionalBrazilianPhone("(11) 98932-64"); // 9 digits
      expect(bad2.valid).toBe(false);

      const bad3 = validateOptionalBrazilianPhone("tati");
      expect(bad3.valid).toBe(false);

      expect(validateOptionalBrazilianPhone("(19) 97113-1806")).toEqual({
        valid: true,
        normalized: "19971131806",
      });
      expect(validateOptionalBrazilianPhone("(11) 8932-6427")).toEqual({
        valid: true,
        normalized: "1189326427",
      });
    });

    it("renders NewAppointmentModal with optional WhatsApp field (no required attribute on tel input)", () => {
      const mockServices: ServiceItem[] = [
        {
          id: "srv-1",
          orgId: "org-1",
          professionalId: "prof-1",
          title: "Corte Cachos",
          slug: "corte-cachos",
          category: "corte",
          description: "Corte especializado",
          price: 200,
          requiresTriage: false,
          steps: [
            {
              id: "st-1",
              order: 1,
              title: "Corte",
              type: "active",
              durationMin: 60,
              requiresExclusiveAttention: true,
            },
          ],
        },
      ];

      const html = renderToStaticMarkup(
        React.createElement(NewAppointmentModal, {
          services: mockServices,
          clients: [],
          onSave: () => {},
          onClose: () => {},
        })
      );

      expect(html).toContain("WhatsApp (opcional)");
      expect(html).not.toMatch(/<input[^>]*type="tel"[^>]*required/);
    });

    it("renders NewAppointmentModal cleanly when clients include undefined or empty phone values", () => {
      const mockServices: ServiceItem[] = [
        {
          id: "srv-1",
          orgId: "org-1",
          professionalId: "prof-1",
          title: "Corte Cachos",
          slug: "corte-cachos",
          category: "corte",
          description: "Corte especializado",
          price: 200,
          requiresTriage: false,
          steps: [],
        },
      ];

      const clientsWithMissingPhones: SalonClient[] = [
        {
          id: "cli-undef",
          name: "Maria Sem Telefone",
          phone: undefined as unknown as string,
          createdAt: "2026-12-01T00:00:00Z",
        },
        {
          id: "cli-empty",
          name: "Tati Vazia",
          phone: "",
          createdAt: "2026-12-01T00:00:00Z",
        },
      ];

      const html = renderToStaticMarkup(
        React.createElement(NewAppointmentModal, {
          services: mockServices,
          clients: clientsWithMissingPhones,
          onSave: () => {},
          onClose: () => {},
        })
      );
      expect(html).toContain("WhatsApp (opcional)");

      const modalSource = readFileSync(
        resolve(process.cwd(), "src/components/admin/NewAppointmentModal.tsx"),
        "utf-8"
      );
      expect(modalSource).toContain("normalizeBrazilianPhone(c.phone).slice(-4)");
      expect(modalSource).toContain("Sem WhatsApp cadastrado");
      expect(modalSource).not.toContain("c.phone.replace(");
    });
  });

  // =========================================================================
  // 7. Hardening Pass: Placeholders, Spaced ILIKE, & Admin UI Hygiene
  // =========================================================================
  describe("7. Hardening Pass: Repeating/00-DDD Placeholders, Spaced ILIKE & Admin UI Hygiene", () => {
    it("rejects repeating-digit and 00-DDD placeholders while keeping valid synthetic test numbers", async () => {
      const placeholders = [
        "0000000000",
        "1111111111",
        "9999999999",
        "00000000000",
        "11111111111",
        "(00) 00000-0000",
        "0012345678",
        "+55 (00) 00000-0000",
      ];

      for (const bad of placeholders) {
        expect(isPlaceholderBrazilianPhone(bad)).toBe(true);
        expect(isValidBrazilianPhone(bad)).toBe(false);
        expect(phonesMatch(bad, bad)).toBe(false);
        expect(validateOptionalBrazilianPhone(bad).valid).toBe(false);

        const postReq = new NextRequest("http://localhost:3000/api/client-portal/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: bad }),
        });
        const postRes = await lookupPost(postReq);
        expect(postRes.status).toBe(400);

        const getReq = new NextRequest(
          `http://localhost:3000/api/client-portal/lookup?phone=${encodeURIComponent(bad)}`,
          { method: "GET" }
        );
        const getRes = await lookupGet(getReq);
        expect(getRes.status).toBe(400);
      }

      // Números sintéticos usados em testes existentes continuam válidos
      expect(isValidBrazilianPhone("11999999999")).toBe(true);
      expect(isValidBrazilianPhone("1099999999")).toBe(true);
      expect(isValidBrazilianPhone("55999999999")).toBe(true);
      expect(phonesMatch("5599999999", "55999999999")).toBe(true);

      await expect(
        SupabaseDataService.saveClient({
          id: "cli-placeholder",
          name: "Placeholder",
          phone: "0000000000",
          createdAt: "2026-12-01T00:00:00Z",
        })
      ).rejects.toThrow();
    });

    it("matches irregularly spaced last4 digits in Supabase via %d%d%d%d% SQL ILIKE pre-filter", async () => {
      const seenPatterns: string[] = [];
      const strictMockDb = createMockSupabaseClient(
        [
          {
            id: "apt-spaced-last4",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Cliente Espacada",
            client_phone: "11 98932 64 27",
            date: "2026-12-20",
            start_time: "10:00",
            end_time: "11:00",
            total_duration_min: 60,
            status: "confirmed",
            price: 250,
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            id: "apt-other",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Outra Cliente",
            client_phone: "(19) 97113-1806",
            date: "2026-12-20",
            start_time: "12:00",
            end_time: "13:00",
            total_duration_min: 60,
            status: "confirmed",
            price: 250,
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
        [
          {
            id: "prop-dotted-last4",
            org_id: "org-1",
            professional_id: "prof-1",
            client_name: "Cliente Espacada",
            client_phone: "11.98932.64.27",
            title: "Proposta Espacada",
            total_original: 400,
            total_with_discount: 350,
            pix_discount_percent: 5,
            pix_total: 332.5,
            status: "sent",
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
        {
          strictIlike: true,
          onIlike: (_table, _col, pattern) => seenPatterns.push(pattern),
        }
      );

      const res = await lookupClientPortalRecords("(11) 98932-6427", {
        supabaseClient: strictMockDb,
      });

      expect(seenPatterns).toEqual(["%6%4%2%7%", "%6%4%2%7%"]);
      expect(res.status).toBe(200);
      expect(res.body.appointments.map((a) => a.id)).toEqual(["apt-spaced-last4"]);
      expect(res.body.proposals.map((p) => p.id)).toEqual(["prop-dotted-last4"]);
    });

    it("guards Admin UI WhatsApp links on invalid/empty/placeholder phones and validates CRM modal input", () => {
      const invalidClient: SalonClient = {
        id: "cli-bad",
        name: "Tati Sem Zap",
        phone: "0000000000",
        lastVisitAt: "2026-01-01T10:00:00Z",
        createdAt: "2026-01-01T10:00:00Z",
      };
      const validClient: SalonClient = {
        id: "cli-good",
        name: "Carla Valida",
        phone: "(19) 97113-1806",
        lastVisitAt: "2026-01-01T10:00:00Z",
        createdAt: "2026-01-01T10:00:00Z",
      };

      const clientsHtml = renderToStaticMarkup(
        React.createElement(ClientsManagerView, {
          clients: [invalidClient, validClient],
          appointments: [],
          proposals: [],
          triageSubmissions: [],
          onSaveClient: async () => {},
        })
      );
      expect(clientsHtml).toContain("Sem WhatsApp");
      expect(clientsHtml).toContain("https://wa.me/5519971131806");
      expect(clientsHtml).not.toMatch(/href="https:\/\/wa\.me\/55(0000000000)?\?/);

      const radarHtml = renderToStaticMarkup(
        React.createElement(RevenueRiskRadar, {
          clients: [invalidClient],
          appointments: [],
        })
      );
      expect(radarHtml).not.toContain('href="https://wa.me/55');

      const triageSubs: TriageSubmission[] = [
        {
          id: "sub-bad",
          orgId: "org-1",
          formId: "form-1",
          serviceId: "srv-1",
          serviceTitle: "Corte",
          clientName: "Tati",
          clientPhone: "0000000000",
          answers: [],
          photos: {},
          status: "pending_review",
          submittedAt: "2026-12-01T10:00:00Z",
        },
        {
          id: "sub-55",
          orgId: "org-1",
          formId: "form-1",
          serviceId: "srv-1",
          serviceTitle: "Corte",
          clientName: "Ana DDI",
          clientPhone: "+55 (11) 98932-6427",
          answers: [],
          photos: {},
          status: "pending_review",
          submittedAt: "2026-12-01T10:00:00Z",
        },
      ];

      const triageHtml = renderToStaticMarkup(
        React.createElement(TriageReviewQueue, {
          submissions: triageSubs,
          onGenerateProposal: () => {},
          onViewProposal: () => {},
        })
      );
      expect(triageHtml).toContain("https://wa.me/5511989326427");
      expect(triageHtml).not.toContain("wa.me/555511");
      expect(triageHtml).not.toContain("wa.me/550000000000");

      const clientsViewSource = readFileSync(
        resolve(process.cwd(), "src/components/admin/ClientsManagerView.tsx"),
        "utf-8"
      );
      expect(clientsViewSource).toContain("isValidBrazilianPhone(newPhone)");
      expect(clientsViewSource).toContain('role="alert"');
    });
  });
});
