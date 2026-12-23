import { Appointment, AppointmentStatus } from "@/types/appointment";
import { LuxuryProposal } from "@/types/proposal";

export interface StatusBadgeInfo {
  label: string;
  className: string;
}

const APPOINTMENT_STATUS_BADGES: Record<AppointmentStatus, StatusBadgeInfo> = {
  pending_confirmation: {
    label: "Aguardando Confirmação",
    className: "bg-amber-100 text-amber-900 border border-amber-300",
  },
  confirmed: {
    label: "Horário Confirmado ✓",
    className: "bg-emerald-100 text-emerald-800 border border-emerald-300",
  },
  completed: {
    label: "Atendimento Concluído",
    className: "bg-teal-100 text-teal-900 border border-teal-300",
  },
  cancelled: {
    label: "Cancelado",
    className: "bg-rose-100 text-rose-800 border border-rose-300",
  },
  declined: {
    label: "Recusado pela Gleicy",
    className: "bg-rose-100 text-rose-800 border border-rose-300",
  },
  pending_triage: {
    label: "Aguardando Triagem",
    className: "bg-amber-50 text-amber-900 border border-amber-200",
  },
  pending_proposal: {
    label: "Aguardando Proposta",
    className: "bg-amber-50 text-amber-900 border border-amber-200",
  },
  proposal_sent: {
    label: "Proposta Enviada",
    className: "bg-sky-100 text-sky-900 border border-sky-300",
  },
  in_service: {
    label: "Em Atendimento",
    className: "bg-indigo-100 text-indigo-900 border border-indigo-300",
  },
  uncommitted_quote: {
    label: "Orçamento Sem Compromisso",
    className: "bg-stone-100 text-stone-700 border border-stone-300",
  },
};

const PROPOSAL_STATUS_BADGES: Record<LuxuryProposal["status"], StatusBadgeInfo> = {
  approved: {
    label: "Aprovada ✓",
    className: "bg-emerald-100 text-emerald-800 border border-emerald-300",
  },
  sent: {
    label: "Aguardando seu aceite",
    className: "bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]/50",
  },
  draft: {
    label: "Em Preparação",
    className: "bg-stone-100 text-stone-700 border border-stone-300",
  },
  rejected: {
    label: "Recusada",
    className: "bg-rose-100 text-rose-800 border border-rose-300",
  },
};

export function getAppointmentStatusBadge(
  status?: AppointmentStatus | string | null
): StatusBadgeInfo {
  if (status && status in APPOINTMENT_STATUS_BADGES) {
    return APPOINTMENT_STATUS_BADGES[status as AppointmentStatus];
  }
  return {
    label: "Em Análise",
    className: "bg-stone-100 text-stone-700 border border-stone-300",
  };
}

export function getProposalStatusBadge(
  status?: LuxuryProposal["status"] | string | null
): StatusBadgeInfo {
  if (status && status in PROPOSAL_STATUS_BADGES) {
    return PROPOSAL_STATUS_BADGES[status as LuxuryProposal["status"]];
  }
  return {
    label: "Em Análise",
    className: "bg-stone-100 text-stone-700 border border-stone-300",
  };
}

/**
 * Retorna contagem de agendamentos pendentes de confirmação sem triagem realizada.
 */
export function getPendingUntriagedBadgeCount(appointments: Appointment[]): number {
  if (!appointments || !Array.isArray(appointments)) return 0;
  return appointments.filter(
    (a) => a.status === "pending_confirmation" && !a.triageSubmissionId
  ).length;
}
