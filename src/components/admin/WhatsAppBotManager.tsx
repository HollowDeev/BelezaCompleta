"use client";

import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/lib/supabase/authContext";
import { formatBrazilianPhoneInput } from "@/lib/phone";
import type { SalonBotConfig } from "@/types/whatsapp";
import {
  Sparkles,
  Play,
  Users,
  Settings,
  History,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Clock,
  Phone,
  MapPin,
  CreditCard,
  Bell,
  MessageCircle,
} from "lucide-react";

interface SessionRow {
  id: string;
  contact_phone: string;
  client_name: string | null;
  current_state: string;
  human_takeover_until: string | null;
  human_takeover_reason: string | null;
  last_inbound_at: string | null;
  updated_at: string;
}

interface DispatchRow {
  id: string;
  dispatch_type: string;
  recipient_phone: string;
  status: string;
  sent_at: string | null;
  confirmed_at: string | null;
  created_at: string;
}

interface LogRow {
  id: string;
  direction: "inbound" | "outbound";
  contact_phone: string;
  message_type: string;
  content_text: string | null;
  matched_intent: string | null;
  delivery_status: string;
  created_at: string;
}

const STATE_LABELS: Record<string, { label: string; color: string }> = {
  HUMAN_HANDOFF: {
    label: "Aguardando Gleicy (Pausado)",
    color: "bg-amber-100 text-amber-900 border-amber-300",
  },
  AWAITING_REMINDER_CONFIRM: {
    label: "Aguardando Confirmação 24h",
    color: "bg-sky-100 text-sky-900 border-sky-300",
  },
  POST_CARE_FEEDBACK: {
    label: "Pós-Atendimento (Foto/Feedback)",
    color: "bg-pink-100 text-pink-900 border-pink-300",
  },
  TRIAGE_STEP: {
    label: "Preenchendo Triagem",
    color: "bg-purple-100 text-purple-900 border-purple-300",
  },
  MAIN_MENU: {
    label: "No Menu Principal",
    color: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  IDLE: {
    label: "Inativo / Concluído",
    color: "bg-stone-100 text-stone-600 border-stone-200",
  },
};

const DISPATCH_LABELS: Record<string, string> = {
  reminder_24h: "Lembrete 24h",
  reminder_2h: "Lembrete 2h",
  post_care_followup: "Pós-Atendimento (1h30)",
  proposal_sent: "Envio de Proposta",
  appointment_confirmed: "Confirmação de Horário",
  handoff_alert: "Alerta de Transbordo",
};

function formatShortTime(iso?: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function WhatsAppBotManager() {
  const { session } = useAuth();
  const [activeTab, setActiveTab] = useState<"conversas" | "config" | "historico">("conversas");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Config do Bot
  const [botEnabled, setBotEnabled] = useState(true);
  const [greetingText, setGreetingText] = useState("");
  const [businessHoursText, setBusinessHoursText] = useState(
    "Terça a Sábado, das 09h às 18h (com horário marcado)."
  );
  const [mapsUrl, setMapsUrl] = useState("");
  const [paymentInfoText, setPaymentInfoText] = useState(
    "Aceitamos Pix (com desconto especial), cartão de crédito/débito e dinheiro."
  );
  const [cancellationPolicyText, setCancellationPolicyText] = useState("");
  const [handoffNotifyPhone, setHandoffNotifyPhone] = useState("");
  const [humanTakeoverMinutes, setHumanTakeoverMinutes] = useState(480);
  const [reminder2hEnabled, setReminder2hEnabled] = useState(false);

  // Dados Operacionais
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [dispatches, setDispatches] = useState<DispatchRow[]>([]);
  const [logs, setLogs] = useState<LogRow[]>([]);

  const showFeedback = (text: string, type: "success" | "error" = "success") => {
    setFeedback({ type, text });
    setTimeout(() => setFeedback(null), 4000);
  };

  const getHeaders = useCallback(
    (json = false): Record<string, string> => {
      const h: Record<string, string> = {};
      if (json) h["Content-Type"] = "application/json";
      if (session?.access_token) h.Authorization = `Bearer ${session.access_token}`;
      return h;
    },
    [session?.access_token]
  );

  const loadAll = useCallback(async () => {
    if (!session?.access_token) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [cfgRes, sessRes] = await Promise.all([
        fetch("/api/whatsapp/config", { headers: getHeaders() }),
        fetch("/api/whatsapp/sessions", { headers: getHeaders() }),
      ]);

      if (cfgRes.ok) {
        const cfgData = await cfgRes.json();
        setBotEnabled(cfgData.botEnabled !== false);
        const bc: SalonBotConfig = cfgData.botConfig || {};
        setGreetingText(bc.greetingText || "");
        setBusinessHoursText(
          bc.businessHoursText || "Terça a Sábado, das 09h às 18h (com horário marcado)."
        );
        setMapsUrl(bc.mapsUrl || "");
        setPaymentInfoText(
          bc.paymentInfoText ||
            "Aceitamos Pix (com desconto especial), cartão de crédito/débito e dinheiro."
        );
        setCancellationPolicyText(bc.cancellationPolicyText || "");
        setHandoffNotifyPhone(bc.handoffNotifyPhone || "");
        setHumanTakeoverMinutes(bc.humanTakeoverMinutes || 480);
        setReminder2hEnabled(Boolean(bc.reminder2hEnabled));
      }

      if (sessRes.ok) {
        const sData = await sessRes.json();
        setSessions(sData.sessions || []);
        setDispatches(sData.dispatches || []);
        setLogs(sData.logs || []);
      }
    } catch {
      showFeedback("Não foi possível carregar os dados do bot.", "error");
    } finally {
      setLoading(false);
    }
  }, [session?.access_token, getHeaders]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleSaveConfig = async (e?: React.FormEvent, overrideEnabled?: boolean) => {
    if (e) e.preventDefault();
    setSaving(true);
    try {
      const nextEnabled = typeof overrideEnabled === "boolean" ? overrideEnabled : botEnabled;
      const res = await fetch("/api/whatsapp/config", {
        method: "PATCH",
        headers: getHeaders(true),
        body: JSON.stringify({
          botEnabled: nextEnabled,
          botConfig: {
            greetingText,
            businessHoursText,
            mapsUrl,
            paymentInfoText,
            cancellationPolicyText,
            handoffNotifyPhone,
            humanTakeoverMinutes: Number(humanTakeoverMinutes) || 480,
            reminder2hEnabled,
          },
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setBotEnabled(nextEnabled);
        showFeedback("Configurações do Bot salvas com sucesso!");
      } else {
        showFeedback(data.error || "Erro ao salvar configurações do bot.", "error");
      }
    } catch {
      showFeedback("Falha de comunicação ao salvar configurações.", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSessionBot = async (sessionId: string, action: "pause" | "resume") => {
    setTogglingId(sessionId);
    try {
      const res = await fetch(`/api/whatsapp/sessions/${sessionId}/toggle-bot`, {
        method: "POST",
        headers: getHeaders(true),
        body: JSON.stringify({ action, pauseMinutes: humanTakeoverMinutes }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setSessions((prev) =>
          prev.map((s) => (s.id === sessionId ? { ...s, ...data.session } : s))
        );
        showFeedback(
          action === "resume"
            ? "Bot reativado para esta cliente!"
            : "Bot pausado para esta cliente (atendimento humano)."
        );
      } else {
        showFeedback(data.error || "Não foi possível alterar o estado da conversa.", "error");
      }
    } catch {
      showFeedback("Erro de rede ao atualizar conversa.", "error");
    } finally {
      setTogglingId(null);
    }
  };

  const handoffSessions = sessions.filter((s) => {
    if (s.current_state !== "HUMAN_HANDOFF") return false;
    if (!s.human_takeover_until) return true;
    return new Date(s.human_takeover_until).getTime() > Date.now();
  });

  return (
    <div className="mt-6 pt-6 border-t border-[#E7DCCE] space-y-5">
      {/* Cabeçalho do Painel do Bot */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#FAF7F2] p-4 sm:p-5 rounded-2xl border border-[#D8D0BD]">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1D3D3C] text-[#C7A03A] flex items-center justify-center shrink-0 shadow-xs">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-editorial text-lg font-bold text-[#1D3D3C]">
                Painel de Gestão do Bot de Atendimento
              </h3>
              <span
                className={`text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full border ${
                  botEnabled
                    ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                    : "bg-amber-50 text-amber-800 border-amber-200"
                }`}
              >
                {botEnabled ? "Bot Ativo (Opções & Palavras-chave)" : "Bot Pausado Globalmente"}
              </span>
            </div>
            <p className="text-xs text-[#736455] mt-0.5">
              Controle o atendimento automático, assuma ou devolva conversas e personalize as respostas do salão.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 self-end sm:self-center">
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="p-2 rounded-xl border border-[#D8D0BD] bg-white hover:bg-[#EEE8DD] text-[#1D3D3C] transition-colors"
            title="Atualizar dados do bot"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => handleSaveConfig(undefined, !botEnabled)}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs ${
              botEnabled
                ? "bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100"
                : "bg-emerald-700 text-white hover:bg-emerald-800"
            }`}
          >
            {botEnabled ? (
              <>
                <Clock className="w-4 h-4" />
                <span>Pausar Bot</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                <span>Ativar Bot</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Feedback Toast Inline */}
      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Abas Internas do Painel do Bot */}
      <div className="flex items-center gap-2 border-b border-[#E7DCCE] pb-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab("conversas")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all whitespace-nowrap ${
            activeTab === "conversas"
              ? "bg-[#1D3D3C] text-white shadow-xs"
              : "bg-[#FAF7F2] text-[#736455] hover:bg-[#EEE8DD]"
          }`}
        >
          <Users className="w-3.5 h-3.5 text-[#C7A03A]" />
          <span>Conversas &amp; Transbordo</span>
          {handoffSessions.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-[#1D3D3C] text-[10px] font-extrabold">
              {handoffSessions.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("config")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all whitespace-nowrap ${
            activeTab === "config"
              ? "bg-[#1D3D3C] text-white shadow-xs"
              : "bg-[#FAF7F2] text-[#736455] hover:bg-[#EEE8DD]"
          }`}
        >
          <Settings className="w-3.5 h-3.5 text-[#C7A03A]" />
          <span>Personalizar Respostas &amp; FAQ</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("historico")}
          className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all whitespace-nowrap ${
            activeTab === "historico"
              ? "bg-[#1D3D3C] text-white shadow-xs"
              : "bg-[#FAF7F2] text-[#736455] hover:bg-[#EEE8DD]"
          }`}
        >
          <History className="w-3.5 h-3.5 text-[#C7A03A]" />
          <span>Disparos &amp; Logs ({dispatches.length})</span>
        </button>
      </div>

      {/* ABA 1: CONVERSAS & TRANSBORDO HUMANO */}
      {activeTab === "conversas" && (
        <div className="space-y-4">
          {handoffSessions.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50/80 border border-amber-200 space-y-3">
              <div className="flex items-center gap-2 text-amber-900">
                <Bell className="w-4 h-4 text-amber-700" />
                <h4 className="text-xs font-bold uppercase tracking-wider">
                  Clientes Aguardando Atendimento Humano ({handoffSessions.length})
                </h4>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {handoffSessions.map((s) => (
                  <div
                    key={s.id}
                    className="p-3.5 rounded-xl bg-white border border-amber-200 flex items-center justify-between gap-3 shadow-2xs"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#1D3D3C] truncate">
                        {s.client_name || formatBrazilianPhoneInput(s.contact_phone) || s.contact_phone}
                      </p>
                      <p className="text-[11px] text-[#736455]">
                        {formatBrazilianPhoneInput(s.contact_phone) || s.contact_phone}
                      </p>
                      <p className="text-[10px] text-amber-800 mt-1">
                        Pausado até {formatShortTime(s.human_takeover_until)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={togglingId === s.id}
                      onClick={() => handleToggleSessionBot(s.id, "resume")}
                      className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold flex items-center gap-1 shrink-0 transition-colors disabled:opacity-50"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>Retomar Bot</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#736455]">
              Conversas Recentes no Bot ({sessions.length})
            </h4>

            {sessions.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-[#D8D0BD] bg-[#FAF7F2]/60 text-center text-xs text-[#736455]">
                Nenhuma conversa registrada ainda. Assim que uma cliente mandar mensagem no WhatsApp conectado, ela aparecerá aqui.
              </div>
            ) : (
              <div className="divide-y divide-[#E7DCCE] rounded-2xl border border-[#D8D0BD] bg-white overflow-hidden">
                {sessions.map((s) => {
                  const isPaused =
                    s.current_state === "HUMAN_HANDOFF" &&
                    (!s.human_takeover_until ||
                      new Date(s.human_takeover_until).getTime() > Date.now());
                  const badge = STATE_LABELS[s.current_state] || {
                    label: s.current_state,
                    color: "bg-stone-100 text-stone-700 border-stone-200",
                  };

                  return (
                    <div
                      key={s.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#FAF7F2]/50 transition-colors"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-bold text-[#1D3D3C]">
                            {s.client_name || "Cliente WhatsApp"}
                          </span>
                          <span className="text-[11px] font-mono text-[#736455]">
                            {formatBrazilianPhoneInput(s.contact_phone) || s.contact_phone}
                          </span>
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${badge.color}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <p className="text-[10px] text-stone-400">
                          Última atividade: {formatShortTime(s.last_inbound_at || s.updated_at)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isPaused ? (
                          <button
                            type="button"
                            disabled={togglingId === s.id}
                            onClick={() => handleToggleSessionBot(s.id, "resume")}
                            className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-[11px] font-bold flex items-center gap-1 transition-colors"
                          >
                            <Play className="w-3.5 h-3.5" />
                            <span>Retomar Bot</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={togglingId === s.id}
                            onClick={() => handleToggleSessionBot(s.id, "pause")}
                            className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 text-[11px] font-bold flex items-center gap-1 transition-colors"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>Pausar Bot</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ABA 2: PERSONALIZAR RESPOSTAS & FAQ */}
      {activeTab === "config" && (
        <form onSubmit={(e) => handleSaveConfig(e)} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                Saudação Inicial Personalizada (opcional)
              </label>
              <textarea
                rows={2}
                value={greetingText}
                onChange={(e) => setGreetingText(e.target.value)}
                placeholder="Deixe vazio para usar a saudação padrão automática com o nome da cliente."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                <Clock className="w-3.5 h-3.5 text-[#AD841D]" />
                <span>Horários de Funcionamento (FAQ)</span>
              </label>
              <input
                type="text"
                value={businessHoursText}
                onChange={(e) => setBusinessHoursText(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#AD841D]" />
                <span>Link do Google Maps (FAQ Endereço)</span>
              </label>
              <input
                type="url"
                value={mapsUrl}
                onChange={(e) => setMapsUrl(e.target.value)}
                placeholder="https://maps.google.com/..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                <CreditCard className="w-3.5 h-3.5 text-[#AD841D]" />
                <span>Formas de Pagamento (FAQ)</span>
              </label>
              <input
                type="text"
                value={paymentInfoText}
                onChange={(e) => setPaymentInfoText(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              />
            </div>

            <div>
              <label className="flex items-center gap-1.5 text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                <Phone className="w-3.5 h-3.5 text-[#AD841D]" />
                <span>WhatsApp para Alertas da Gleicy (Transbordo/Triagem)</span>
              </label>
              <input
                type="text"
                value={handoffNotifyPhone}
                onChange={(e) => setHandoffNotifyPhone(e.target.value)}
                placeholder="Ex: (11) 99999-8888 (use um número diferente do conectado para receber alertas)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[#2D1914] uppercase tracking-wider mb-1.5">
                Tempo de Pausa Automática (Atendimento Humano)
              </label>
              <select
                value={humanTakeoverMinutes}
                onChange={(e) => setHumanTakeoverMinutes(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D0BD] bg-[#FAF7F2] text-xs text-[#1D3D3C] focus:bg-white focus:border-[#C7A03A] outline-none"
              >
                <option value={120}>2 horas</option>
                <option value={240}>4 horas</option>
                <option value={480}>8 horas (Recomendado)</option>
                <option value={720}>12 horas</option>
                <option value={1440}>24 horas</option>
              </select>
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-xl bg-[#FAF7F2] border border-[#D8D0BD]">
              <div>
                <p className="text-xs font-bold text-[#1D3D3C]">Lembrete Extra 2h Antes</p>
                <p className="text-[11px] text-[#736455]">
                  Além do lembrete de 24h, enviar um lembrete rápido no dia do horário.
                </p>
              </div>
              <input
                type="checkbox"
                checked={reminder2hEnabled}
                onChange={(e) => setReminder2hEnabled(e.target.checked)}
                className="w-4 h-4 accent-[#1D3D3C]"
              />
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              className="px-6 py-2.5 rounded-xl text-xs font-bold text-[#2D1914] gold-gradient hover:opacity-95 shadow-md flex items-center gap-2 transition-all disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? "Salvando..." : "Salvar Configurações do Bot"}</span>
            </button>
          </div>
        </form>
      )}

      {/* ABA 3: HISTÓRICO DE DISPAROS & LOGS */}
      {activeTab === "historico" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#736455]">
              Últimos Disparos Automáticos (Lembretes &amp; Eventos)
            </h4>
            {dispatches.length === 0 ? (
              <div className="p-5 rounded-xl border border-dashed border-[#D8D0BD] bg-[#FAF7F2]/60 text-xs text-[#736455] text-center">
                Nenhum disparo automático registrado ainda.
              </div>
            ) : (
              <div className="divide-y divide-[#E7DCCE] rounded-xl border border-[#D8D0BD] bg-white max-h-80 overflow-y-auto">
                {dispatches.map((d) => (
                  <div key={d.id} className="p-3 text-xs flex items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-[#1D3D3C]">
                        {DISPATCH_LABELS[d.dispatch_type] || d.dispatch_type}
                      </p>
                      <p className="text-[11px] text-[#736455]">
                        {formatBrazilianPhoneInput(d.recipient_phone) || d.recipient_phone} •{" "}
                        {formatShortTime(d.sent_at || d.created_at)}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {d.confirmed_at && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                          Confirmado ✅
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          d.status === "sent"
                            ? "bg-emerald-50 text-emerald-700"
                            : d.status === "failed"
                              ? "bg-rose-50 text-rose-700"
                              : "bg-amber-50 text-amber-700"
                        }`}
                      >
                        {d.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-[#736455]">
              Últimas Mensagens Processadas pelo Bot
            </h4>
            {logs.length === 0 ? (
              <div className="p-5 rounded-xl border border-dashed border-[#D8D0BD] bg-[#FAF7F2]/60 text-xs text-[#736455] text-center">
                Nenhum log de conversa registrado ainda.
              </div>
            ) : (
              <div className="divide-y divide-[#E7DCCE] rounded-xl border border-[#D8D0BD] bg-white max-h-80 overflow-y-auto">
                {logs.map((l) => (
                  <div key={l.id} className="p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#1D3D3C] flex items-center gap-1">
                        <MessageCircle className="w-3 h-3 text-[#C7A03A]" />
                        {l.direction === "inbound" ? "Cliente" : "Bot"} •{" "}
                        {formatBrazilianPhoneInput(l.contact_phone) || l.contact_phone}
                      </span>
                      <span className="text-[10px] text-stone-400">
                        {formatShortTime(l.created_at)}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#736455] line-clamp-2">
                      {l.content_text || `[${l.message_type}]`}
                    </p>
                    {l.matched_intent && (
                      <span className="inline-block text-[10px] font-mono bg-[#FAF7F2] px-1.5 py-0.5 rounded border border-[#E7DCCE] text-[#80611F]">
                        {l.matched_intent}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
