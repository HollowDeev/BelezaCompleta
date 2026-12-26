import { NextRequest, NextResponse } from "next/server";
import { createPublicPreReservation } from "@/lib/publicServerActions";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { normalizeBrazilianPhone } from "@/lib/phone";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Corpo da requisição inválido." }, { status: 400 });
  }

  const result = await createPublicPreReservation(body);

  if (result.status === 200 && result.body?.preReservation) {
    try {
      const pre = result.body.preReservation;
      const instance = await WhatsAppSessionStore.resolveInstanceContext();
      if (pre.clientPhone) {
        await EvolutionWhatsAppService.sendTextMessage(
          pre.clientPhone,
          `🗓️ *Pré-Reserva Recebida!*\n\nOlá, ${(pre.clientName || "Querida").split(" ")[0]}! Recebemos seu interesse para *${pre.serviceName || "atendimento"}* no *${instance.salonName}*. Assim que surgir disponibilidade, entraremos em contato! ✨`,
          instance.instanceName
        );
      }
      const notifyPhone = normalizeBrazilianPhone(
        instance.botConfig.handoffNotifyPhone || instance.salonPhone
      );
      if (notifyPhone) {
        await EvolutionWhatsAppService.sendTextMessage(
          notifyPhone,
          `🗓️ *Nova Pré-Reserva pelo Site!*\n👤 *Cliente:* ${pre.clientName} (${pre.clientPhone || ""})\n💇‍♀️ *Serviço:* ${pre.serviceName || "Atendimento"}`,
          instance.instanceName
        );
      }
    } catch {
      // Best-effort
    }
  }

  return NextResponse.json(result.body, { status: result.status });
}
