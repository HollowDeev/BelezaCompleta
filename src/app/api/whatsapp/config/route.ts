import { NextRequest, NextResponse } from "next/server";
import { requireStaffAuth } from "@/lib/auth/serverAuth";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import type { SalonBotConfig } from "@/types/whatsapp";

export async function GET(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const serverClient = createServerSupabaseClient();
    const instanceName = process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon";
    const ctx = await WhatsAppSessionStore.resolveInstanceContext(instanceName, serverClient);

    return NextResponse.json({
      success: true,
      instanceName: ctx.instanceName,
      orgId: ctx.orgId,
      connectionState: ctx.connectionState,
      botEnabled: ctx.botEnabled,
      botConfig: ctx.botConfig,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Erro ao carregar configurações do bot." },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireStaffAuth(req);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ success: false, error: "Payload inválido." }, { status: 400 });
    }

    const serverClient = createServerSupabaseClient();
    if (!serverClient) {
      return NextResponse.json(
        { success: false, error: "Supabase server client não configurado." },
        { status: 503 }
      );
    }

    const instanceName = process.env.EVOLUTION_INSTANCE_NAME || "gleicy-salon";
    const current = await WhatsAppSessionStore.resolveInstanceContext(instanceName, serverClient);

    const incomingConfig = (body.botConfig || {}) as Partial<SalonBotConfig>;
    const mergedConfig: SalonBotConfig = {
      ...current.botConfig,
      greetingText:
        typeof incomingConfig.greetingText === "string"
          ? incomingConfig.greetingText.trim()
          : current.botConfig.greetingText,
      businessHoursText:
        typeof incomingConfig.businessHoursText === "string"
          ? incomingConfig.businessHoursText.trim()
          : current.botConfig.businessHoursText,
      mapsUrl:
        typeof incomingConfig.mapsUrl === "string"
          ? incomingConfig.mapsUrl.trim()
          : current.botConfig.mapsUrl,
      paymentInfoText:
        typeof incomingConfig.paymentInfoText === "string"
          ? incomingConfig.paymentInfoText.trim()
          : current.botConfig.paymentInfoText,
      cancellationPolicyText:
        typeof incomingConfig.cancellationPolicyText === "string"
          ? incomingConfig.cancellationPolicyText.trim()
          : current.botConfig.cancellationPolicyText,
      handoffNotifyPhone:
        typeof incomingConfig.handoffNotifyPhone === "string"
          ? incomingConfig.handoffNotifyPhone.trim()
          : current.botConfig.handoffNotifyPhone,
      humanTakeoverMinutes:
        typeof incomingConfig.humanTakeoverMinutes === "number" &&
        incomingConfig.humanTakeoverMinutes >= 15 &&
        incomingConfig.humanTakeoverMinutes <= 1440
          ? Math.round(incomingConfig.humanTakeoverMinutes)
          : current.botConfig.humanTakeoverMinutes || 480,
      reminder2hEnabled:
        typeof incomingConfig.reminder2hEnabled === "boolean"
          ? incomingConfig.reminder2hEnabled
          : Boolean(current.botConfig.reminder2hEnabled),
      aiEnabled: false,
    };

    const botEnabled =
      typeof body.botEnabled === "boolean" ? body.botEnabled : current.botEnabled;

    const { data, error } = await serverClient
      .from("whatsapp_instances")
      .upsert(
        {
          org_id: auth.orgId,
          instance_name: instanceName,
          bot_enabled: botEnabled,
          bot_config: mergedConfig,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "instance_name" }
      )
      .select("*")
      .single();

    if (error) {
      return NextResponse.json(
        { success: false, error: error.message || "Falha ao salvar configuração do bot." },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      botEnabled: data.bot_enabled,
      botConfig: data.bot_config,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || "Erro interno ao atualizar bot." },
      { status: 500 }
    );
  }
}
