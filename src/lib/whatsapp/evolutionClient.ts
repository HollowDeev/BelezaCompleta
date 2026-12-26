/**
 * Cliente de Integração com a Evolution API v2.3.7 (Docker local ou VPS)
 * Suporta múltiplas instâncias (multi-tenant) mantendo retrocompatibilidade com a instância padrão.
 */

import { isPlaceholderBrazilianPhone, normalizeBrazilianPhone } from "@/lib/phone";

export interface EvolutionConfig {
  apiUrl?: string;
  apiKey?: string;
  instanceName?: string;
}

export interface EvolutionInstanceStatus {
  instanceName: string;
  state: "open" | "connecting" | "close" | "refused";
  qrcode?: string;
}

export interface EvolutionSendResult {
  success: boolean;
  messageId?: string;
  errorCode?: string;
  errorDetail?: string;
}

export interface EvolutionMediaPayload {
  mediaType: "image" | "video" | "document" | "audio";
  mediaUrl: string;
  caption?: string;
  fileName?: string;
  mimetype?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

const resolveApiUrl = (config?: EvolutionConfig) =>
  (config?.apiUrl || process.env.EVOLUTION_API_URL || "http://localhost:8080").replace(/\/+$/, "");

const resolveApiKey = (config?: EvolutionConfig) =>
  config?.apiKey || process.env.EVOLUTION_API_KEY || "GleicySalonSecureApiKey2026";

const resolveInstanceName = (instanceNameOrConfig?: string | EvolutionConfig): string => {
  if (typeof instanceNameOrConfig === "string" && instanceNameOrConfig.trim()) {
    return instanceNameOrConfig.trim();
  }
  if (typeof instanceNameOrConfig === "object" && instanceNameOrConfig?.instanceName?.trim()) {
    return instanceNameOrConfig.instanceName.trim();
  }
  return process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon";
};

const resolveConfig = (instanceNameOrConfig?: string | EvolutionConfig): Required<EvolutionConfig> => {
  const cfg = typeof instanceNameOrConfig === "object" ? instanceNameOrConfig : undefined;
  return {
    apiUrl: resolveApiUrl(cfg),
    apiKey: resolveApiKey(cfg),
    instanceName: resolveInstanceName(instanceNameOrConfig),
  };
};

const resolveWebhookUrl = (): string => {
  if (process.env.WHATSAPP_WEBHOOK_URL?.trim()) {
    return process.env.WHATSAPP_WEBHOOK_URL.trim();
  }
  const siteUrl = (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    ""
  ).replace(/\/+$/, "");

  if (siteUrl && !siteUrl.includes("localhost") && !siteUrl.includes("127.0.0.1")) {
    return `${siteUrl}/api/whatsapp/webhook`;
  }
  return "http://host.docker.internal:3000/api/whatsapp/webhook";
};

const resolveWebhookSecret = (): string =>
  (
    process.env.EVOLUTION_WEBHOOK_SECRET ||
    process.env.WHATSAPP_WEBHOOK_SECRET ||
    process.env.EVOLUTION_API_KEY ||
    ""
  ).trim();

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  return fetch(url, { ...init, signal });
}

export class EvolutionWhatsAppService {
  private static getHeaders(apiKey: string): Record<string, string> {
    return {
      "Content-Type": "application/json",
      apikey: apiKey,
    };
  }

  /**
   * Garante que o telefone esteja no formato internacional para envio (ex: 5511999998888)
   * ou preserva um JID @lid válido para resposta direta na Evolution v2.3.7.
   */
  public static sanitizePhone(phone: string): string {
    const raw = (phone || "").trim();
    if (!raw) return "";

    if (raw.endsWith("@lid")) {
      return raw;
    }

    const clean = raw.replace(/\D/g, "");
    if (!clean) return "";

    const brDigits = normalizeBrazilianPhone(clean);
    if (brDigits.length < 10 || isPlaceholderBrazilianPhone(brDigits)) {
      return "";
    }

    if (clean.length === 10 || clean.length === 11) {
      return "55" + clean;
    }
    return clean;
  }

