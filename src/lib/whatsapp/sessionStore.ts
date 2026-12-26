/**
 * Camada de persistência e idempotência do Bot WhatsApp no Supabase.
 * Inclui fallback seguro em memória quando executado sem servidor Supabase (testes unitários/dev offline).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { estimatePortugueseTokens } from "@/lib/whatsapp/aiCostEstimator";
import type {
  BotState,
  InboundMessageType,
  SalonBotConfig,
  WhatsAppDispatchType,
  WhatsAppInstanceContext,
  WhatsAppSessionContext,
  WhatsAppSessionRecord,
} from "@/types/whatsapp";

const DEFAULT_GLEICY_ORG_ID = "11111111-1111-4111-8111-111111111111";
const DEFAULT_GLEICY_PROFESSIONAL_ID = "58f26242-1e53-432e-b924-dea25ee2068a";
const DEFAULT_SESSION_TTL_MS = 4 * 60 * 60 * 1000; // 4 horas
const DEFAULT_HUMAN_TAKEOVER_MINUTES = 480; // 8 horas

// Fallbacks em memória para testes unitários ou ambiente sem banco configurado
const memorySessions = new Map<string, WhatsAppSessionRecord>();
const memoryProcessedMessageIds = new Set<string>();
const memoryOutboundMessageIds = new Set<string>();
const memoryDispatchKeys = new Set<string>();

function sessionKey(instanceName: string, contactPhone: string): string {
  return `${instanceName}::${contactPhone}`;
}

export function resetInMemoryWhatsAppStore() {
  memorySessions.clear();
  memoryProcessedMessageIds.clear();
  memoryOutboundMessageIds.clear();
  memoryDispatchKeys.clear();
}

export class WhatsAppSessionStore {
  private static getClient(client?: SupabaseClient | null): SupabaseClient | null {
    return client !== undefined ? client : createServerSupabaseClient();
  }

  /**
   * Resolve contexto completo da organização + configurações do bot a partir do instanceName.
   */
  public static async resolveInstanceContext(
    instanceName?: string,
    client?: SupabaseClient | null
  ): Promise<WhatsAppInstanceContext> {
    const resolvedName = (instanceName || process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon").trim();
    const supabase = this.getClient(client);

    const fallback: WhatsAppInstanceContext = {
      orgId: DEFAULT_GLEICY_ORG_ID,
      instanceName: resolvedName,
      salonName: "Espaço da Beleza Gleicy Ronha",
      salonCity: "Salto",
      salonState: "SP",
      salonAddress: "Salto - SP",
      salonPhone: "",
      pixDiscountPercent: 5,
      maxParallelInPause: 1,
      connectionState: "open",
      botEnabled: true,
      botConfig: {
        businessHoursText: "Terça a Sábado, das 09h às 18h (com horário marcado).",
        paymentInfoText: "Aceitamos Pix (com desconto especial), cartão de crédito/débito e dinheiro.",
        humanTakeoverMinutes: DEFAULT_HUMAN_TAKEOVER_MINUTES,
        reminder2hEnabled: false,
        aiEnabled: false,
      },
      defaultProfessionalId: DEFAULT_GLEICY_PROFESSIONAL_ID,
      defaultProfessionalName: "Gleicy Ronha",
    };

    if (!supabase) return fallback;

    try {
      const { data: instRow } = await supabase
        .from("whatsapp_instances")
        .select("*")
        .eq("instance_name", resolvedName)
        .maybeSingle();

      const orgId = instRow?.org_id || DEFAULT_GLEICY_ORG_ID;

      const [{ data: orgRow }, { data: profRow }] = await Promise.all([
        supabase.from("organizations").select("*").eq("id", orgId).maybeSingle(),
        supabase
          .from("profiles")
          .select("id, name, role")
          .eq("org_id", orgId)
          .eq("is_active", true)
          .order("role", { ascending: true })
          .limit(1)
          .maybeSingle(),
      ]);

      const settings = (orgRow?.settings || {}) as Record<string, any>;
      const botConfig = {
        ...fallback.botConfig,
        ...((instRow?.bot_config || {}) as SalonBotConfig),
        aiEnabled: false, // Garantido false nesta fase determinística
      };

      return {
        id: instRow?.id,
        orgId,
        instanceName: resolvedName,
        salonName: orgRow?.name || fallback.salonName,
        salonCity: orgRow?.city || fallback.salonCity,
        salonState: orgRow?.state || fallback.salonState,
        salonAddress: orgRow?.address || `${orgRow?.city || fallback.salonCity} - ${orgRow?.state || fallback.salonState}`,
        salonPhone: orgRow?.phone || "",
        pixDiscountPercent: Number(settings.pixDiscountPercent ?? 5),
        maxParallelInPause: Number(settings.maxParallelInPause ?? 1),
        defaultConfirmationMessage: settings.defaultConfirmationMessage || undefined,
        connectionState: instRow?.connection_state || "open",
        botEnabled: instRow ? instRow.bot_enabled !== false : true,
        botConfig,
        defaultProfessionalId: profRow?.id || DEFAULT_GLEICY_PROFESSIONAL_ID,
        defaultProfessionalName: profRow?.name || fallback.defaultProfessionalName,
      };
    } catch {
      return fallback;
    }
  }

  /**
   * Atualiza o estado de conexão da instância no banco (chamado em connection.update).
   */
  public static async updateInstanceConnectionState(
    instanceName: string,
    state: string,
    client?: SupabaseClient | null
  ): Promise<void> {
    const supabase = this.getClient(client);
    if (!supabase) return;

    const nowIso = new Date().toISOString();
    const patch: Record<string, any> = {
      connection_state: state,
      updated_at: nowIso,
    };
    if (state === "open") patch.last_connected_at = nowIso;
    if (state === "close" || state === "refused") patch.last_disconnected_at = nowIso;

    await supabase
      .from("whatsapp_instances")
      .update(patch)
      .eq("instance_name", instanceName)
      .then(() => null, () => null);
  }

  /**
   * Obtém ou cria a sessão persistida de um contato.
   */
  public static async getOrCreateSession(
    orgId: string,
    instanceName: string,
    contactPhone: string,
    remoteJid: string,
    clientName?: string,
    client?: SupabaseClient | null
  ): Promise<WhatsAppSessionRecord> {
    const supabase = this.getClient(client);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + DEFAULT_SESSION_TTL_MS).toISOString();

    if (!supabase) {
      const key = sessionKey(instanceName, contactPhone);
      const existing = memorySessions.get(key);
      if (existing) {
        if (clientName && !existing.clientName) existing.clientName = clientName;
        return existing;
      }
      const created: WhatsAppSessionRecord = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        orgId,
        instanceName,
        contactPhone,
        remoteJid,
        clientName,
        currentState: "IDLE",
        context: {},
        expiresAt,
        updatedAt: now.toISOString(),
      };
      memorySessions.set(key, created);
      return created;
    }

    try {
      const { data: existing } = await supabase
        .from("whatsapp_sessions")
        .select("*")
        .eq("instance_name", instanceName)
        .eq("contact_phone", contactPhone)
        .maybeSingle();

      if (existing) {
        return this.mapSessionRow(existing);
      }

      const { data: inserted, error } = await supabase
        .from("whatsapp_sessions")
        .upsert(
          {
            org_id: orgId,
            instance_name: instanceName,
            contact_phone: contactPhone,
            remote_jid: remoteJid,
            client_name: clientName || null,
            current_state: "IDLE",
            context: {},
            expires_at: expiresAt,
            updated_at: now.toISOString(),
          },
          { onConflict: "instance_name,contact_phone" }
        )
        .select("*")
        .single();

      if (!error && inserted) {
        return this.mapSessionRow(inserted);
      }
    } catch (err) {
      console.warn("[WhatsAppSessionStore] Fallback para memória em getOrCreateSession:", err);
    }

    const key = sessionKey(instanceName, contactPhone);
    const fallbackSession: WhatsAppSessionRecord = memorySessions.get(key) || {
      id: `mem-${Date.now()}`,
      orgId,
      instanceName,
      contactPhone,
      remoteJid,
      clientName,
      currentState: "IDLE",
      context: {},
      expiresAt,
      updatedAt: now.toISOString(),
    };
    memorySessions.set(key, fallbackSession);
    return fallbackSession;
  }

  /**
   * Salva o novo estado e contexto da sessão.
   */
  public static async saveSession(
    session: WhatsAppSessionRecord,
    client?: SupabaseClient | null
  ): Promise<WhatsAppSessionRecord> {
    const supabase = this.getClient(client);
    const now = new Date();
    const updated: WhatsAppSessionRecord = {
      ...session,
      expiresAt: new Date(now.getTime() + DEFAULT_SESSION_TTL_MS).toISOString(),
      updatedAt: now.toISOString(),
    };

    memorySessions.set(sessionKey(session.instanceName, session.contactPhone), updated);

    if (!supabase) return updated;

    try {
      const { data } = await supabase
        .from("whatsapp_sessions")
        .upsert(
          {
            org_id: updated.orgId,
            instance_name: updated.instanceName,
            contact_phone: updated.contactPhone,
            remote_jid: updated.remoteJid,
            client_name: updated.clientName || null,
            current_state: updated.currentState,
            context: updated.context || {},
            human_takeover_until: updated.humanTakeoverUntil ?? null,
            human_takeover_reason: updated.humanTakeoverReason ?? null,
            last_inbound_at: updated.lastInboundAt ?? null,
            last_outbound_at: updated.lastOutboundAt ?? null,
            expires_at: updated.expiresAt,
            updated_at: updated.updatedAt,
          },
          { onConflict: "instance_name,contact_phone" }
        )
        .select("*")
        .single();

      if (data) {
        return this.mapSessionRow(data);
      }
    } catch (err) {
      console.warn("[WhatsAppSessionStore] Erro ao persistir sessão:", err);
    }

    return updated;
  }

  /**
   * Coloca a sessão em HUMAN_HANDOFF por X minutos (ex: resposta manual da Gleicy ou opção 6).
   */
  public static async setHumanTakeover(
    orgId: string,
    instanceName: string,
    contactPhone: string,
    remoteJid: string,
    minutes: number = DEFAULT_HUMAN_TAKEOVER_MINUTES,
    reason: string = "manual_from_me",
    client?: SupabaseClient | null
  ): Promise<WhatsAppSessionRecord> {
    const session = await this.getOrCreateSession(
      orgId,
      instanceName,
      contactPhone,
      remoteJid,
      undefined,
      client
    );

    const until = new Date(Date.now() + minutes * 60 * 1000).toISOString();
    return this.saveSession(
      {
        ...session,
        currentState: "HUMAN_HANDOFF",
        humanTakeoverUntil: until,
        humanTakeoverReason: reason,
      },
      client
    );
  }

  /**
   * Define estado especial proativo (ex: AWAITING_REMINDER_CONFIRM ou POST_CARE_FEEDBACK)
   * sem derrubar uma pausa humana ativa.
   */
  public static async setProactiveState(
    orgId: string,
    instanceName: string,
    contactPhone: string,
    state: BotState,
    contextPatch: Partial<WhatsAppSessionContext>,
    client?: SupabaseClient | null
  ): Promise<void> {
    const remoteJid = contactPhone.includes("@")
      ? contactPhone
      : `55${contactPhone.replace(/\D/g, "")}@s.whatsapp.net`;

    const session = await this.getOrCreateSession(
      orgId,
      instanceName,
      contactPhone,
      remoteJid,
      undefined,
      client
    );

    // Se a Gleicy estiver em atendimento humano ativo, guarda apenas o contexto sem tirar do handoff
    const inActiveHandoff =
      session.currentState === "HUMAN_HANDOFF" &&
      session.humanTakeoverUntil &&
      new Date(session.humanTakeoverUntil).getTime() > Date.now();

    await this.saveSession(
      {
        ...session,
        currentState: inActiveHandoff ? "HUMAN_HANDOFF" : state,
        context: {
          ...session.context,
          ...contextPatch,
        },
        lastOutboundAt: new Date().toISOString(),
      },
      client
    );
  }

  /**
   * Registra mensagem inbound com garantia de idempotência via (instance_name, external_message_id).
   * Retorna `isDuplicate: true` se este key.id já foi recebido antes.
   */
  public static async recordInboundIdempotent(
    params: {
      orgId: string;
      instanceName: string;
      sessionId?: string;
      externalMessageId?: string | null;
      contactPhone: string;
      messageType: InboundMessageType;
      contentText?: string;
      botStateBefore?: BotState;
      charCount?: number;
      estimatedTokens?: number;
      mediaDurationSeconds?: number;
      wouldTriggerAi?: boolean;
    },
    client?: SupabaseClient | null
  ): Promise<{ isDuplicate: boolean; logId?: string }> {
    const extId = params.externalMessageId?.trim() || null;
    if (extId) {
      const memKey = `${params.instanceName}::${extId}`;
      if (memoryProcessedMessageIds.has(memKey)) {
        return { isDuplicate: true };
      }
      memoryProcessedMessageIds.add(memKey);
    }

    const supabase = this.getClient(client);
    if (!supabase) return { isDuplicate: false };

    const charCount = params.charCount ?? (params.contentText || "").trim().length;
    const estimatedTokens = params.estimatedTokens ?? estimatePortugueseTokens(params.contentText);

    try {
      const { data, error } = await supabase
        .from("whatsapp_message_logs")
        .insert({
          org_id: params.orgId,
          instance_name: params.instanceName,
          session_id: params.sessionId && !params.sessionId.startsWith("mem-") ? params.sessionId : null,
          external_message_id: extId,
          direction: "inbound",
          contact_phone: params.contactPhone,
          message_type: params.messageType,
          content_text: params.contentText || null,
          bot_state_before: params.botStateBefore || null,
          delivery_status: "received",
          char_count: charCount,
          estimated_tokens: estimatedTokens,
          media_duration_seconds: params.mediaDurationSeconds || 0,
          would_trigger_ai: Boolean(params.wouldTriggerAi),
        })
        .select("id")
        .single();

      if (error) {
        // PostgreSQL unique_violation = 23505 => evento duplicado!
        if (error.code === "23505") {
          return { isDuplicate: true };
        }
        return { isDuplicate: false };
      }

      return { isDuplicate: false, logId: data?.id };
    } catch {
      return { isDuplicate: false };
    }
  }

  /**
   * Atualiza telemetria de intenção/IA no registro inbound após processamento do bot.
   */
  public static async updateInboundTelemetry(
    logId: string | undefined,
    patch: {
      matchedIntent?: string;
      botStateAfter?: BotState;
      wouldTriggerAi?: boolean;
    },
    client?: SupabaseClient | null
  ): Promise<void> {
    if (!logId) return;
    const supabase = this.getClient(client);
    if (!supabase) return;

    await supabase
      .from("whatsapp_message_logs")
      .update({
        matched_intent: patch.matchedIntent || null,
        bot_state_after: patch.botStateAfter || null,
        would_trigger_ai: Boolean(patch.wouldTriggerAi),
        delivery_status: "processed",
      })
      .eq("id", logId)
      .then(() => null, () => null);
  }

  /**
   * Verifica se um externalMessageId (key.id) foi enviado pelo próprio bot (evita loop em fromMe: true).
   */
  public static async isBotOutboundMessage(
    instanceName: string,
    externalMessageId?: string | null,
    client?: SupabaseClient | null
  ): Promise<boolean> {
    const extId = externalMessageId?.trim();
    if (!extId) return false;

    const memKey = `${instanceName}::${extId}`;
    if (memoryOutboundMessageIds.has(memKey)) return true;

    const supabase = this.getClient(client);
    if (!supabase) return false;

    try {
      const { data } = await supabase
        .from("whatsapp_message_logs")
        .select("id")
        .eq("instance_name", instanceName)
        .eq("external_message_id", extId)
        .eq("direction", "outbound")
        .maybeSingle();

      return Boolean(data?.id);
    } catch {
      return false;
    }
  }

  /**
   * Registra mensagem outbound enviada pelo bot/sistema.
   */
  public static async recordOutboundLog(
    params: {
      orgId: string;
      instanceName: string;
      sessionId?: string;
      externalMessageId?: string | null;
      contactPhone: string;
      contentText: string;
      botStateBefore?: BotState;
      botStateAfter?: BotState;
      matchedIntent?: string;
      deliveryStatus: "sent" | "failed";
      errorDetail?: string;
    },
    client?: SupabaseClient | null
  ): Promise<void> {
    const extId = params.externalMessageId?.trim() || null;
    if (extId) {
      memoryOutboundMessageIds.add(`${params.instanceName}::${extId}`);
    }

    const supabase = this.getClient(client);
    if (!supabase) return;

    await supabase
      .from("whatsapp_message_logs")
      .insert({
        org_id: params.orgId,
        instance_name: params.instanceName,
        session_id: params.sessionId && !params.sessionId.startsWith("mem-") ? params.sessionId : null,
        external_message_id: extId,
        direction: "outbound",
        contact_phone: params.contactPhone,
        message_type: "text",
        content_text: params.contentText,
        bot_state_before: params.botStateBefore || null,
        bot_state_after: params.botStateAfter || null,
        matched_intent: params.matchedIntent || null,
        delivery_status: params.deliveryStatus,
        error_detail: params.errorDetail || null,
        char_count: (params.contentText || "").trim().length,
        estimated_tokens: estimatePortugueseTokens(params.contentText),
      })
      .then(() => null, () => null);
  }

  /**
   * Reserva atomicamente uma chave de disparo (dispatch_key UNIQUE) antes de enviar notificação.
   * Retorna `claimed: false` se já foi disparado ou está em processamento.
   */
  public static async claimNotificationDispatch(
    params: {
      orgId: string;
      appointmentId?: string;
      proposalId?: string;
      dispatchType: WhatsAppDispatchType;
      dispatchKey: string;
      recipientPhone: string;
    },
    client?: SupabaseClient | null
  ): Promise<{ claimed: boolean; dispatchId?: string }> {
    if (memoryDispatchKeys.has(params.dispatchKey)) {
      return { claimed: false };
    }
    memoryDispatchKeys.add(params.dispatchKey);

    const supabase = this.getClient(client);
    if (!supabase) return { claimed: true };

    try {
      const { data, error } = await supabase
        .from("whatsapp_notification_dispatches")
        .insert({
          org_id: params.orgId,
          appointment_id: params.appointmentId || null,
          proposal_id: params.proposalId || null,
          dispatch_type: params.dispatchType,
          dispatch_key: params.dispatchKey,
          recipient_phone: params.recipientPhone,
          status: "pending",
        })
        .select("id")
        .single();

      if (error) {
        if (error.code === "23505") {
          return { claimed: false };
        }
        // Se tabela ainda não existe no ambiente local, permite envio sem quebrar
        return { claimed: true };
      }

      return { claimed: true, dispatchId: data?.id };
    } catch {
      return { claimed: true };
    }
  }

  public static async completeNotificationDispatch(
    dispatchKey: string,
    result: { success: boolean; messageId?: string; errorDetail?: string },
    client?: SupabaseClient | null
  ): Promise<void> {
    const supabase = this.getClient(client);
    if (!supabase) return;

    await supabase
      .from("whatsapp_notification_dispatches")
      .update({
        status: result.success ? "sent" : "failed",
        external_message_id: result.messageId || null,
        error_detail: result.errorDetail || null,
        sent_at: result.success ? new Date().toISOString() : null,
      })
      .eq("dispatch_key", dispatchKey)
      .then(() => null, () => null);
  }

  private static mapSessionRow(row: any): WhatsAppSessionRecord {
    return {
      id: row.id,
      orgId: row.org_id,
      instanceName: row.instance_name,
      contactPhone: row.contact_phone,
      remoteJid: row.remote_jid,
      clientName: row.client_name || undefined,
      currentState: (row.current_state || "IDLE") as BotState,
      context: (row.context || {}) as WhatsAppSessionContext,
      humanTakeoverUntil: row.human_takeover_until || null,
      humanTakeoverReason: row.human_takeover_reason || null,
      lastInboundAt: row.last_inbound_at || null,
      lastOutboundAt: row.last_outbound_at || null,
      expiresAt: row.expires_at || null,
      updatedAt: row.updated_at || undefined,
    };
  }
}
