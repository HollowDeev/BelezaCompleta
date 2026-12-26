"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { Appointment } from "@/types/appointment";
import { TriageSubmission } from "@/types/triage";
import { ServiceItem } from "@/types/service";
import { formatBRL, generateWhatsAppLink, parseHHmmToMinutes } from "@/lib/utils";
import { isValidBrazilianPhone } from "@/lib/phone";
import { LinearTimelineMaster } from "@/components/admin/LinearTimelineMaster";
import confetti from "canvas-confetti";
import { playSuccessTone } from "@/lib/sound/chime";
import {
  Sparkles,
  AlertCircle,
  Plus,
  FileText,
  TrendingUp,
  CheckCircle2,
  Edit3,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Calendar,
  Zap,
  MessageCircle,
  ClipboardList,
} from "lucide-react";

interface DayOperationViewProps {
  appointments: Appointment[];
  triageSubmissions: TriageSubmission[];
  services: ServiceItem[];
  selectedDate: string;
  onDateChange: (date: string) => void;
  onOpenNewAppointment: () => void;
  onOpenQuickProposal: (submission?: TriageSubmission) => void;
  onViewProposal: (proposalId: string) => void;
  onConfirmAppointment?: (appointment: Appointment) => void;
  onEditAppointment?: (appointment: Appointment) => void;
  dailyTargetRevenue?: number;
}

