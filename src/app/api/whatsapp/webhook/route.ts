import { NextRequest, NextResponse } from "next/server";
import { verifyWebhookSecret } from "@/lib/auth/serverAuth";
import { normalizeBrazilianPhone, phonesMatch } from "@/lib/phone";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { DeterministicWhatsAppBotEngine } from "@/lib/whatsapp/botEngine";
import {
  estimatePortugueseTokens,
  wouldMessageTriggerHybridAi,
} from "@/lib/whatsapp/aiCostEstimator";
import type { InboundMessageType } from "@/types/whatsapp";

function unwrapMessageObject(msg: any): any {
  if (!msg || typeof msg !== "object") return {};
  if (msg.ephemeralMessage?.message) return unwrapMessageObject(msg.ephemeralMessage.message);
  if (msg.viewOnceMessage?.message) return unwrapMessageObject(msg.viewOnceMessage.message);
  if (msg.viewOnceMessageV2?.message) return unwrapMessageObject(msg.viewOnceMessageV2.message);
  return msg;
}

function extractInboundContent(messageObj: any): {
  text: string;
  messageType: InboundMessageType;
  mediaDurationSeconds: number;
} {
  const msg = unwrapMessageObject(messageObj);

  if (msg.buttonsResponseMessage) {
    return {
      text:
        msg.buttonsResponseMessage.selectedDisplayText ||
        msg.buttonsResponseMessage.selectedButtonId ||
        "",
      messageType: "button_reply",
      mediaDurationSeconds: 0,
    };
  }

  if (msg.listResponseMessage) {
    return {
      text:
        msg.listResponseMessage.title ||
        msg.listResponseMessage.singleSelectReply?.selectedRowId ||
        "",
      messageType: "list_reply",
      mediaDurationSeconds: 0,
    };
  }

  if (msg.templateButtonReplyMessage) {
    return {
      text:
        msg.templateButtonReplyMessage.selectedDisplayText ||
        msg.templateButtonReplyMessage.selectedId ||
        "",
      messageType: "button_reply",
      mediaDurationSeconds: 0,
    };
  }

  if (msg.audioMessage || msg.ptt) {
    const secs = Number(msg.audioMessage?.seconds || 0);
    return {
      text: "",
      messageType: "audio",
      mediaDurationSeconds: Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0,
    };
  }

  if (msg.imageMessage) {
    return { text: msg.imageMessage.caption || "", messageType: "image", mediaDurationSeconds: 0 };
  }

  if (msg.videoMessage) {
    const secs = Number(msg.videoMessage?.seconds || 0);
    return {
      text: msg.videoMessage.caption || "",
      messageType: "video",
      mediaDurationSeconds: Number.isFinite(secs) && secs > 0 ? Math.round(secs) : 0,
    };
  }

  if (msg.documentMessage) {
    return { text: msg.documentMessage.caption || "", messageType: "document", mediaDurationSeconds: 0 };
  }

  if (msg.stickerMessage) {
    return { text: "", messageType: "sticker", mediaDurationSeconds: 0 };
  }

  const text = msg.conversation || msg.extendedTextMessage?.text || "";
  return { text, messageType: "text", mediaDurationSeconds: 0 };
}

function resolveContactIdentifiers(key: any, data: any): {
  remoteJid: string;
  contactPhone: string;
  replyTarget: string;
  ignoredReason?: string;
} {
  const remoteJid: string = String(key?.remoteJid || "").trim();

  if (
    !remoteJid ||
    remoteJid.endsWith("@g.us") ||
    remoteJid.endsWith("@newsletter") ||
    remoteJid === "status@broadcast"
  ) {
    return { remoteJid, contactPhone: "", replyTarget: "", ignoredReason: "ignored_non_individual" };
  }

  // Suporta @s.whatsapp.net e @lid (Evolution API v2.3.7 / Baileys)
  let rawPhoneCandidate = "";
  if (remoteJid.endsWith("@s.whatsapp.net")) {
    rawPhoneCandidate = remoteJid.replace(/@.*$/, "");
  } else if (remoteJid.endsWith("@lid")) {
    const altCandidates = [key?.remoteJidAlt, data?.senderPn, key?.participant];
    for (const candidate of altCandidates) {
      if (typeof candidate === "string" && candidate.includes("@s.whatsapp.net")) {
        rawPhoneCandidate = candidate.replace(/@.*$/, "");
        break;
      }
      if (typeof candidate === "string" && /^\d{10,15}$/.test(candidate.replace(/\D/g, ""))) {
        rawPhoneCandidate = candidate.replace(/\D/g, "");
        break;
      }
    }
  } else {
    return { remoteJid, contactPhone: "", replyTarget: "", ignoredReason: "ignored_unsupported_jid" };
  }

  const normalized = normalizeBrazilianPhone(rawPhoneCandidate);
  const contactPhone = normalized || remoteJid;
  const replyTarget = normalized ? normalized : remoteJid;

  return { remoteJid, contactPhone, replyTarget };
}

