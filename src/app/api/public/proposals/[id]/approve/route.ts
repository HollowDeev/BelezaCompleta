import { NextRequest, NextResponse } from "next/server";
import { approvePublicProposal } from "@/lib/publicServerActions";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { WhatsAppEventEngine } from "@/lib/whatsapp/eventEngine";
import { WhatsAppSessionStore } from "@/lib/whatsapp/sessionStore";
import { EvolutionWhatsAppService } from "@/lib/whatsapp/evolutionClient";
import { normalizeBrazilianPhone } from "@/lib/phone";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const body = await req.json().catch(() => ({}));
  const options =
    body && (typeof body.chosenDate === "string" || typeof body.chosenTime === "string")
      ? {
          chosenDate: typeof body.chosenDate === "string" ? body.chosenDate : undefined,
          chosenTime: typeof body.chosenTime === "string" ? body.chosenTime : undefined,
        }
      : undefined;

  const result = await approvePublicProposal(id, options);

  // Disparo best-effort via Evolution API (nunca bloqueia ou quebra a aprovação pública)
  if (result.status === 200 && result.body?.success) {
    try {
      const serverClient = createServerSupabaseClient();
      const { data: prop } = serverClient
        ? await serverClient
            .from("proposals")
            .select("org_id, client_name, client_phone, title")
            .eq("id", id)
            .maybeSingle()
        : { data: null };

      if (prop) {
        const instance = await WhatsAppSessionStore.resolveInstanceContext(undefined, serverClient);
        if (prop.client_phone) {
          await WhatsAppEventEngine.sendProposalApprovedConfirmation(
            {
              clientName: prop.client_name || "Cliente",
              clientPhone: prop.client_phone,
              proposalTitle: prop.title || "Proposta Personalizada",
              chosenDate: options?.chosenDate,
              chosenTime: options?.chosenTime,
              orgId: prop.org_id || instance.orgId,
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
            `🎉 *Proposta Aprovada pela Cliente!*\n👤 *Cliente:* ${prop.client_name}\n📜 *Proposta:* ${prop.title}\n🗓️ *Horário:* ${options?.chosenDate || "A definir"} ${options?.chosenTime || ""}`.trim(),
            instance.instanceName
          );
        }
      }
    } catch {
      // Silencioso para manter aprovação 100% resiliente
    }
  }

  return NextResponse.json(result.body, { status: result.status });
}