export function DayOperationView({
  appointments,
  triageSubmissions,
  selectedDate,
  onDateChange,
  onOpenNewAppointment,
  onOpenQuickProposal,
  onViewProposal,
  onConfirmAppointment,
  onEditAppointment,
  dailyTargetRevenue = 1500,
}: DayOperationViewProps) {
  const [mobileOperationTab, setMobileOperationTab] = useState<"lista" | "regua">("lista");
  const [showPendingConfirmations, setShowPendingConfirmations] = useState(false);
  const [expandedAptSteps, setExpandedAptSteps] = useState<Record<string, boolean>>({});

  // Filtra e ordena agendamentos reais do dia selecionado
  const todayAppointments = useMemo(() => {
    return appointments
      .filter(
        (a) =>
          a.date === selectedDate &&
          a.status !== "cancelled" &&
          a.status !== "pending_proposal" &&
          a.status !== "uncommitted_quote" &&
          !a.isUncommittedQuote
      )
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [appointments, selectedDate]);

  // Agendamentos diretos pendentes de confirmação (sem triagem)
  const pendingConfirmations = useMemo(() => {
    return appointments.filter(
      (a) => a.status === "pending_confirmation" && !a.triageSubmissionId && !a.isUncommittedQuote
    );
  }, [appointments]);

  // Cálculos do Dia
  const todayRevenue = todayAppointments.reduce((sum, a) => sum + a.price, 0);
  const targetPercent = Math.min(
    100,
    Math.round((todayRevenue / Math.max(1, dailyTargetRevenue)) * 100)
  );

  // Gamificação - Confetes ao atingir 100%
  const hasCelebratedRef = useRef(false);
  useEffect(() => {
    if (targetPercent >= 100) {
      if (!hasCelebratedRef.current) {
        hasCelebratedRef.current = true;
        try {
          confetti({
            particleCount: 80,
            spread: 60,
            colors: ["#DBAE3B", "#C59B27", "#FAF7F2", "#8B6914"],
            origin: { y: 0.7 },
          });
        } catch (e) {
          console.warn("Falha ao disparar confetes:", e);
        }
        playSuccessTone();
      }
    } else {
      hasCelebratedRef.current = false;
    }
  }, [targetPercent]);

  // Projeção próximos 14 dias
  const future14DaysRevenue = useMemo(() => {
    const todayStr = new Date().toISOString().split("T")[0];
    const limitDate = new Date();
    limitDate.setDate(limitDate.getDate() + 14);
    const limitStr = limitDate.toISOString().split("T")[0];

    return appointments
      .filter((a) => {
        if (a.status !== "confirmed" || a.isUncommittedQuote) return false;
        return a.date > todayStr && a.date <= limitStr;
      })
      .reduce((sum, a) => sum + (Number(a.price) || 0), 0);
  }, [appointments]);

  const pendingTriages = useMemo(() => {
    return triageSubmissions.filter((s) => s.status === "pending_review");
  }, [triageSubmissions]);

  const remainingToTarget = Math.max(0, dailyTargetRevenue - todayRevenue);
  let barGradient = "bg-[#C7A03A]";
  if (targetPercent >= 100) {
    barGradient = "bg-gradient-to-r from-emerald-400 to-emerald-500";
  } else if (targetPercent >= 50) {
    barGradient = "gold-gradient";
  }

  // Navegação rápida de dias
  const shiftDate = (deltaDays: number) => {
    const [y, m, d] = selectedDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    const nextStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    onDateChange(nextStr);
  };

  const todayIso = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }, []);

  const isViewingToday = selectedDate === todayIso;

  const formattedSelectedDate = useMemo(() => {
    const [y, m, d] = selectedDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("pt-BR", {
      weekday: "short",
      day: "2-digit",
      month: "short",
    });
  }, [selectedDate]);

  // Saudação dinâmica
  const greetingText = useMemo(() => {
    const h = new Date().getHours();
    if (h < 12) return "Bom dia, Gleicy!";
    if (h < 18) return "Boa tarde, Gleicy!";
    return "Boa noite, Gleicy!";
  }, []);

  // Identifica status temporal de cada agendamento no dia de hoje
  const nowMinutes = useMemo(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }, []);

  const toggleSteps = (aptId: string) => {
    setExpandedAptSteps((prev) => ({ ...prev, [aptId]: !prev[aptId] }));
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* 1. CABEÇALHO EDITORIAL ENXUTO + META DIÁRIA INTEGRADA */}
      <div className="brand-green-gradient rounded-2xl sm:rounded-3xl p-4 sm:p-6 text-white shadow-md border border-[#C7A03A]/40 relative overflow-hidden">
        <div className="absolute inset-0 bg-pattern-gold-green opacity-10 pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Saudação + Navegador de Data Integrado */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between lg:justify-start gap-3 sm:gap-5">
            <div>
              <span className="text-[10px] uppercase font-bold tracking-widest text-[#D9B85F] flex items-center gap-1.5">
                <Sparkles className="w-3 h-3 text-[#C7A03A]" />
                Operação do Dia
              </span>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white font-sans mt-0.5">
                {greetingText}
              </h1>
            </div>

            {/* Seletor Compacto de Data */}
            <div className="flex items-center gap-1.5 bg-white/10 backdrop-blur-xs border border-white/20 rounded-xl p-1 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => shiftDate(-1)}
                className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center text-[#F0EFE3] transition-colors"
                title="Dia anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <label className="relative px-2.5 py-1 rounded-lg hover:bg-white/10 cursor-pointer flex items-center gap-1.5 text-xs font-bold text-white">
                <Calendar className="w-3.5 h-3.5 text-[#D9B85F]" />
                <span className="capitalize whitespace-nowrap">
                  {isViewingToday ? `Hoje • ${formattedSelectedDate}` : formattedSelectedDate}
                </span>
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => e.target.value && onDateChange(e.target.value)}
                  className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                />
              </label>

              <button
                type="button"
                onClick={() => shiftDate(1)}
                className="w-8 h-8 rounded-lg hover:bg-white/15 flex items-center justify-center text-[#F0EFE3] transition-colors"
                title="Próximo dia"
              >
                <ChevronRight className="w-4 h-4" />
              </button>

              {!isViewingToday && (
                <button
                  type="button"
                  onClick={() => onDateChange(todayIso)}
                  className="px-2.5 py-1 rounded-lg bg-[#C7A03A] text-[#1D3D3C] text-[11px] font-extrabold hover:opacity-95 transition-opacity"
                >
                  Hoje
                </button>
              )}
            </div>
          </div>

          {/* Ações Primárias Rápidas */}
          <div className="grid grid-cols-2 sm:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenNewAppointment}
              className="px-3.5 py-2 min-h-[40px] text-xs font-bold text-[#1D3D3C] gold-gradient hover:opacity-95 rounded-xl shadow-xs transition-all flex items-center justify-center gap-1.5 active:scale-95"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Novo Agendamento</span>
            </button>

            <button
              type="button"
              onClick={() => onOpenQuickProposal()}
              className="px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white bg-white/15 hover:bg-white/25 rounded-xl border border-white/20 transition-all flex items-center justify-center gap-1.5 active:scale-95"
            >
              <FileText className="w-3.5 h-3.5 text-[#D9B85F] shrink-0" />
              <span className="truncate">Proposta Rápida</span>
            </button>
          </div>
        </div>

        {/* Faixa Enxuta de Meta & KPIs do Dia */}
        <div className="relative z-10 mt-4 pt-3.5 border-t border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex-1 space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#F0EFE3] font-medium flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-[#D9B85F]" />
                <span>Meta do Dia:</span>
                <strong className="text-white">{formatBRL(todayRevenue)}</strong>
                <span className="text-white/60">/ {formatBRL(dailyTargetRevenue)}</span>
              </span>
              <span className="text-[11px] font-bold text-[#D9B85F]">
                {targetPercent >= 100
                  ? "🎉 Meta batida!"
                  : `${targetPercent}% • faltam ${formatBRL(remainingToTarget)}`}
              </span>
            </div>
            <div className="w-full h-2 rounded-full bg-black/35 overflow-hidden">
              <div
                className={`h-full ${barGradient} transition-all duration-700 ease-out`}
                style={{ width: `${targetPercent}%` }}
              />
            </div>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 sm:pl-4 sm:border-l border-white/15 text-[11px] text-[#F0EFE3] shrink-0">
            <span>
              <strong className="text-white">{todayAppointments.length}</strong> cliente(s) no dia
            </span>
            <span className="text-white/30">•</span>
            <span className="text-emerald-300 font-semibold">
              Próx. 14d: {formatBRL(future14DaysRevenue)}
            </span>
          </div>
        </div>
      </div>

      {/* 2. BARRA UNIFICADA DE PENDÊNCIAS (REVELAÇÃO PROGRESSIVA) */}
      {(pendingConfirmations.length > 0 || pendingTriages.length > 0) && (
        <div className="space-y-2">
          {pendingConfirmations.length > 0 && (
            <div
              data-tutorial="pending-confirmations-box"
              className="rounded-2xl bg-amber-50/95 border border-[#C7A03A]/60 shadow-2xs overflow-hidden"
            >
              <button
                type="button"
                onClick={() => setShowPendingConfirmations((v) => !v)}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-amber-100/40 transition-colors"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-7 h-7 rounded-xl bg-[#FCF9F0] border border-[#C7A03A]/50 flex items-center justify-center text-[#80611F] shrink-0">
                    <AlertCircle className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-[#2D1914] block truncate">
                      {pendingConfirmations.length} agendamento(s) direto(s) aguardando confirmação
                    </span>
                  </div>
                </div>
                <span className="text-[11px] font-bold text-[#80611F] flex items-center gap-1 shrink-0">
                  <span>{showPendingConfirmations ? "Ocultar" : "Revisar"}</span>
                  {showPendingConfirmations ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </span>
              </button>

              {showPendingConfirmations && (
                <div className="px-3.5 pb-3.5 pt-1 space-y-2 border-t border-[#C7A03A]/25">
                  {pendingConfirmations.map((apt) => (
                    <div
                      key={apt.id}
                      className="p-3 bg-white rounded-xl border border-[#E7DCCE] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-bold text-[#2D1914]">{apt.clientName}</span>
                          <span className="font-mono text-[#AD841D] font-bold">
                            {apt.date} às {apt.startTime}
                          </span>
                        </div>
                        <div className="text-stone-500 text-[11px] flex flex-wrap items-center gap-x-2">
                          <span>{apt.serviceTitle}</span>
                          <span>•</span>
                          <span className="font-semibold text-emerald-700">{formatBRL(apt.price)}</span>
                          {apt.clientPhone && <span>• {apt.clientPhone}</span>}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                        {onEditAppointment && (
                          <button
                            type="button"
                            onClick={() => onEditAppointment(apt)}
                            className="px-2.5 py-1.5 rounded-xl border border-[#D8D0BD] text-[#2D1914] bg-[#FAF7F2] hover:bg-[#EEE8DD] font-semibold text-xs flex items-center gap-1"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-[#AD841D]" />
                            <span>Editar</span>
                          </button>
                        )}
                        {onConfirmAppointment && (
                          <button
                            type="button"
                            onClick={() => onConfirmAppointment(apt)}
                            className="px-3 py-1.5 rounded-xl text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 flex items-center gap-1.5 active:scale-95"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Confirmar</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {pendingTriages.length > 0 && (
            <div className="px-4 py-3 rounded-2xl bg-[#FCF9F0] border border-[#C7A03A]/60 shadow-2xs flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-7 h-7 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                  <ClipboardList className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <span className="text-xs font-bold text-[#2D1914] block truncate">
                    {pendingTriages.length} triagem(ns) aguardando proposta
                  </span>
                  <span className="text-[11px] text-[#736455] block truncate">
                    Mais recente: {pendingTriages[0].clientName} ({pendingTriages[0].serviceTitle})
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onOpenQuickProposal(pendingTriages[0])}
                className="px-3 py-1.5 text-xs font-bold text-[#1D3D3C] gold-gradient rounded-xl shadow-2xs hover:opacity-95 flex items-center gap-1 shrink-0 active:scale-95"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Responder</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* 3. DESTAQUE "NA CADEIRA AGORA" NO MOBILE QUANDO ESTIVER NA ABA LISTA */}
      <div className="lg:hidden">
        {mobileOperationTab === "lista" && (
          <LinearTimelineMaster
            appointments={appointments}
            selectedDate={selectedDate}
            onSelectProposal={onViewProposal}
            onOpenNewAppointment={onOpenNewAppointment}
            displayMode="cockpit-only"
          />
        )}
      </div>

      {/* SELETOR DE MODO NO CELULAR/TABLET (< lg): AGENDA VERTICAL vs RÉGUA DE ENCAIXES */}
      <div className="lg:hidden grid grid-cols-2 p-1 bg-white/85 rounded-2xl border border-[#D8D0BD] text-xs shadow-2xs">
        <button
          type="button"
          onClick={() => setMobileOperationTab("lista")}
          className={`py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all ${
            mobileOperationTab === "lista"
              ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
              : "text-[#736455]"
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          <span>Agenda do Dia ({todayAppointments.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setMobileOperationTab("regua")}
          className={`py-2 px-3 rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all ${
            mobileOperationTab === "regua"
              ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
              : "text-[#736455]"
          }`}
        >
          <Zap className="w-3.5 h-3.5" />
          <span>Régua de Encaixes</span>
        </button>
      </div>

      {/* 4. AGENDA VERTICAL CLARA DOS ATENDIMENTOS DO DIA (PADRÃO NO MOBILE + COLUNA LATERAL NO DESKTOP) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div
          className={`lg:col-span-5 bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-[#D8D0BD] shadow-xs space-y-3.5 ${
            mobileOperationTab === "lista" ? "block" : "hidden lg:block"
          }`}
        >
          <div className="flex items-center justify-between pb-2.5 border-b border-[#D8D0BD]/60">
            <div>
              <h2 className="text-sm sm:text-base font-bold text-[#1D3D3C] font-sans">
                Atendimentos do Dia
              </h2>
              <span className="text-[11px] text-[#736455]">
                {todayAppointments.length === 0
                  ? "Agenda livre nesta data"
                  : `${todayAppointments.length} horário(s) programado(s)`}
              </span>
            </div>

            <button
              type="button"
              onClick={onOpenNewAppointment}
              className="px-2.5 py-1.5 rounded-xl bg-[#FAF7F2] hover:bg-[#EEE8DD] border border-[#D8D0BD] text-xs font-bold text-[#1D3D3C] flex items-center gap-1 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 text-[#C7A03A]" />
              <span>Encaixar</span>
            </button>
          </div>

          {todayAppointments.length === 0 ? (
            <div className="py-10 px-4 text-center rounded-2xl bg-[#FAF7F2]/70 border border-dashed border-[#D8D0BD] space-y-2.5">
              <Calendar className="w-7 h-7 text-[#C7A03A] mx-auto opacity-80" />
              <p className="text-xs font-semibold text-[#1D3D3C]">
                Nenhum atendimento confirmado para {isViewingToday ? "hoje" : formattedSelectedDate}.
              </p>
              <button
                type="button"
                onClick={onOpenNewAppointment}
                className="px-4 py-2 rounded-xl gold-gradient text-[#1D3D3C] text-xs font-bold shadow-2xs"
              >
                + Agendar Cliente
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {todayAppointments.map((apt) => {
                const startMin = parseHHmmToMinutes(apt.startTime);
                const endMin = parseHHmmToMinutes(apt.endTime);
                const isNow = isViewingToday && nowMinutes >= startMin && nowMinutes < endMin;
                const isDone = isViewingToday && nowMinutes >= endMin;
                const isPending = apt.status === "pending_confirmation";
                const hasSteps = Boolean(apt.stepBlocks && apt.stepBlocks.length > 1);
                const stepsOpen = Boolean(expandedAptSteps[apt.id]);

                return (
                  <div
                    key={apt.id}
                    className={`p-3.5 rounded-2xl border transition-all ${
                      isNow
                        ? "bg-[#FCF9F0] border-[#C7A03A] ring-2 ring-[#C7A03A]/25 shadow-xs"
                        : isDone
                        ? "bg-[#FAF7F2]/60 border-[#E7DCCE] opacity-75"
                        : "bg-white border-[#E7DCCE] hover:border-[#C7A03A]/50"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 mb-1">
                          <span className="font-mono text-xs font-extrabold text-[#1D3D3C] bg-[#FAF7F2] px-2 py-0.5 rounded-lg border border-[#D8D0BD]">
                            {apt.startTime} – {apt.endTime}
                          </span>
                          {isNow && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#1D3D3C] text-[#D9B85F]">
                              Em Atendimento
                            </span>
                          )}
                          {isPending && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                              Confirmar
                            </span>
                          )}
                          {isDone && (
                            <span className="text-[10px] font-bold text-emerald-700 flex items-center gap-0.5">
                              <CheckCircle2 className="w-3 h-3" /> Concluído
                            </span>
                          )}
                        </div>

                        <h3 className="text-sm font-bold text-[#2D1914] truncate">
                          {apt.clientName}
                        </h3>
                        <p className="text-xs text-[#736455] truncate">{apt.serviceTitle}</p>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="text-xs font-extrabold text-emerald-800 block">
                          {formatBRL(apt.price)}
                        </span>
                      </div>
                    </div>

                    {/* Etapas sob demanda (Revelação Progressiva) */}
                    {hasSteps && stepsOpen && (
                      <div className="mt-2.5 pt-2.5 border-t border-[#E7DCCE]/70 flex flex-wrap gap-1.5">
                        {apt.stepBlocks!.map((st, idx) => (
                          <span
                            key={st.stepId || idx}
                            className={`text-[10px] px-2 py-0.5 rounded-lg border font-medium ${
                              st.type === "pause"
                                ? "bg-amber-50 text-amber-900 border-amber-300 border-dashed"
                                : "bg-[#FAF7F2] text-[#1D3D3C] border-[#D8D0BD]"
                            }`}
                          >
                            {st.startTime} {st.stepTitle}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Barra de Ações Enxuta do Card */}
                    <div className="mt-2.5 pt-2 border-t border-[#E7DCCE]/50 flex items-center justify-between gap-2">
                      <div>
                        {hasSteps && (
                          <button
                            type="button"
                            onClick={() => toggleSteps(apt.id)}
                            className="text-[11px] font-semibold text-[#80611F] hover:underline flex items-center gap-1"
                          >
                            <span>
                              {stepsOpen ? "Ocultar etapas" : `${apt.stepBlocks!.length} etapas`}
                            </span>
                            {stepsOpen ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isPending && onConfirmAppointment && (
                          <button
                            type="button"
                            onClick={() => onConfirmAppointment(apt)}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold flex items-center gap-1"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Confirmar</span>
                          </button>
                        )}

                        {apt.proposalId && (
                          <button
                            type="button"
                            onClick={() => onViewProposal(apt.proposalId!)}
                            className="p-1.5 rounded-lg bg-[#FAF7F2] text-[#80611F] border border-[#D8D0BD] hover:bg-[#EEE8DD]"
                            title="Ver proposta"
                          >
                            <FileText className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {apt.clientPhone && isValidBrazilianPhone(apt.clientPhone) && (
                          <a
                            href={generateWhatsAppLink(apt.clientPhone, "")}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                            title="Conversar no WhatsApp"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </a>
                        )}

                        {onEditAppointment && (
                          <button
                            type="button"
                            onClick={() => onEditAppointment(apt)}
                            className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] text-[#1D3D3C] border border-[#D8D0BD] hover:bg-[#EEE8DD] text-[11px] font-semibold flex items-center gap-1"
                          >
                            <Edit3 className="w-3 h-3 text-[#C7A03A]" />
                            <span>Editar</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 5. RÉGUA HORIZONTAL SINCRONIZADA (ABA NO MOBILE / LADO A LADO NO DESKTOP lg+) */}
        <div
          data-tutorial="timeline-container"
          className={`lg:col-span-7 min-w-0 ${
            mobileOperationTab === "regua" ? "block" : "hidden lg:block"
          }`}
        >
          <LinearTimelineMaster
            appointments={appointments}
            selectedDate={selectedDate}
            onSelectProposal={onViewProposal}
            onOpenNewAppointment={onOpenNewAppointment}
          />
        </div>
      </div>
    </div>
  );
}