export async function POST(req: NextRequest) {
  const secretCheck = verifyWebhookSecret(req);
  if (!secretCheck.ok) {
    return NextResponse.json({ status: "unauthorized", error: secretCheck.error }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ status: "invalid_body" }, { status: 400 });
    }

    const event = String(body.event || body.type || "").toLowerCase();
    const data = body.data || body;
    const instanceName: string =
      body.instance || data?.instance || process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon";

    // 1. Atualização de status de conexão
    if (event === "connection.update" || event === "connection_update") {
      const state = String(data?.state || data?.status || "close");
      await WhatsAppSessionStore.updateInstanceConnectionState(instanceName, state);
      console.log(`[WhatsApp Webhook] Connection Update (${instanceName}):`, state);
      return NextResponse.json({ status: "connection_logged", instanceName, state });
    }

    // 2. Mensagens recebidas (messages.upsert)
    if (event === "messages.upsert" || event === "messages_upsert") {
      const messageRecord = data?.messages?.[0] || data;
      const messageObj = messageRecord?.message;
      const key = messageRecord?.key;

      if (!key || !messageObj) {
        return NextResponse.json({ status: "ignored_no_message" });
      }

      const externalMessageId: string | null = key.id ? String(key.id) : null;
      const resolved = resolveContactIdentifiers(key, data);

      if (resolved.ignoredReason) {
        return NextResponse.json({ status: resolved.ignoredReason });
      }

      // Modo de teste seguro (Whitelist): se WHATSAPP_TEST_ALLOWLIST estiver definida,
      // o bot ignora qualquer contato que não esteja explicitamente listado.
      const allowlistRaw = (process.env.WHATSAPP_TEST_ALLOWLIST || "").trim();
      if (allowlistRaw) {
        const allowedNumbers = allowlistRaw
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        const isAllowed = allowedNumbers.some((allowed) =>
          phonesMatch(resolved.contactPhone, allowed) ||
          resolved.remoteJid === allowed ||
          resolved.contactPhone === allowed
        );
        if (!isAllowed) {
          return NextResponse.json({
            status: "ignored_not_in_test_allowlist",
            contactPhone: resolved.contactPhone,
          });
        }
      }

      const instanceCtx = await WhatsAppSessionStore.resolveInstanceContext(instanceName);

      // 2a. Mensagens enviadas pelo próprio número (fromMe: true)
      if (key.fromMe) {
        const wasSentByBot = await WhatsAppSessionStore.isBotOutboundMessage(
          instanceCtx.instanceName,
          externalMessageId
        );
        if (wasSentByBot) {
          return NextResponse.json({ status: "ignored_bot_echo" });
        }

        // Resposta manual da profissional no aparelho -> ativa pausa humana persistida no banco
        await WhatsAppSessionStore.setHumanTakeover(
          instanceCtx.orgId,
          instanceCtx.instanceName,
          resolved.contactPhone,
          resolved.remoteJid,
          instanceCtx.botConfig.humanTakeoverMinutes || 480,
          "manual_from_me"
        );
        return NextResponse.json({ status: "human_takeover_activated" });
      }

      const { text, messageType, mediaDurationSeconds } = extractInboundContent(messageObj);

      // Ignora figurinhas sem contexto ou mensagens totalmente vazias de texto/mídia
      if (messageType === "sticker" || (messageType === "text" && !text.trim())) {
        return NextResponse.json({ status: "ignored_empty_or_sticker" });
      }

      // 2b. Garantia de idempotência por (instance_name, external_message_id) + telemetria
      const idempotency = await WhatsAppSessionStore.recordInboundIdempotent({
        orgId: instanceCtx.orgId,
        instanceName: instanceCtx.instanceName,
        externalMessageId,
        contactPhone: resolved.contactPhone,
        messageType,
        contentText: text,
        charCount: text.trim().length,
        estimatedTokens: estimatePortugueseTokens(text),
        mediaDurationSeconds,
        wouldTriggerAi: messageType === "audio",
      });

      if (idempotency.isDuplicate) {
        return NextResponse.json({ status: "duplicate_ignored" });
      }

      // 2c. Processa na máquina de estados determinística (sem IA)
      const result = await DeterministicWhatsAppBotEngine.handleMessage({
        instanceName: instanceCtx.instanceName,
        contactPhone: resolved.contactPhone,
        remoteJid: resolved.remoteJid,
        pushName: messageRecord?.pushName || data?.pushName,
        messageType,
        rawText: text,
        rawMessagePayload: messageRecord,
      });

      // Atualiza rastro de intenção e sinalizador de IA híbrida no log inbound
      await WhatsAppSessionStore.updateInboundTelemetry(idempotency.logId, {
        matchedIntent: result.matchedIntent,
        botStateAfter: result.stateAfter,
        wouldTriggerAi: wouldMessageTriggerHybridAi(messageType, result.matchedIntent),
      });

      // 2d. Envia resposta da cliente e registra log outbound (para evitar eco em fromMe)
      if (result.reply) {
        const sendRes = await EvolutionWhatsAppService.sendTextMessage(
          resolved.replyTarget,
          result.reply,
          instanceCtx.instanceName
        );
        await WhatsAppSessionStore.recordOutboundLog({
          orgId: instanceCtx.orgId,
          instanceName: instanceCtx.instanceName,
          sessionId: result.session.id,
          externalMessageId: sendRes.messageId || null,
          contactPhone: resolved.contactPhone,
          contentText: result.reply,
          botStateBefore: result.stateBefore,
          botStateAfter: result.stateAfter,
          matchedIntent: result.matchedIntent,
          deliveryStatus: sendRes.success ? "sent" : "failed",
          errorDetail: sendRes.errorDetail,
        });
      }

      // 2e. Notifica a profissional se necessário (evitando auto-loop com o próprio remetente)
      const notifyPhone = normalizeBrazilianPhone(
        instanceCtx.botConfig.handoffNotifyPhone || instanceCtx.salonPhone
      );
      if (
        result.notifyProfessionalText &&
        notifyPhone &&
        notifyPhone !== resolved.contactPhone
      ) {
        const notifyRes = await EvolutionWhatsAppService.sendTextMessage(
          notifyPhone,
          result.notifyProfessionalText,
          instanceCtx.instanceName
        );
        await WhatsAppSessionStore.recordOutboundLog({
          orgId: instanceCtx.orgId,
          instanceName: instanceCtx.instanceName,
          externalMessageId: notifyRes.messageId || null,
          contactPhone: notifyPhone,
          contentText: result.notifyProfessionalText,
          matchedIntent: "PROFESSIONAL_ALERT",
          deliveryStatus: notifyRes.success ? "sent" : "failed",
          errorDetail: notifyRes.errorDetail,
        });
      }

      return NextResponse.json({
        status: "processed",
        replied: Boolean(result.reply),
        intent: result.matchedIntent,
        stateAfter: result.stateAfter,
      });
    }

    return NextResponse.json({ status: "unhandled_event", event });
  } catch (error: any) {
    console.error("[WhatsApp Webhook] Error:", error);
    return NextResponse.json({ status: "error", message: error.message }, { status: 500 });
  }
}

export async function GET() {
  return NextResponse.json({ status: "ok", service: "Beleza Completa WhatsApp Webhook" });
}
