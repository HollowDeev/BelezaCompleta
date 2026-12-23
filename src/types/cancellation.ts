export type CancellationRequestStatus = "pending" | "approved" | "rejected";

export interface CancellationRequest {
  id: string;
  orgId: string;
  appointmentId: string;
  clientName: string;
  clientPhone: string;
  reason: string;
  status: CancellationRequestStatus;
  adminResponse?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
  // Snapshot / dados do agendamento associado
  appointmentDate?: string;
  appointmentStartTime?: string;
  appointmentEndTime?: string;
  appointmentServiceTitle?: string;
  appointmentPrice?: number;
  appointmentStatus?: string;
}
