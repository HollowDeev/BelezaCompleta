"use client";

import { useState, useMemo, useEffect } from "react";
import { Appointment } from "@/types/appointment";
import { formatBRL, generateWhatsAppLink } from "@/lib/utils";
import { isValidBrazilianPhone } from "@/lib/phone";
import { groupAppointmentsChronologically } from "@/lib/appointments/accordions";
import {
  DEFAULT_CONFIRMATION_MESSAGE,
  interpolateMessageTokens,
} from "@/lib/whatsapp/confirmation";
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Plus,
  Edit3,
  ChevronDown,
  ChevronUp,
  MessageCircle,
  CheckCircle2,
  FileText,
} from "lucide-react";

interface CalendarMasterViewProps {
  appointments: Appointment[];
  selectedDate: string;
  onSelectDate: (date: string) => void;
  onNewAppointment: (prefilledDate?: string, prefilledTime?: string) => void;
  onEditAppointment?: (appointment: Appointment) => void;
  onConfirmAppointment?: (appointment: Appointment) => void;
  onSelectProposal?: (proposalId: string) => void;
  defaultConfirmationMessage?: string;
}

export function CalendarMasterView({
  appointments,
  selectedDate,
  onSelectDate,
  onNewAppointment,
  onEditAppointment,
  onConfirmAppointment,
  onSelectProposal,
  defaultConfirmationMessage,
}: CalendarMasterViewProps) {
  const [viewMode, setViewMode] = useState<"mes" | "semana" | "dia" | "accordions">("mes");
  const [isMobileMonthCollapsed, setIsMobileMonthCollapsed] = useState(false);
  const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});
  const [currentYearMonth, setCurrentYearMonth] = useState(() => {
    if (selectedDate && selectedDate.includes("-")) {
      const [y, m] = selectedDate.split("-").map(Number);
      if (y && m) return { year: y, month: m };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });

  // Mantém o mês exibido sincronizado quando selectedDate muda externamente
  useEffect(() => {
    if (!selectedDate || !selectedDate.includes("-")) return;
    const [y, m] = selectedDate.split("-").map(Number);
    if (y && m) {
      setCurrentYearMonth((prev) => (prev.year === y && prev.month === m ? prev : { year: y, month: m }));
    }
  }, [selectedDate]);

  const todayIso = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }, []);

  // Agendamentos válidos (exclui cancelados, pendentes de proposta e orçamentos sem compromisso)
  const validAppointments = useMemo(() => {
    return appointments.filter(
      (a) =>
        a.status !== "cancelled" &&
        a.status !== "pending_proposal" &&
        a.status !== "uncommitted_quote" &&
        !a.isUncommittedQuote
    );
  }, [appointments]);

  // Mapa rápido por data para performance e clareza
  const appointmentsByDate = useMemo(() => {
    const map: Record<string, Appointment[]> = {};
    for (const apt of validAppointments) {
      if (!map[apt.date]) map[apt.date] = [];
      const exists = map[apt.date].some(
        (t) =>
          t.id === apt.id ||
          (t.startTime === apt.startTime &&
            t.clientName.trim().toLowerCase() === apt.clientName.trim().toLowerCase())
      );
      if (!exists) {
        map[apt.date].push(apt);
      }
    }
    for (const dateKey of Object.keys(map)) {
      map[dateKey].sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return map;
  }, [validAppointments]);

  const selectedDayAppointments = useMemo(() => {
    return appointmentsByDate[selectedDate] || [];
  }, [appointmentsByDate, selectedDate]);

  const selectedDayRevenue = useMemo(() => {
    return selectedDayAppointments.reduce((sum, a) => sum + (Number(a.price) || 0), 0);
  }, [selectedDayAppointments]);

  // Semana de Domingo a Sábado contendo selectedDate (para faixa recolhida mobile)
  const fullWeekDays = useMemo(() => {
    if (!selectedDate || !selectedDate.includes("-")) return [];
    const [y, m, d] = selectedDate.split("-").map(Number);
    const base = new Date(y, m - 1, d);
    const sunday = new Date(base);
    sunday.setDate(base.getDate() - base.getDay());

    const shortLabels = ["D", "S", "T", "Q", "Q", "S", "S"];
    const mediumLabels = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

    return Array.from({ length: 7 }, (_, i) => {
      const dt = new Date(sunday);
      dt.setDate(sunday.getDate() + i);
      const dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
      return {
        dateStr,
        shortLabel: shortLabels[i],
        label: mediumLabels[i],
        dayNum: dt.getDate(),
        monthNum: dt.getMonth() + 1,
      };
    });
  }, [selectedDate]);

  // Semana Segunda a Sábado (para a visão Semanal Desktop)
  const weekDays = useMemo(() => {
    if (!selectedDate || !selectedDate.includes("-")) return [];
    const parts = selectedDate.split("-").map(Number);
    const base = new Date(parts[0], parts[1] - 1, parts[2]);
    const dayOfWeek = base.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMonday);

    const days: { dateStr: string; label: string; dayNum: number; monthNum: number }[] = [];
    const dayNames = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

    for (let i = 0; i < 6; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const yStr = d.getFullYear();
      const mStr = String(d.getMonth() + 1).padStart(2, "0");
      const dStr = String(d.getDate()).padStart(2, "0");
      days.push({
        dateStr: `${yStr}-${mStr}-${dStr}`,
        label: dayNames[d.getDay()],
        dayNum: d.getDate(),
        monthNum: d.getMonth() + 1,
      });
    }
    return days;
  }, [selectedDate]);

  const daysInMonth = new Date(currentYearMonth.year, currentYearMonth.month, 0).getDate();
  const startDayOffset = new Date(currentYearMonth.year, currentYearMonth.month - 1, 1).getDay();
  const monthNames = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
  ];

  const handlePrevPeriod = () => {
    if (viewMode === "semana" || (viewMode === "mes" && isMobileMonthCollapsed)) {
      const [y, m, d] = selectedDate.split("-").map(Number);
      const dt = new Date(y, m - 1, d - 7);
      onSelectDate(
        `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`
      );
      return;
    }
    if (currentYearMonth.month === 1) {
      setCurrentYearMonth({ year: currentYearMonth.year - 1, month: 12 });
    } else {
      setCurrentYearMonth({ ...currentYearMonth, month: currentYearMonth.month - 1 });
    }
  };

  const handleNextPeriod = () => {
    if (viewMode === "semana" || (viewMode === "mes" && isMobileMonthCollapsed)) {
      const [y, m, d] = selectedDate.split("-").map(Number);
      const dt = new Date(y, m - 1, d + 7);
      onSelectDate(
        `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`
      );
      return;
    }
    if (currentYearMonth.month === 12) {
      setCurrentYearMonth({ year: currentYearMonth.year + 1, month: 1 });
    } else {
      setCurrentYearMonth({ ...currentYearMonth, month: currentYearMonth.month + 1 });
    }
  };

  const handleGoToday = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    setCurrentYearMonth({ year: y, month: m });
    onSelectDate(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  };

  const toggleDateAccordion = (dateStr: string) => {
    setExpandedDates((prev) => ({
      ...prev,
      [dateStr]: prev[dateStr] !== undefined ? !prev[dateStr] : false,
    }));
  };

  const chronologicalGroups = useMemo(() => {
    return groupAppointmentsChronologically(validAppointments);
  }, [validAppointments]);

  const formattedSelectedDateLong = useMemo(() => {
    if (!selectedDate || !selectedDate.includes("-")) return selectedDate;
    const [y, m, d] = selectedDate.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString("pt-BR", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  }, [selectedDate]);

  // Renderizador reutilizável de card de atendimento limpo
  const renderAppointmentRow = (apt: Appointment) => {
    const isPending = apt.status === "pending_confirmation";
    const hasPause = apt.stepBlocks?.some((s) => s.type === "pause");

    return (
      <div
        key={apt.id}
        className="p-3 sm:p-3.5 bg-white rounded-2xl border border-[#E7DCCE] hover:border-[#C7A03A]/60 transition-all space-y-2 shadow-2xs"
      >
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 mb-1">
              <span className="font-mono text-xs font-extrabold text-[#1D3D3C] bg-[#FAF7F2] px-2 py-0.5 rounded-lg border border-[#D8D0BD]">
                {apt.startTime} – {apt.endTime}
              </span>
              {isPending && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                  Pendente
                </span>
              )}
              {hasPause && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]/40">
                  Com pausa
                </span>
              )}
            </div>
            <h4 className="font-bold text-sm text-[#2D1914] truncate">{apt.clientName}</h4>
            <p className="text-xs text-[#736455] truncate">{apt.serviceTitle}</p>
          </div>

          <div className="text-right shrink-0">
            <span className="text-xs font-extrabold text-emerald-800 block">
              {formatBRL(apt.price)}
            </span>
          </div>
        </div>

        <div className="pt-2 border-t border-[#E7DCCE]/60 flex items-center justify-between gap-2">
          <span className="text-[11px] text-stone-500 truncate">
            {apt.clientPhone || "Sem telefone"}
          </span>

          <div className="flex items-center gap-1.5 shrink-0">
            {onConfirmAppointment && isPending && (
              <button
                type="button"
                onClick={() => onConfirmAppointment(apt)}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] flex items-center gap-1 transition-colors"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>Confirmar</span>
              </button>
            )}

            {onSelectProposal && apt.proposalId && (
              <button
                type="button"
                onClick={() => onSelectProposal(apt.proposalId!)}
                className="p-1.5 rounded-lg bg-[#FAF7F2] text-[#80611F] border border-[#D8D0BD] hover:bg-[#EEE8DD]"
                title="Ver proposta"
              >
                <FileText className="w-3.5 h-3.5" />
              </button>
            )}

            {apt.clientPhone && isValidBrazilianPhone(apt.clientPhone) && (
              <a
                href={generateWhatsAppLink(
                  apt.clientPhone,
                  interpolateMessageTokens(
                    defaultConfirmationMessage || DEFAULT_CONFIRMATION_MESSAGE,
                    {
                      cliente: apt.clientName,
                      servico: apt.serviceTitle,
                      data: apt.date,
                      horario: apt.startTime,
                      valor: formatBRL(apt.price),
                    }
                  )
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                title="Enviar confirmação no WhatsApp"
              >
                <MessageCircle className="w-3.5 h-3.5" />
              </a>
            )}

            {onEditAppointment && (
              <button
                type="button"
                onClick={() => onEditAppointment(apt)}
                className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] text-[#2D1914] border border-[#D8D0BD] hover:bg-[#EEE8DD] flex items-center gap-1 text-[11px] font-semibold"
              >
                <Edit3 className="w-3 h-3 text-[#C7A03A]" />
                <span>Editar</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* BARRA DE TOPO ENXUTA: NAVEGAÇÃO DE MÊS + SELETOR DE VISTAS */}
      <div
        data-tutorial="calendar-controls"
        className="bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-[#D8D0BD] shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center justify-between sm:justify-start gap-2.5">
          <div className="flex items-center gap-1 bg-[#FAF7F2] p-1 rounded-xl border border-[#D8D0BD]">
            <button
              type="button"
              onClick={handlePrevPeriod}
              className="w-8 h-8 rounded-lg hover:bg-white text-[#1D3D3C] flex items-center justify-center transition-colors"
              title="Período anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <h2 className="px-2 text-sm sm:text-lg font-bold text-[#1D3D3C] tracking-tight font-sans whitespace-nowrap">
              {monthNames[currentYearMonth.month - 1]} {currentYearMonth.year}
            </h2>
            <button
              type="button"
              onClick={handleNextPeriod}
              className="w-8 h-8 rounded-lg hover:bg-white text-[#1D3D3C] flex items-center justify-center transition-colors"
              title="Próximo período"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleGoToday}
              className="px-3 py-1.5 rounded-xl text-xs font-bold text-[#80611F] bg-[#FCF9F0] border border-[#C7A03A]/50 hover:bg-[#F6ECCF] transition-colors"
            >
              Hoje
            </button>

            <button
              type="button"
              onClick={() => onNewAppointment(selectedDate)}
              className="sm:hidden px-3 py-1.5 rounded-xl text-xs font-bold text-[#1D3D3C] gold-gradient flex items-center gap-1 shadow-2xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Agendar</span>
            </button>
          </div>
        </div>

        {/* Alternador de Vistas: Mês | Semana | Dia | Lista */}
        <div className="grid grid-cols-4 w-full sm:w-auto sm:flex items-center p-1 bg-[#FAF7F2] rounded-xl border border-[#D8D0BD] text-xs gap-0.5">
          {(
            [
              { id: "mes", label: "Mês" },
              { id: "semana", label: "Semana" },
              { id: "dia", label: "Horários" },
              { id: "accordions", label: "Lista" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setViewMode(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all text-center ${
                viewMode === tab.id
                  ? "bg-[#1D3D3C] text-[#D9B85F] shadow-2xs"
                  : "text-[#736455] hover:text-[#1D3D3C]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 1. VISÃO MENSAL: APPLE/GOOGLE CALENDAR NO MOBILE + SPLIT-VIEW LADO A LADO NO DESKTOP */}
      {viewMode === "mes" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
          {/* COLUNA ESQUERDA: CALENDÁRIO MENSAL */}
          <div className="lg:col-span-7 bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-3 sm:p-5 border border-[#D8D0BD] shadow-xs">
            {/* MATRIZ MOBILE ESTILO APPLE / GOOGLE CALENDAR (SEM CAIXINHAS ESPREMIDAS) */}
            <div className="sm:hidden">
              <div className="grid grid-cols-7 text-center text-[11px] font-bold text-[#80611F] pb-2 border-b border-[#E7DCCE]/60">
                {["D", "S", "T", "Q", "Q", "S", "S"].map((wd, idx) => (
                  <span key={idx} className={idx === 0 ? "text-stone-400" : ""}>
                    {wd}
                  </span>
                ))}
              </div>

              {isMobileMonthCollapsed ? (
                /* Faixa Semanal Recolhida no Mobile */
                <div className="grid grid-cols-7 pt-2 pb-1">
                  {fullWeekDays.map((wd) => {
                    const dayApts = appointmentsByDate[wd.dateStr] || [];
                    const isSelected = selectedDate === wd.dateStr;
                    const isToday = wd.dateStr === todayIso;
                    const hasPending = dayApts.some((a) => a.status === "pending_confirmation");

                    return (
                      <button
                        key={wd.dateStr}
                        type="button"
                        onClick={() => onSelectDate(wd.dateStr)}
                        className="flex flex-col items-center justify-center py-1.5 rounded-xl active:scale-95 transition-transform"
                      >
                        <span
                          className={`w-9 h-9 rounded-full flex items-center justify-center text-sm transition-all ${
                            isSelected
                              ? "bg-[#1D3D3C] text-[#D9B85F] font-extrabold shadow-sm ring-2 ring-[#C7A03A]/50"
                              : isToday
                              ? "bg-[#FCF9F0] text-[#80611F] font-extrabold border border-[#C7A03A]"
                              : dayApts.length > 0
                              ? "text-[#1D3D3C] font-bold"
                              : "text-stone-500 font-medium"
                          }`}
                        >
                          {wd.dayNum}
                        </span>

                        <div className="h-2.5 flex items-center justify-center gap-0.5 mt-0.5">
                          {dayApts.slice(0, 3).map((_, idx) => (
                            <span
                              key={idx}
                              className={`w-1.5 h-1.5 rounded-full ${
                                isSelected
                                  ? "bg-[#C7A03A]"
                                  : hasPending
                                  ? "bg-amber-500"
                                  : "bg-emerald-600"
                              }`}
                            />
                          ))}
                          {dayApts.length > 3 && (
                            <span className="text-[8px] font-black text-[#80611F] leading-none">+</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                /* Matriz Mensal Completa Limpa no Mobile */
                <div className="grid grid-cols-7 pt-2 pb-1 gap-y-1">
                  {[...Array(startDayOffset)].map((_, i) => (
                    <div key={`m-empty-${i}`} className="h-12" />
                  ))}

                  {[...Array(daysInMonth)].map((_, i) => {
                    const dayNum = i + 1;
                    const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
                    const dayApts = appointmentsByDate[dateStr] || [];
                    const isSelected = selectedDate === dateStr;
                    const isToday = dateStr === todayIso;
                    const hasPending = dayApts.some((a) => a.status === "pending_confirmation");

                    return (
                      <button
                        key={dayNum}
                        type="button"
                        onClick={() => onSelectDate(dateStr)}
                        className="h-12 flex flex-col items-center justify-center rounded-xl active:scale-95 transition-transform"
                      >
                        <span
                          className={`w-9 h-9 rounded-full flex items-center justify-center text-sm transition-all ${
                            isSelected
                              ? "bg-[#1D3D3C] text-[#D9B85F] font-extrabold shadow-sm ring-2 ring-[#C7A03A]/50"
                              : isToday
                              ? "bg-[#FCF9F0] text-[#80611F] font-extrabold border border-[#C7A03A]"
                              : dayApts.length > 0
                              ? "text-[#1D3D3C] font-bold bg-[#FAF7F2]"
                              : "text-stone-500 font-medium"
                          }`}
                        >
                          {dayNum}
                        </span>

                        <div className="h-2 flex items-center justify-center gap-0.5 mt-0.5">
                          {dayApts.slice(0, 3).map((_, idx) => (
                            <span
                              key={idx}
                              className={`w-1.5 h-1.5 rounded-full ${
                                isSelected
                                  ? "bg-[#C7A03A]"
                                  : hasPending
                                  ? "bg-amber-500"
                                  : "bg-emerald-600"
                              }`}
                            />
                          ))}
                          {dayApts.length > 3 && (
                            <span className="text-[8px] font-black text-[#80611F] leading-none">+</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Handle para alternar entre Mês Completo e Semana no Mobile */}
              <button
                type="button"
                onClick={() => setIsMobileMonthCollapsed((v) => !v)}
                className="w-full pt-2 mt-1 border-t border-[#E7DCCE]/60 flex items-center justify-center gap-1 text-[11px] font-semibold text-[#736455] hover:text-[#1D3D3C]"
              >
                <span>{isMobileMonthCollapsed ? "Expandir mês completo" : "Recolher para semana"}</span>
                {isMobileMonthCollapsed ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {/* GRADE TABLET & DESKTOP (sm+): ESPAÇOSA E ESCANEÁVEL */}
            <div className="hidden sm:block space-y-2">
              <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold text-[#80611F] uppercase tracking-wider pb-1">
                <span>Dom</span>
                <span>Seg</span>
                <span>Ter</span>
                <span>Qua</span>
                <span>Qui</span>
                <span>Sex</span>
                <span>Sáb</span>
              </div>

              <div className="grid grid-cols-7 gap-1.5">
                {[...Array(startDayOffset)].map((_, i) => (
                  <div key={`empty-${i}`} className="h-22 rounded-xl bg-[#FAF7F2]/40" />
                ))}

                {[...Array(daysInMonth)].map((_, i) => {
                  const dayNum = i + 1;
                  const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
                  const dayApts = appointmentsByDate[dateStr] || [];
                  const isSelected = selectedDate === dateStr;
                  const isToday = dateStr === todayIso;
                  const hasPause = dayApts.some((a) => a.stepBlocks?.some((s) => s.type === "pause"));
                  const dayRevenue = dayApts.reduce((sum, a) => sum + a.price, 0);

                  return (
                    <button
                      key={dayNum}
                      type="button"
                      onClick={() => onSelectDate(dateStr)}
                      className={`h-22 p-2 rounded-xl border text-left cursor-pointer transition-all flex flex-col justify-between ${
                        isSelected
                          ? "border-[#C7A03A] bg-[#FCF9F0] ring-2 ring-[#C7A03A]/35 shadow-xs"
                          : isToday
                          ? "border-[#C7A03A]/70 bg-white hover:bg-[#FAF7F2]"
                          : "border-[#E7DCCE] bg-white hover:border-[#C7A03A]/50 hover:bg-[#FAF7F2]"
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-xs font-bold w-6 h-6 rounded-full flex items-center justify-center ${
                            isSelected
                              ? "bg-[#1D3D3C] text-[#D9B85F]"
                              : isToday
                              ? "bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]"
                              : "text-[#1D3D3C]"
                          }`}
                        >
                          {dayNum}
                        </span>

                        {hasPause && (
                          <span
                            className="w-2 h-2 rounded-full bg-[#C7A03A]"
                            title="Possui janela de pausa química"
                          />
                        )}
                      </div>

                      {dayApts.length > 0 ? (
                        <div className="w-full">
                          <div className="text-[10px] font-bold text-[#1D3D3C] truncate">
                            {dayApts.length} {dayApts.length === 1 ? "cliente" : "clientes"}
                          </div>
                          <div className="text-[10px] text-emerald-800 font-bold truncate">
                            {formatBRL(dayRevenue)}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[10px] text-stone-300">—</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* COLUNA DIREITA (SPLIT-VIEW DESKTOP / LISTA IMEDIATA MOBILE): AGENDA DO DIA SELECIONADO */}
          <div className="lg:col-span-5 lg:sticky lg:top-20 bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-[#D8D0BD] shadow-xs space-y-3.5">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#D8D0BD]/60">
              <div className="min-w-0">
                <span className="text-[10px] uppercase font-bold tracking-widest text-[#80611F] block">
                  {selectedDate === todayIso ? "Hoje" : "Dia Selecionado"}
                </span>
                <h3 className="font-bold text-sm sm:text-base text-[#1D3D3C] capitalize truncate">
                  {formattedSelectedDateLong}
                </h3>
                <span className="text-[11px] text-[#736455]">
                  {selectedDayAppointments.length} atendimento(s)
                  {selectedDayRevenue > 0 ? ` • ${formatBRL(selectedDayRevenue)}` : ""}
                </span>
              </div>

              <button
                type="button"
                onClick={() => onNewAppointment(selectedDate)}
                className="px-3.5 py-2 text-xs font-bold text-[#1D3D3C] gold-gradient rounded-xl shadow-2xs hover:opacity-95 flex items-center gap-1.5 shrink-0 active:scale-95"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Agendar</span>
              </button>
            </div>

            {selectedDayAppointments.length === 0 ? (
              <div className="py-10 px-4 text-center rounded-2xl bg-[#FAF7F2]/70 border border-dashed border-[#D8D0BD] space-y-2.5">
                <CalendarIcon className="w-7 h-7 text-[#C7A03A] mx-auto opacity-75" />
                <p className="text-xs text-[#736455]">
                  Nenhum agendamento programado para este dia.
                </p>
                <button
                  type="button"
                  onClick={() => onNewAppointment(selectedDate)}
                  className="px-4 py-2 text-xs font-bold text-[#1D3D3C] bg-white border border-[#D8D0BD] hover:border-[#C7A03A] rounded-xl shadow-2xs"
                >
                  + Novo Agendamento em {selectedDate.split("-").reverse().slice(0, 2).join("/")}
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[65vh] lg:overflow-y-auto pr-0.5">
                {selectedDayAppointments.map((apt) => renderAppointmentRow(apt))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2. VISÃO SEMANAL: FAIXA DESLIZANTE + DIA NO MOBILE, QUADRO 6 COLUNAS NO DESKTOP */}
      {viewMode === "semana" && (
        <div className="bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#D8D0BD] shadow-xs space-y-4">
          {/* Mobile: Seletor de dias da semana em pílulas + lista do dia abaixo */}
          <div className="md:hidden space-y-4">
            <div className="grid grid-cols-6 gap-1.5">
              {weekDays.map((day) => {
                const dayApts = appointmentsByDate[day.dateStr] || [];
                const isSelected = selectedDate === day.dateStr;
                return (
                  <button
                    key={day.dateStr}
                    type="button"
                    onClick={() => onSelectDate(day.dateStr)}
                    className={`py-2 px-1 rounded-xl border flex flex-col items-center transition-all ${
                      isSelected
                        ? "bg-[#1D3D3C] text-[#D9B85F] border-[#C7A03A] shadow-xs"
                        : "bg-[#FAF7F2] text-[#1D3D3C] border-[#D8D0BD]"
                    }`}
                  >
                    <span className="text-[10px] uppercase font-bold opacity-80">{day.label}</span>
                    <span className="text-sm font-extrabold mt-0.5">{day.dayNum}</span>
                    <span
                      className={`mt-1 text-[9px] font-bold px-1.5 rounded-full ${
                        isSelected
                          ? "bg-white/15 text-white"
                          : dayApts.length > 0
                          ? "bg-emerald-100 text-emerald-800"
                          : "text-stone-400"
                      }`}
                    >
                      {dayApts.length}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2.5">
              {selectedDayAppointments.length === 0 ? (
                <div className="py-8 text-center rounded-2xl bg-[#FAF7F2] border border-dashed border-[#D8D0BD] text-xs text-[#736455]">
                  Sem clientes agendadas para {formattedSelectedDateLong}.
                </div>
              ) : (
                selectedDayAppointments.map((apt) => renderAppointmentRow(apt))
              )}
            </div>
          </div>

          {/* Desktop/Tablet (md+): Quadro de 6 Colunas (Seg–Sáb) */}
          <div className="hidden md:grid md:grid-cols-6 gap-3">
            {weekDays.map((day) => {
              const dayApts = appointmentsByDate[day.dateStr] || [];
              const isSelected = selectedDate === day.dateStr;

              return (
                <div
                  key={day.dateStr}
                  onClick={() => onSelectDate(day.dateStr)}
                  className={`p-3 rounded-2xl border transition-all cursor-pointer ${
                    isSelected
                      ? "border-[#C59B27] bg-[#FDF9F0] ring-1 ring-[#C59B27]/30"
                      : "border-[#E7DCCE] bg-white hover:bg-[#FAF7F2]/50"
                  }`}
                >
                  <div className="border-b border-[#E7DCCE]/60 pb-2 mb-2.5 flex items-center justify-between">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-[#AD841D] block">
                        {day.label}
                      </span>
                      <span className="text-sm font-extrabold text-[#1D3D3C]">
                        {String(day.dayNum).padStart(2, "0")}/{String(day.monthNum).padStart(2, "0")}
                      </span>
                    </div>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FAF7F2] border border-[#D8D0BD] text-[#1D3D3C]">
                      {dayApts.length}
                    </span>
                  </div>

                  <div className="space-y-2 min-h-40">
                    {dayApts.length === 0 ? (
                      <div className="text-[11px] text-stone-400 text-center pt-8">Livre</div>
                    ) : (
                      dayApts.map((apt) => (
                        <div
                          key={apt.id}
                          className="p-2.5 rounded-xl bg-[#FAF7F2] border border-[#E7DCCE] text-xs space-y-0.5"
                        >
                          <div className="flex items-start justify-between gap-1">
                            <span className="font-mono text-[10px] font-bold text-[#AD841D]">
                              {apt.startTime}
                            </span>
                            {onEditAppointment && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditAppointment(apt);
                                }}
                                className="text-stone-400 hover:text-[#AD841D] p-0.5 rounded"
                                title="Editar agendamento"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                          <span className="font-bold text-[#2D1914] block truncate">
                            {apt.clientName}
                          </span>
                          <span className="text-[10px] text-stone-500 block truncate">
                            {apt.serviceTitle}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 3. VISÃO POR FAIXA DE HORÁRIOS DO DIA */}
      {viewMode === "dia" && (
        <div className="bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#D8D0BD] shadow-xs space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#D8D0BD]/60">
            <div>
              <span className="text-[10px] uppercase font-bold tracking-widest text-[#80611F] block">
                Grade de Horários
              </span>
              <h3 className="text-sm sm:text-base font-bold text-[#1D3D3C] capitalize">
                {formattedSelectedDateLong}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNewAppointment(selectedDate)}
              className="px-3.5 py-2 text-xs font-bold text-[#1D3D3C] gold-gradient rounded-xl flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Novo Agendamento</span>
            </button>
          </div>

          <div className="divide-y divide-[#E7DCCE]/60">
            {["08:30", "09:30", "10:30", "11:30", "13:30", "14:30", "16:00", "17:30"].map((slotTime) => {
              const matchedApt = selectedDayAppointments.find(
                (a) => a.startTime.slice(0, 2) === slotTime.slice(0, 2)
              );

              return (
                <div key={slotTime} className="py-2.5 flex items-center justify-between text-xs gap-3">
                  <div className="w-12 sm:w-16 font-mono font-bold text-[#80611F] shrink-0">
                    {slotTime}
                  </div>

                  <div className="flex-1 min-w-0">
                    {matchedApt ? (
                      <div className="p-3 rounded-xl bg-[#1D3D3C] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-bold block truncate">
                            {matchedApt.startTime}–{matchedApt.endTime} • {matchedApt.clientName}
                          </span>
                          <span className="text-[11px] text-[#F0EFE3]/80 truncate block">
                            {matchedApt.serviceTitle}
                          </span>
                        </div>
                        <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
                          <span className="font-bold text-[#D9B85F]">{formatBRL(matchedApt.price)}</span>
                          {onEditAppointment && (
                            <button
                              type="button"
                              onClick={() => onEditAppointment(matchedApt)}
                              className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold flex items-center gap-1 border border-white/20"
                            >
                              <Edit3 className="w-3 h-3 text-[#D9B85F]" />
                              <span>Editar</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onNewAppointment(selectedDate, slotTime)}
                        className="w-full p-2.5 rounded-xl border border-dashed border-[#D8D0BD] text-[#736455] hover:border-[#C7A03A] hover:bg-[#FAF7F2] flex items-center justify-between transition-colors"
                      >
                        <span>Horário livre</span>
                        <span className="text-[11px] text-[#80611F] font-bold">+ Encaixar</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. VISÃO EM LISTA CRONOLÓGICA (ACCORDIONS POR DATA) */}
      {viewMode === "accordions" && (
        <div className="bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-4 sm:p-6 border border-[#D8D0BD] shadow-xs space-y-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#D8D0BD]/60">
            <div>
              <h3 className="text-sm sm:text-base font-bold text-[#1D3D3C]">
                Todos os Agendamentos Programados
              </h3>
              <p className="text-xs text-[#736455]">
                {chronologicalGroups.length} data(s) com clientes agendadas
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNewAppointment(selectedDate)}
              className="px-3.5 py-2 text-xs font-bold text-[#1D3D3C] gold-gradient rounded-xl shadow-2xs flex items-center gap-1 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Agendar</span>
            </button>
          </div>

          {chronologicalGroups.length === 0 ? (
            <div className="p-8 text-center bg-[#FAF7F2] rounded-2xl border border-[#D8D0BD] text-stone-500 text-xs">
              Nenhum agendamento programado encontrado.
            </div>
          ) : (
            <div className="space-y-3">
              {chronologicalGroups.map((group) => {
                const isExpanded = expandedDates[group.date] ?? true;
                const [y, m, d] = group.date.split("-");
                const dateObj = new Date(Number(y), Number(m) - 1, Number(d));
                const formattedDate = dateObj.toLocaleDateString("pt-BR", {
                  weekday: "short",
                  day: "2-digit",
                  month: "long",
                });

                return (
                  <div
                    key={group.date}
                    className="rounded-2xl border border-[#D8D0BD] bg-white overflow-hidden shadow-2xs"
                  >
                    <button
                      type="button"
                      onClick={() => toggleDateAccordion(group.date)}
                      className="w-full px-4 py-3 bg-[#FAF7F2] hover:bg-[#F4EFE6] flex items-center justify-between text-left transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-[#1D3D3C] text-[#D9B85F] flex items-center justify-center font-bold text-sm shrink-0">
                          {d}
                        </div>
                        <div className="min-w-0">
                          <h4 className="font-bold text-sm text-[#2D1914] capitalize truncate">
                            {formattedDate}
                          </h4>
                          <span className="text-[11px] text-[#736455]">
                            {group.count} atendimento(s)
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-bold text-xs text-emerald-800 font-mono">
                          {formatBRL(group.totalRevenue)}
                        </span>
                        <div className="p-1 rounded-lg text-stone-500 bg-white border border-[#D8D0BD]">
                          {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div className="p-3.5 space-y-2.5 bg-[#FCF5EB]/25">
                        {group.appointments.map((apt) => renderAppointmentRow(apt))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
