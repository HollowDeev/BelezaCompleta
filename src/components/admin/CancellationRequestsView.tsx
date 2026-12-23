"use client";

import { useState, useEffect, useMemo } from "react";
import { CancellationRequest, CancellationRequestStatus } from "@/types/cancellation";
import {
  buildCancellationWhatsAppMessage,
  formatTimeUntilAppointment,
} from "@/lib/cancellationRequests";
import { formatBRL, generateWhatsAppLink } from "@/lib/utils";
import { formatBrazilianPhoneInput } from "@/lib/phone";
import { supabase, isSupabaseConfigured } from "@/lib/supabase/client";
import {
  XCircle,
  CheckCircle2,
  Clock,
  Calendar,
  Phone,
  User,
  MessageCircle,
  AlertTriangle,
  RefreshCw,
  Send,
} from "lucide-react";

interface CancellationRequestsViewProps {
  requests: CancellationRequest[];
  onRefresh: () => Promise<void> | void;
  reviewerName?: string;
}

export function CancellationRequestsView({
  requests,
  onRefresh,
  reviewerName = "Gleicy Ronha",
}: CancellationRequestsViewProps) {
  const [filterStatus, setFilterStatus] = useState<"all" | CancellationRequestStatus>("pending");
  const [responsesById, setResponsesById] = useState<Record<string, string>>({});
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [now, setNow] = useState<Date>(() => new Date());
  const [toast, setToast] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [lastWhatsappById, setLastWhatsappById] = useState<
    Record<string, { link: string; message: string; apiSent?: boolean }>
  >({});

  // Atualiza a contagem regressiva automaticamente a cada 30 segundos
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  const showToast = (text: string, type: "success" | "error" = "success") => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4500);
  };

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === "pending").length,
    [requests]
  );

  const filteredRequests = useMemo(() => {
    const list =
      filterStatus === "all"
        ? [...requests]
        : requests.filter((r) => r.status === filterStatus);

    return list.sort((a, b) => {
      if (a.status === "pending" && b.status === "pending") {
        const ca = formatTimeUntilAppointment(a.appointmentDate, a.appointmentStartTime, now);
        const cb = formatTimeUntilAppointment(b.appointmentDate, b.appointmentStartTime, now);
        return ca.diffMs - cb.diffMs;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [requests, filterStatus, now]);

  const formatDateBr = (dateStr?: string) => {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || "—";
    const [y, m, d] = dateStr.split("-");
    return `${d}/${m}/${y}`;
  };

  const getAuthHeaders = async (): Promise<Record<string, string>> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isSupabaseConfigured && supabase) {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    }
    return headers;
  };

  const handleDecision = async (
    req: CancellationRequest,
    decision: "approved" | "rejected",
    sendWhatsappViaApi = false
  ) => {
    setProcessingId(req.id);
    const adminResponse = (responsesById[req.id] ?? "").trim();

    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/dashboard/cancellations", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          requestId: req.id,
          decision,
          adminResponse,
          reviewedBy: reviewerName,
          sendWhatsappViaApi,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        showToast(data?.error || "Não foi possível registrar a decisão.", "error");
        return;
      }

      if (data.whatsappLink) {
        setLastWhatsappById((prev) => ({
          ...prev,
          [req.id]: {
            link: data.whatsappLink,
            message: data.whatsappMessage || "",
            apiSent: Boolean(data.whatsappApiSent),
          },
        }));
      }

      showToast(
        decision === "approved"
          ? "Cancelamento aprovado e horário liberado na agenda!"
          : "Solicitação recusada e resposta salva no perfil da cliente.",
        "success"
      );
      await onRefresh();
    } catch (err) {
      console.error("Erro ao processar solicitação de cancelamento:", err);
      showToast("Erro de conexão ao processar solicitação.", "error");
    } finally {
      setProcessingId(null);
    }
  };

  const handleResendWhatsApp = async (req: CancellationRequest) => {
    setProcessingId(req.id);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/dashboard/cancellations", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          requestId: req.id,
          action: "resend_whatsapp",
          sendWhatsappViaApi: true,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        showToast(data?.error || "Não foi possível reenviar a mensagem pelo WhatsApp.", "error");
        return;
      }

      if (data.whatsappLink) {
        setLastWhatsappById((prev) => ({
          ...prev,
          [req.id]: {
            link: data.whatsappLink,
            message: data.whatsappMessage || "",
            apiSent: Boolean(data.whatsappApiSent),
          },
        }));
      }

      showToast(
        data.whatsappApiSent
          ? "Mensagem reenviada via Evolution API com sucesso!"
          : "Mensagem preparada! API offline — use o botão de WhatsApp ao lado.",
        "success"
      );
    } catch (err) {
      console.error("Erro ao reenviar mensagem de cancelamento:", err);
      showToast("Erro de conexão ao reenviar pelo WhatsApp.", "error");
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-2xl shadow-lg border text-xs font-bold flex items-center gap-2 ${
            toast.type === "success"
              ? "bg-emerald-900 text-white border-emerald-700"
              : "bg-rose-900 text-white border-rose-700"
          }`}
        >
          {toast.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-300" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-300" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Cabeçalho */}
      <div className="bg-white rounded-3xl p-6 border border-[#E7DCCE] shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-widest font-extrabold text-[#80611F] bg-amber-50 px-2.5 py-0.5 rounded-full border border-amber-200">
              Realtime Sync
            </span>
            {pendingCount > 0 && (
              <span className="text-[10px] font-bold bg-rose-100 text-rose-800 px-2.5 py-0.5 rounded-full border border-rose-200 animate-pulse">
                {pendingCount} pendente{pendingCount > 1 ? "s" : ""}
              </span>
            )}
          </div>
          <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#1D3D3C] mt-1.5">
            Pedidos de Cancelamento
          </h2>
          <p className="text-xs text-[#736455]">
            Acompanhe em tempo real as justificativas das clientes, quanto tempo falta até o horário e responda pelo perfil e WhatsApp.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center bg-[#FAF7F2] p-1 rounded-2xl border border-[#E7DCCE] text-xs">
            {(
              [
                { id: "pending", label: `Pendentes (${pendingCount})` },
                { id: "approved", label: "Aprovados" },
                { id: "rejected", label: "Recusados" },
                { id: "all", label: "Todos" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setFilterStatus(tab.id)}
                className={`px-3 py-1.5 rounded-xl font-bold transition-all ${
                  filterStatus === tab.id
                    ? "bg-[#1D3D3C] text-white shadow-2xs"
                    : "text-stone-600 hover:text-stone-900"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onRefresh()}
            className="p-2.5 rounded-xl bg-[#FAF7F2] hover:bg-[#EEE8DD] border border-[#E7DCCE] text-[#1D3D3C] transition-all"
            title="Atualizar lista"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Lista de Solicitações */}
      {filteredRequests.length === 0 ? (
        <div className="bg-white rounded-3xl p-10 border border-dashed border-[#D8D0BD] text-center space-y-2">
          <CheckCircle2 className="w-8 h-8 text-emerald-700 mx-auto opacity-70" />
          <h3 className="font-bold text-sm text-[#1D3D3C]">
            Nenhum pedido de cancelamento neste filtro
          </h3>
          <p className="text-xs text-[#736455]">
            Novos pedidos enviados pelas clientes aparecerão aqui automaticamente em tempo real.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredRequests.map((req) => {
            const countdown = formatTimeUntilAppointment(
              req.appointmentDate,
              req.appointmentStartTime,
              now
            );

            const urgencyClass =
              countdown.urgency === "critical"
                ? "bg-rose-50 text-rose-800 border-rose-200"
                : countdown.urgency === "warning"
                  ? "bg-amber-50 text-amber-900 border-amber-200"
                  : countdown.urgency === "expired"
                    ? "bg-stone-100 text-stone-600 border-stone-200"
                    : "bg-emerald-50 text-emerald-800 border-emerald-200";

            const savedWhatsapp = lastWhatsappById[req.id];
            const previewMsg =
              savedWhatsapp?.message ||
              buildCancellationWhatsAppMessage(
                req,
                req.status === "rejected" ? "rejected" : "approved",
                responsesById[req.id] ?? req.adminResponse
              );
            const whatsappHref =
              savedWhatsapp?.link || generateWhatsAppLink(req.clientPhone, previewMsg);

            return (
              <div
                key={req.id}
                className="bg-white rounded-3xl p-5 sm:p-6 border border-[#E7DCCE] shadow-xs space-y-4 flex flex-col justify-between"
              >
                <div className="space-y-3">
                  {/* Topo: Status + Contagem Regressiva */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`text-[11px] font-bold px-3 py-1 rounded-full border flex items-center gap-1.5 ${urgencyClass}`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{countdown.label}</span>
                    </span>

                    <span
                      className={`text-[10px] uppercase font-extrabold px-2.5 py-1 rounded-full border ${
                        req.status === "pending"
                          ? "bg-amber-50 text-amber-900 border-amber-200"
                          : req.status === "approved"
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                            : "bg-rose-50 text-rose-800 border-rose-200"
                      }`}
                    >
                      {req.status === "pending"
                        ? "Aguardando Decisão"
                        : req.status === "approved"
                          ? "Aprovado & Cancelado"
                          : "Recusado"}
                    </span>
                  </div>

                  {/* Dados da Cliente e Agendamento */}
                  <div className="space-y-1">
                    <h3 className="font-bold text-base text-[#1D3D3C]">
                      {req.appointmentServiceTitle || "Atendimento Personalizado"}
                    </h3>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600">
                      <span className="flex items-center gap-1 font-semibold text-[#1D3D3C]">
                        <User className="w-3.5 h-3.5 text-[#C7A03A]" />
                        {req.clientName}
                      </span>
                      <span className="flex items-center gap-1">
                        <Phone className="w-3.5 h-3.5 text-[#C7A03A]" />
                        {formatBrazilianPhoneInput(req.clientPhone)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600 pt-0.5">
                      <span className="flex items-center gap-1 font-semibold text-[#1D3D3C]">
                        <Calendar className="w-3.5 h-3.5 text-[#C7A03A]" />
                        {formatDateBr(req.appointmentDate)} às{" "}
                        {req.appointmentStartTime || "—"}
                      </span>
                      {typeof req.appointmentPrice === "number" && (
                        <span className="font-bold text-[#1D3D3C]">
                          {formatBRL(req.appointmentPrice)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Justificativa da Cliente */}
                  <div className="p-3.5 rounded-2xl bg-[#FAF7F2] border border-[#E7DCCE] space-y-1">
                    <span className="text-[10px] uppercase tracking-wider font-bold text-[#80611F] block">
                      Justificativa da Cliente
                    </span>
                    <p className="text-xs sm:text-sm text-[#2D1914] leading-relaxed">
                      “{req.reason}”
                    </p>
                  </div>

                  {/* Resposta da Gleicy */}
                  {req.status === "pending" ? (
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-bold text-[#1D3D3C] flex items-center gap-1.5">
                        <MessageCircle className="w-3.5 h-3.5 text-[#C7A03A]" />
                        Resposta para a cliente (visível no perfil dela e no WhatsApp)
                      </label>
                      <textarea
                        rows={2}
                        value={responsesById[req.id] ?? ""}
                        onChange={(e) =>
                          setResponsesById((prev) => ({
                            ...prev,
                            [req.id]: e.target.value,
                          }))
                        }
                        placeholder="Ex: Tudo bem! Cancelamos seu horário desta vez. Quando quiser reagendar, me avise."
                        className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0BD] text-xs text-[#1D3D3C] focus:outline-none focus:ring-2 focus:ring-[#C7A03A]"
                      />
                    </div>
                  ) : (
                    req.adminResponse && (
                      <div className="p-3 rounded-2xl bg-emerald-50/60 border border-emerald-200/80 text-xs text-[#1D3D3C] space-y-0.5">
                        <span className="text-[10px] uppercase font-bold text-emerald-800 block">
                          Sua Resposta Registrada
                        </span>
                        <p>{req.adminResponse}</p>
                      </div>
                    )
                  )}
                </div>

                {/* Ações */}
                <div className="pt-3 border-t border-[#E7DCCE]/70 flex flex-wrap items-center gap-2">
                  {req.status === "pending" ? (
                    <>
                      <button
                        type="button"
                        disabled={processingId === req.id}
                        onClick={() => handleDecision(req, "approved")}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Aprovar &amp; Cancelar</span>
                      </button>
                      <button
                        type="button"
                        disabled={processingId === req.id}
                        onClick={() => handleDecision(req, "rejected")}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Recusar</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <a
                        href={whatsappHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 py-2.5 px-4 rounded-xl bg-[#1D3D3C] hover:bg-[#16302f] text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all"
                      >
                        <MessageCircle className="w-3.5 h-3.5 text-[#C7A03A]" />
                        <span>Enviar Resposta no WhatsApp</span>
                      </a>
                      <button
                        type="button"
                        disabled={processingId === req.id}
                        onClick={() => handleResendWhatsApp(req)}
                        className="py-2.5 px-3 rounded-xl bg-[#FAF7F2] hover:bg-[#EEE8DD] text-[#1D3D3C] border border-[#D8D0BD] font-bold text-xs flex items-center gap-1.5 transition-all disabled:opacity-50"
                        title="Tentar envio direto pela Evolution API"
                      >
                        <Send className="w-3.5 h-3.5 text-emerald-700" />
                        <span>API</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