  /**
   * Obtém o status da conexão da instância
   */
  public static async getConnectionState(
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<EvolutionInstanceStatus> {
    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const url = `${apiUrl}/instance/connectionState/${instanceName}`;
    try {
      const res = await fetchWithTimeout(url, { headers: this.getHeaders(apiKey) });
      if (!res.ok) {
        return { instanceName, state: "close" };
      }
      const data = await res.json();
      const state = (data?.instance?.state || data?.state || "close") as EvolutionInstanceStatus["state"];
      return { instanceName, state };
    } catch (err) {
      console.warn("Evolution API connectionState error:", err);
      return { instanceName, state: "close" };
    }
  }

  /**
   * Configura o webhook por instância na Evolution API v2.3.7 com header secreto.
   */
  public static async setWebhook(
    instanceNameOrConfig?: string | EvolutionConfig,
    webhookUrl?: string,
    secret?: string
  ): Promise<{ success: boolean; errorDetail?: string }> {
    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const targetUrl = webhookUrl || resolveWebhookUrl();
    const webhookSecret = secret ?? resolveWebhookSecret();

    const url = `${apiUrl}/webhook/set/${instanceName}`;
    const headersMap: Record<string, string> = {};
    if (webhookSecret) {
      headersMap["x-webhook-secret"] = webhookSecret;
    }

    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: this.getHeaders(apiKey),
        body: JSON.stringify({
          webhook: {
            enabled: true,
            url: targetUrl,
            webhookByEvents: false,
            webhookBase64: false,
            headers: headersMap,
            events: ["MESSAGES_UPSERT", "MESSAGES_UPDATE", "CONNECTION_UPDATE"],
          },
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { success: false, errorDetail: `HTTP ${res.status}: ${errText}` };
      }

      return { success: true };
    } catch (err: any) {
      return { success: false, errorDetail: err?.message || "Erro ao configurar webhook" };
    }
  }

  /**
   * Cria ou conecta à instância do salão e retorna o QR Code se desconectado.
   * Se a instância já estiver "open", garante webhook atualizado e retorna state "open".
   */
  public static async getOrConnectInstance(
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<{ success: boolean; state: string; qrcode?: string; instanceName?: string }> {
    const config = resolveConfig(instanceNameOrConfig);
    const { apiUrl, apiKey, instanceName } = config;

    try {
      // 0. Verifica se a instância já está conectada ("open")
      const currentState = await this.getConnectionState(config);
      if (currentState.state === "open") {
        await this.setWebhook(config).catch(() => null);
        return {
          success: true,
          state: "open",
          instanceName,
        };
      }

      // 1. Tenta buscar o QR code direto da instância existente
      const connectUrl = `${apiUrl}/instance/connect/${instanceName}`;
      const connectRes = await fetchWithTimeout(connectUrl, { headers: this.getHeaders(apiKey) });

      if (connectRes.ok) {
        const connectData = await connectRes.json();
        const connectedState = connectData?.instance?.state || connectData?.state;
        if (connectedState === "open") {
          await this.setWebhook(config).catch(() => null);
          return { success: true, state: "open", instanceName };
        }
        const base64 = connectData?.base64 || connectData?.qrcode?.base64;
        if (base64) {
          await this.setWebhook(config).catch(() => null);
          return {
            success: true,
            state: "connecting",
            qrcode: base64,
            instanceName,
          };
        }
      }

      // 2. Se a instância não existe ainda, cria a instância com as configs do salão
      const createUrl = `${apiUrl}/instance/create`;
      const createRes = await fetchWithTimeout(createUrl, {
        method: "POST",
        headers: this.getHeaders(apiKey),
        body: JSON.stringify({
          instanceName,
          token: apiKey,
          qrcode: true,
          integration: "WHATSAPP-BAILEYS",
        }),
      });

      if (createRes.ok) {
        const createData = await createRes.json();
        await this.setWebhook(config).catch(() => null);
        const qrcode = createData?.base64 || createData?.qrcode?.base64 || createData?.hash?.base64;
        if (qrcode) {
          return {
            success: true,
            state: "connecting",
            qrcode,
            instanceName,
          };
        }
      }

      // 3. Tenta uma nova chamada de connect caso a criação tenha inicializado a sessão
      const retryRes = await fetchWithTimeout(connectUrl, { headers: this.getHeaders(apiKey) });
      if (retryRes.ok) {
        const retryData = await retryRes.json();
        await this.setWebhook(config).catch(() => null);
        const retryState = retryData?.instance?.state || retryData?.state || "connecting";
        return {
          success: true,
          state: retryState,
          qrcode: retryData?.base64 || retryData?.qrcode?.base64,
          instanceName,
        };
      }

      return { success: false, state: "close", instanceName };
    } catch (err: any) {
      console.error("Evolution API getOrConnectInstance error:", err);
      return { success: false, state: "close", instanceName };
    }
  }

  /**
   * Desconecta e remove completamente a sincronização da instância
   */
  public static async disconnectInstance(
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<{ success: boolean; message?: string }> {
    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    try {
      const logoutUrl = `${apiUrl}/instance/logout/${instanceName}`;
      await fetchWithTimeout(logoutUrl, {
        method: "DELETE",
        headers: this.getHeaders(apiKey),
      }).catch(() => null);

      const deleteUrl = `${apiUrl}/instance/delete/${instanceName}`;
      const deleteRes = await fetchWithTimeout(deleteUrl, {
        method: "DELETE",
        headers: this.getHeaders(apiKey),
      });

      if (deleteRes.ok || deleteRes.status === 404) {
        return { success: true, message: "Sincronização do WhatsApp removida com sucesso." };
      }

      const errDetail = await deleteRes.text().catch(() => "");
      return {
        success: false,
        message: `Falha ao remover instância (HTTP ${deleteRes.status}): ${errDetail || "erro desconhecido"}`,
      };
    } catch (err: any) {
      console.error("Evolution API disconnectInstance error:", err);
      return { success: false, message: err?.message || "Erro ao desconectar instância." };
    }
  }

  /**
   * Envia uma mensagem de texto simples para um número ou JID @lid
   */
  public static async sendTextMessage(
    phone: string,
    text: string,
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<EvolutionSendResult> {
    const target = this.sanitizePhone(phone);
    if (!target || !text.trim()) {
      return { success: false, errorCode: "INVALID_INPUT", errorDetail: "Telefone ou texto inválido." };
    }

    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const url = `${apiUrl}/message/sendText/${instanceName}`;
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: this.getHeaders(apiKey),
        body: JSON.stringify({
          number: target,
          text: text.trim(),
          delay: 1200,
        }),
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        console.warn("Falha ao enviar mensagem via Evolution API:", res.status, errJson);
        return {
          success: false,
          errorCode: `HTTP_${res.status}`,
          errorDetail: typeof errJson === "object" ? JSON.stringify(errJson) : String(errJson),
        };
      }

      const data = await res.json();
      return { success: true, messageId: data?.key?.id };
    } catch (err: any) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      console.error("Erro em sendTextMessage Evolution API:", err);
      return {
        success: false,
        errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        errorDetail: err?.message || "Erro de rede ao enviar mensagem.",
      };
    }
  }

  /**
   * Envia mídia (imagem, vídeo, documento ou áudio) via Evolution API
   */
  public static async sendMediaMessage(
    phone: string,
    payload: EvolutionMediaPayload,
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<EvolutionSendResult> {
    const target = this.sanitizePhone(phone);
    if (!target || !payload.mediaUrl) {
      return { success: false, errorCode: "INVALID_INPUT", errorDetail: "Telefone ou URL de mídia ausente." };
    }

    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const url = `${apiUrl}/message/sendMedia/${instanceName}`;
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: this.getHeaders(apiKey),
        body: JSON.stringify({
          number: target,
          mediatype: payload.mediaType,
          mimetype: payload.mimetype,
          caption: payload.caption || "",
          media: payload.mediaUrl,
          fileName: payload.fileName,
          delay: 1200,
        }),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { success: false, errorCode: `HTTP_${res.status}`, errorDetail: errText };
      }

      const data = await res.json();
      return { success: true, messageId: data?.key?.id };
    } catch (err: any) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return {
        success: false,
        errorCode: isTimeout ? "TIMEOUT" : "NETWORK_ERROR",
        errorDetail: err?.message || "Erro ao enviar mídia.",
      };
    }
  }

  /**
   * Baixa mídia recebida em base64 (ex: fotos de triagem ou pós-atendimento)
   */
  public static async downloadMediaBase64(
    messageKeyOrFullMessage: Record<string, any>,
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<{ success: boolean; base64?: string; mimetype?: string; errorDetail?: string }> {
    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const url = `${apiUrl}/chat/getBase64FromMediaMessage/${instanceName}`;
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: "POST",
          headers: this.getHeaders(apiKey),
          body: JSON.stringify({
            message: messageKeyOrFullMessage,
            convertToMp4: false,
          }),
        },
        15_000
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        return { success: false, errorDetail: `HTTP ${res.status}: ${errText}` };
      }

      const data = await res.json();
      return {
        success: true,
        base64: data?.base64,
        mimetype: data?.mimetype || "image/jpeg",
      };
    } catch (err: any) {
      return { success: false, errorDetail: err?.message || "Erro ao baixar mídia." };
    }
  }

  /**
   * Verifica se um número possui conta ativa no WhatsApp
   */
  public static async checkWhatsAppNumber(
    phone: string,
    instanceNameOrConfig?: string | EvolutionConfig
  ): Promise<{ exists: boolean; jid?: string }> {
    const target = this.sanitizePhone(phone);
    if (!target || target.endsWith("@lid")) {
      return { exists: false };
    }

    const { apiUrl, apiKey, instanceName } = resolveConfig(instanceNameOrConfig);
    const url = `${apiUrl}/chat/whatsappNumbers/${instanceName}`;
    try {
      const res = await fetchWithTimeout(url, {
        method: "POST",
        headers: this.getHeaders(apiKey),
        body: JSON.stringify({ numbers: [target] }),
      });
      if (!res.ok) return { exists: false };
      const data = await res.json();
      const first = Array.isArray(data) ? data[0] : data?.[0];
      return {
        exists: Boolean(first?.exists),
        jid: first?.jid,
      };
    } catch {
      return { exists: false };
    }
  }
}
