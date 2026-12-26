import { NextRequest, NextResponse } from "next/server";
import { createPublicTriageSubmission } from "@/lib/publicServerActions";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { normalizeBrazilianPhone } from "@/lib/phone";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Corpo da requisição inválido." }, { status: 400 });
  }

  const result = await createPublicTriageSubmission(body);

  if (result.status === 200 && result.body?.submission) {
    try {
      const sub = result.body.submission;
      const instance = await WhatsAppSessionStore.resolveInstanceContext();
      if (sub.clientPhone) {
        await WhatsAppEventEngine.sendTriageReceivedConfirmation(
          {
            clientName: sub.clientName,
            clientPhone: sub.clientPhone,
            serviceTitle: sub.serviceTitle,
            orgId: sub.orgId || instance.orgId,
          },
          {
            instanceName: instance.instanceName,
            salonName: instance.salonName,
            professionalName: instance.defaultProfessionalName,
          }
        );
      }

      const notifyPhone = normalizeBrazilianPhone(
        instance.botConfig.handoffNotifyPhone || instance.salonPhone
      );
      if (notifyPhone) {
        await EvolutionWhatsAppService.sendTextMessage(
          notifyPhone,
          `📋 *Nova Triagem Recebida pelo Site!*\n👤 *Cliente:* ${sub.clientName} (${sub.clientPhone || ""})\n💇‍♀️ *Serviço:* ${sub.serviceTitle || "Avaliação Capilar"}`,
          instance.instanceName
        );
      }
    } catch {
      // Best-effort
    }
  }

  return NextResponse.json(result.body, { status: result.status });
}
