export type BotState =
  | "IDLE"
  | "MAIN_MENU"
  | "SERVICES_MENU"
  | "SERVICE_DETAIL"
  | "AVAILABILITY_DATE"
  | "AVAILABILITY_SLOT"
  | "BOOKING_CLIENT_NAME"
  | "BOOKING_CONFIRM"
  | "PRE_RESERVATION_PERIOD"
  | "PRE_RESERVATION_NAME"
  | "TRIAGE_INTRO"
  | "TRIAGE_STEP"
  | "TRIAGE_INSPIRATION_PHOTO"
  | "TRIAGE_CLIENT_NAME"
  | "TRIAGE_CONFIRM"
  | "MY_APPOINTMENTS"
  | "APPOINTMENT_ACTION"
  | "CANCEL_CONFIRM_24H"
  | "AWAITING_REMINDER_CONFIRM"
  | "POST_CARE_FEEDBACK"
  | "MORE_MENU"
  | "FAQ_MENU"
  | "HUMAN_HANDOFF";

export type InboundMessageType =
  | "text"
  | "image"
  | "audio"
  | "video"
  | "document"
  | "sticker"
  | "button_reply"
  | "list_reply"
  | "system";

export type DeterministicIntent =
  | "MENU"
  | "BACK"
  | "GREETING"
  | "SHOW_SERVICES"
  | "BOOKING"
  | "TRIAGE"
  | "MY_APPOINTMENTS"
  | "CONFIRM_YES"
  | "CONFIRM_NO"
  | "RESCHEDULE_OR_CANCEL"
  | "FAQ"
  | "FAQ_LOCATION"
  | "FAQ_HOURS"
  | "FAQ_PAYMENT"
  | "FAQ_POLICY"
  | "FAQ_TRIAGE_INFO"
  | "HANDOFF"
  | "SKIP"
  | "NUMERIC_OPTION"
  | "FREE_TEXT_STEP"
  | "MEDIA_ATTACHMENT"
  | "UNSUPPORTED_AUDIO"
  | "UNKNOWN";

export interface SalonBotConfig {
  greetingText?: string;
  businessHoursText?: string;
  mapsUrl?: string;
  paymentInfoText?: string;
  cancellationPolicyText?: string;
  handoffNotifyPhone?: string;
  humanTakeoverMinutes?: number;
  reminder2hEnabled?: boolean;
  /** Reservado para fase futura com IA; sempre false no bot determinístico atual */
  aiEnabled?: boolean;
}

export interface IntentResolutionInput {
  orgId: string;
  sessionState: BotState;
  normalizedText: string;
  rawText: string;
  messageType: InboundMessageType;
  botConfig: SalonBotConfig;
  expectingFreeText?: boolean;
}

export interface IntentResolutionResult {
  intent: DeterministicIntent;
  confidence: number;
  extractedNumber?: number;
  extractedNumbers?: number[];
  extractedTokens?: Record<string, string>;
  resolverSource: "deterministic_fsm" | "deterministic_keyword";
}

export interface IntentResolver {
  resolve(input: IntentResolutionInput): Promise<IntentResolutionResult>;
}

export interface WhatsAppSessionContext {
  serviceIds?: string[];
  servicePage?: number;
  selectedServiceId?: string;
  selectedServiceTitle?: string;
  selectedServiceRequiresTriage?: boolean;
  selectedServicePrice?: number;
  selectedServiceDurationMin?: number;
  availableDates?: string[];
  selectedDate?: string;
  availableSlots?: string[];
  selectedSlot?: string;
  preReservationPeriod?: "morning" | "afternoon" | "any";
  triageFormId?: string;
  triageQuestionIndex?: number;
  triageAnswers?: Record<string, string | string[]>;
  triagePhotos?: string[];
  triageInspirationPhoto?: string;
  appointmentIds?: string[];
  selectedAppointmentId?: string;
  pendingReminderAppointmentId?: string;
  pendingReminderDispatchKey?: string;
  postCareAppointmentId?: string;
  invalidAttempts?: number;
  lastPromptId?: string;
}

export interface WhatsAppSessionRecord {
  id: string;
  orgId: string;
  instanceName: string;
  contactPhone: string;
  remoteJid: string;
  clientName?: string;
  currentState: BotState;
  context: WhatsAppSessionContext;
  humanTakeoverUntil?: string | null;
  humanTakeoverReason?: string | null;
  lastInboundAt?: string | null;
  lastOutboundAt?: string | null;
  expiresAt?: string | null;
  updatedAt?: string;
}

export interface WhatsAppInstanceContext {
  id?: string;
  orgId: string;
  instanceName: string;
  salonName: string;
  salonCity: string;
  salonState: string;
  salonAddress: string;
  salonPhone: string;
  pixDiscountPercent: number;
  maxParallelInPause: number;
  defaultConfirmationMessage?: string;
  connectionState: string;
  botEnabled: boolean;
  botConfig: SalonBotConfig;
  defaultProfessionalId: string;
  defaultProfessionalName: string;
}

export type WhatsAppDispatchType =
  | "appointment_confirmed"
  | "reminder_24h"
  | "reminder_2h"
  | "post_care_followup"
  | "proposal_sent"
  | "proposal_approved_alert"
  | "triage_received_alert"
  | "handoff_alert";
