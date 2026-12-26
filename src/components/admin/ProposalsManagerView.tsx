"use client";

import { useState } from "react";
import { LuxuryProposal } from "@/types/proposal";
import { formatBRL, generateWhatsAppLink } from "@/lib/utils";
import { generateProposalWhatsAppMessage } from "@/lib/proposals/sharing";
import { useAuth } from "@/lib/supabase/authContext";
import {
  FileText,
  Copy,
  Share2,
  CheckCircle2,
  Clock,
  Sparkles,
  ExternalLink,
  Edit3,
  TrendingUp,
  Percent,
  MessageCircle,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  AlertTriangle,
} from "lucide-react";

interface ProposalsManagerViewProps {
  proposals: LuxuryProposal[];
  onViewProposal: (proposalId: string) => void;
  onEditProposal?: (proposal: LuxuryProposal) => void;
  onDeleteProposal?: (proposalId: string) => Promise<void> | void;
  onCreateManualProposal?: () => void;
}

export function ProposalsManagerView({
  proposals,
  onViewProposal,
  onEditProposal,
  onDeleteProposal,
  onCreateManualProposal,
}: ProposalsManagerViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingProposalId, setDeletingProposalId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);

  const formatFirstViewed = (isoString?: string) => {
    if (!isoString) return "";
    try {
      const d = new Date(isoString);
      const day = String(d.getDate()).padStart(2, "0");
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const hours = String(d.getHours()).padStart(2, "0");
      const minutes = String(d.getMinutes()).padStart(2, "0");
      return `${day}/${month} às ${hours}:${minutes}`;
    } catch {
      return isoString;
    }
  };

  const handleCopyLink = (proposalId: string) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const url = `${origin}/proposta/${proposalId}`;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(url);
    }
    setCopiedId(proposalId);
    setTimeout(() => setCopiedId(null), 2500);
  };

  const approvedCount = proposals.filter((p) => p.status === "approved").length;
  const totalCount = proposals.length;
  const conversionRate = totalCount > 0 ? Math.round((approvedCount / totalCount) * 100) : 0;

  const { session } = useAuth();
  const [sendingProposalId, setSendingProposalId] = useState<string | null>(null);
  const [sentProposalId, setSentProposalId] = useState<string | null>(null);

  const handleSendProposalViaBot = async (prop: LuxuryProposal, fallbackUrl: string) => {
    if (!prop.clientPhone) return;
    setSendingProposalId(prop.id);
    let sentViaApi = false;
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
      const res = await fetch("/api/whatsapp/send-proposal", {
        method: "POST",
        headers,
        body: JSON.stringify({ proposalId: prop.id, proposal: prop }),
      });
      const data = await res.json().catch(() => ({}));
      sentViaApi = Boolean(res.ok && data?.success);
    } catch {
      sentViaApi = false;
    } finally {
      setSendingProposalId(null);
    }

    if (sentViaApi) {
      setSentProposalId(prop.id);
      setTimeout(() => setSentProposalId((prev) => (prev === prop.id ? null : prev)), 3000);
    } else if (typeof window !== "undefined") {
      window.open(fallbackUrl, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <div data-tutorial="proposals-manager" className="bg-white/85 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-8 border border-[#D8D0BD] shadow-xs space-y-5 sm:space-y-6 relative overflow-hidden">
      {/* Topo da Gestão de Propostas */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 border-b border-[#D8D0BD]/70 pb-5">
        <div>
          <span className="text-[10px] uppercase tracking-widest text-[#80611F] font-bold block">
            Central Comercial Gleicy Ronha
          </span>

          <h2 className="text-xl sm:text-2xl font-bold text-[#1D3D3C] font-sans">
            Propostas Comerciais Personalizadas
          </h2>

          {/* Grafismo Oficial 1 - Linha Orgânica Dourada */}
          <div className="relative w-36 sm:w-44 h-2.5 my-1.5 opacity-80 pointer-events-none">
            <img
              src="/brand/Grafismos/linha-grafismo-1.png"
              alt=""
              className="w-full h-full object-contain object-left"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
          {/* Botão de Criação de Proposta Manual */}
          {onCreateManualProposal && (
            <button
              data-tutorial="proposals-new-manual-btn"
              onClick={onCreateManualProposal}
              className="w-full sm:w-auto justify-center px-4 py-2.5 sm:py-2 bg-[#1D3D3C] hover:bg-[#152e2d] text-white rounded-2xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-sm border border-[#C7A03A]/50 shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 text-[#D9B85F]" />
              <span>+ Nova Proposta Manual</span>
            </button>
          )}

          {/* Indicadores Comerciais Rápidos */}
          <div className="grid grid-cols-3 sm:flex items-center gap-2 sm:gap-3 bg-[#FAF7F2] p-1.5 px-3 rounded-2xl border border-[#D8D0BD] w-full sm:w-auto">
            <div className="text-center px-2">
              <span className="text-[10px] text-[#736455] uppercase font-semibold block">Total</span>
              <span className="text-xs font-bold text-[#1D3D3C]">{totalCount}</span>
            </div>
            <div className="h-6 w-px bg-[#D8D0BD]" />
            <div className="text-center px-2">
              <span className="text-[10px] text-emerald-800 uppercase font-semibold block">Aprovadas</span>
              <span className="text-xs font-bold text-emerald-800">{approvedCount}</span>
            </div>
            <div className="h-6 w-px bg-[#D8D0BD]" />
            <div className="text-center px-2">
              <span className="text-[10px] text-[#80611F] uppercase font-semibold block">Conversão</span>
              <span className="text-xs font-bold text-[#80611F]">{conversionRate}%</span>
            </div>
          </div>
        </div>
      </div>

      {/* LISTAGEM DE PROPOSTAS */}
      {proposals.length === 0 ? (
        <div className="py-12 text-center text-xs text-[#736455] bg-[#FAF7F2] rounded-2xl border border-dashed border-[#D8D0BD] space-y-3">
          <p>
            Nenhuma proposta comercial gerada ainda. Acesse a <strong>Fila de Triagens</strong> para criar propostas para clientes que responderam ao questionário, ou crie uma proposta manual avulsa.
          </p>
          {onCreateManualProposal && (
            <div>
              <button
                onClick={onCreateManualProposal}
                className="px-4 py-2 bg-[#1D3D3C] text-white rounded-xl font-bold text-xs inline-flex items-center gap-2 hover:bg-[#152e2d] transition-all shadow-xs border border-[#C7A03A]/40 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-[#D9B85F]" />
                <span>+ Nova Proposta Manual</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {proposals.map((prop) => {
            const isApproved = prop.status === "approved";
            const firstViewed = prop.firstViewedAt || (prop as any).first_viewed_at;
            const origin = typeof window !== "undefined" ? window.location.origin : "";
            const proposalUrl = `${origin}/proposta/${prop.id}`;
            const shareText = generateProposalWhatsAppMessage(prop, origin);
            const whatsappUrl = generateWhatsAppLink(prop.clientPhone, shareText);

            return (
              <div
                key={prop.id}
                className="p-5 sm:p-6 rounded-2xl border border-[#D8D0BD] bg-[#FCF5EB]/60 hover:bg-[#FCF5EB] transition-all flex flex-col justify-between shadow-2xs hover:border-[#C7A03A]"
              >
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="font-bold text-base text-[#1D3D3C]">{prop.clientName}</span>
                    {isApproved ? (
                      <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300">
                        Aprovada ✓
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]/50">
                        Aguardando Aceite
                      </span>
                    )}
                  </div>

                  {/* Indicador de Visualização / Primeiro Acesso (R7.4) */}
                  <div className="mb-2.5">
                    {firstViewed ? (
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                        <Eye className="w-3 h-3 text-emerald-600 shrink-0" />
                        <span>Visualizada pela cliente em {formatFirstViewed(firstViewed)}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-medium px-2.5 py-0.5 rounded-full bg-stone-50 text-stone-500 border border-stone-200">
                        <EyeOff className="w-3 h-3 text-stone-400 shrink-0" />
                        <span>Ainda não visualizada</span>
                      </span>
                    )}
                  </div>

                  <p className="text-xs font-semibold text-[#80611F] mb-1">{prop.subtitle}</p>
                  <p className="text-[11px] text-[#736455] line-clamp-2 mb-4 leading-relaxed">
                    {prop.projectOverview}
                  </p>

                  {/* Resumo de Valores */}
                  <div className="p-3.5 rounded-xl bg-white border border-[#D8D0BD] flex items-center justify-between text-xs mb-4">
                    <div>
                      <span className="text-[#736455] text-[11px] block">Condição Especial:</span>
                      <span className="font-bold text-sm text-[#1D3D3C]">
                        {formatBRL(prop.totalWithDiscount)}
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="text-[10px] uppercase font-bold text-[#80611F] block">
                        No Pix à vista:
                      </span>
                      <span className="font-bold text-sm text-emerald-800">
                        {formatBRL(prop.pixTotal)}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Ações da Proposta */}
                <div className="pt-3 border-t border-[#D8D0BD]/70 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => onViewProposal(prop.id)}
                      className="px-3 py-1.5 text-xs font-bold text-white brand-green-gradient border border-[#C7A03A]/40 rounded-xl flex items-center space-x-1 shadow-xs hover:opacity-95"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-[#D9B85F]" />
                      <span>Ver Proposta &amp; PDF</span>
                    </button>

                    {onEditProposal && (
                      <button
                        onClick={() => onEditProposal(prop)}
                        className="px-3 py-1.5 text-xs font-semibold text-[#1D3D3C] bg-white hover:bg-[#EEE8DD] border border-[#D8D0BD] rounded-xl flex items-center space-x-1 transition-all"
                        title="Editar valores, módulos ou mensagens desta proposta"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-[#C7A03A]" />
                        <span>Editar</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center space-x-1.5">
                    <a
                      href={`/proposta/${prop.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-2 rounded-xl bg-white text-stone-600 hover:bg-stone-100 border border-[#E7DCCE]"
                      title="Abrir página web da cliente em nova aba"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-[#C59B27]" />
                    </a>

                    <button
                      type="button"
                      disabled={sendingProposalId === prop.id || !prop.clientPhone}
                      onClick={() => handleSendProposalViaBot(prop, whatsappUrl)}
                      className={`px-3 py-1.5 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-all shadow-2xs disabled:opacity-50 ${
                        sentProposalId === prop.id
                          ? "bg-emerald-700 text-white"
                          : "bg-emerald-600 hover:bg-emerald-700 text-white"
                      }`}
                      title="Enviar proposta automaticamente pelo bot do WhatsApp (fallback para WhatsApp Web)"
                    >
                      {sentProposalId === prop.id ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Enviado!</span>
                        </>
                      ) : (
                        <>
                          <MessageCircle className="w-3.5 h-3.5 fill-white" />
                          <span>{sendingProposalId === prop.id ? "Enviando..." : "WhatsApp"}</span>
                        </>
                      )}
                    </button>

                    <button
                      onClick={() => handleCopyLink(prop.id)}
                      className="p-2 rounded-xl bg-white text-stone-600 hover:bg-stone-100 border border-[#E7DCCE] relative"
                      title="Copiar link web da proposta"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      {copiedId === prop.id && (
                        <span className="absolute -top-7 left-1/2 -translate-x-1/2 bg-[#2D1914] text-white text-[10px] font-bold px-2 py-0.5 rounded shadow-md whitespace-nowrap">
                          Link copiado!
                        </span>
                      )}
                    </button>
                    {onDeleteProposal && (
                      <button
                        onClick={() => setDeletingProposalId(prop.id)}
                        className="p-2 rounded-xl bg-white text-stone-600 hover:text-rose-600 hover:bg-rose-50 border border-[#E7DCCE] hover:border-rose-200 transition-all"
                        title="Excluir ou cancelar esta proposta"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal de Confirmação de Exclusão de Proposta */}
      {deletingProposalId && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden">
          <div className="bg-white rounded-t-[28px] sm:rounded-3xl rounded-b-none sm:rounded-b-3xl max-w-sm w-full p-5 pb-8 sm:p-6 shadow-2xl border-t border-x sm:border border-rose-200 animate-slide-up-sheet text-center">
            <div className="w-12 h-1.5 bg-[#D8D0BD] rounded-full mx-auto -mt-1 mb-3 sm:hidden shrink-0" />
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-3">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="font-bold text-base text-[#1D3D3C] mb-1">
              Excluir esta Proposta?
            </h3>
            <p className="text-xs text-[#736455] mb-5 leading-relaxed">
              Tem certeza que deseja apagar esta proposta? O link enviado para a cliente deixará de ser acessível.
            </p>
            <div className="flex items-center justify-center space-x-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setDeletingProposalId(null)}
                className="px-4 py-2 text-xs font-semibold text-[#736455] hover:bg-[#FAF7F2] rounded-xl border border-[#D8D0BD] transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={async () => {
                  if (!onDeleteProposal || !deletingProposalId) return;
                  setIsDeleting(true);
                  try {
                    await onDeleteProposal(deletingProposalId);
                    setDeletingProposalId(null);
                  } finally {
                    setIsDeleting(false);
                  }
                }}
                className="px-5 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-xs active:scale-95 flex items-center gap-1.5"
              >
                {isDeleting ? "Excluindo..." : "Sim, Excluir"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
