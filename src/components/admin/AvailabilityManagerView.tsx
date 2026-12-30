"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { createPortal } from "react-dom";
import { SupabaseDataService } from "@/lib/supabase/api";
import { AvailableDay, AvailabilityTemplate, DayAvailabilityConfig } from "@/types/availability";
import { Appointment } from "@/types/appointment";
import { isActiveAppointment } from "@/lib/utils";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  CheckCircle2,
  XCircle,
  Sliders,
  Sparkles,
  Info,
  Check,
  Plus,
  RefreshCw,
  Sun,
  Sunrise,
  Sunset,
  X,
} from "lucide-react";

interface AvailabilityManagerViewProps {
  orgId: string;
  professionalId: string;
  dataService?: typeof SupabaseDataService;
  appointments?: Appointment[];
  onOpenPreReservations?: () => void;
  onDrawerVisibilityChange?: (isOpen: boolean) => void;
}

export function AvailabilityManagerView({
  orgId,
  professionalId,
  dataService = SupabaseDataService,
  appointments = [],
  onDrawerVisibilityChange,
}: AvailabilityManagerViewProps) {
  const [currentYearMonth, setCurrentYearMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const [todayStr, setTodayStr] = useState("");

  useEffect(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    setTodayStr(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }, []);

  const [availableDays, setAvailableDays] = useState<AvailableDay[]>([]);
  const [templates, setTemplates] = useState<AvailabilityTemplate[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [toastMessage, setToastMessage] = useState<{ text: string; type: "success" | "error" | "info" } | null>(null);

  const [selectedDates, setSelectedDates] = useState<Set<string>>(new Set());
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);

  // Sincroniza estado do drawer com a página (oculta barra inferior mobile) e trava scroll de fundo no iOS
  const isSheetVisible = isMobileDrawerOpen && selectedDates.size > 0;
  useEffect(() => {
    onDrawerVisibilityChange?.(isSheetVisible);
    if (!isSheetVisible || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isSheetVisible, onDrawerVisibilityChange]);

  useEffect(() => {
    return () => {
      onDrawerVisibilityChange?.(false);
    };
  }, [onDrawerVisibilityChange]);

  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("19:00");
  const [hasLunchBreak, setHasLunchBreak] = useState(true);
  const [breakStart, setBreakStart] = useState("12:30");
  const [breakEnd, setBreakEnd] = useState("13:30");
  const [maxClients, setMaxClients] = useState(8);
  const [customNotes, setCustomNotes] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [isNewTemplateModalOpen, setIsNewTemplateModalOpen] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");

  const monthNames = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
  ];

  const showToast = (text: string, type: "success" | "error" | "info" = "success") => {
    setToastMessage({ text, type });
    setTimeout(() => {
      setToastMessage(null);
    }, 4500);
  };

  const loadMonthData = useCallback(async () => {
    setIsLoading(true);
    try {
      const padMonth = String(currentYearMonth.month).padStart(2, "0");
      const startDate = `${currentYearMonth.year}-${padMonth}-01`;
      const daysCount = new Date(currentYearMonth.year, currentYearMonth.month, 0).getDate();
      const endDate = `${currentYearMonth.year}-${padMonth}-${String(daysCount).padStart(2, "0")}`;

      const [days, tpls] = await Promise.all([
        dataService.getAvailableDays(professionalId, startDate, endDate),
        dataService.getAvailabilityTemplates(professionalId),
      ]);

      setAvailableDays(days);
      setTemplates(tpls);
    } catch (err) {
      console.error("Erro ao carregar dias disponíveis:", err);
      showToast("Não foi possível carregar a disponibilidade.", "error");
    } finally {
      setIsLoading(false);
    }
  }, [currentYearMonth, professionalId, dataService]);

  useEffect(() => {
    loadMonthData();
  }, [loadMonthData]);

  const handlePrevMonth = () => {
    if (currentYearMonth.month === 1) {
      setCurrentYearMonth({ year: currentYearMonth.year - 1, month: 12 });
    } else {
      setCurrentYearMonth({ ...currentYearMonth, month: currentYearMonth.month - 1 });
    }
    setSelectedDates(new Set());
    setIsMobileDrawerOpen(false);
  };

  const handleNextMonth = () => {
    if (currentYearMonth.month === 12) {
      setCurrentYearMonth({ year: currentYearMonth.year + 1, month: 1 });
    } else {
      setCurrentYearMonth({ ...currentYearMonth, month: currentYearMonth.month + 1 });
    }
    setSelectedDates(new Set());
    setIsMobileDrawerOpen(false);
  };

  const handleGoToday = () => {
    const now = new Date();
    setCurrentYearMonth({ year: now.getFullYear(), month: now.getMonth() + 1 });
    setSelectedDates(new Set());
    setIsMobileDrawerOpen(false);
  };

  const daysInMonth = new Date(currentYearMonth.year, currentYearMonth.month, 0).getDate();
  const startDayOffset = new Date(currentYearMonth.year, currentYearMonth.month - 1, 1).getDay();

  const openDaysMap = useMemo(() => {
    const map = new Map<string, AvailableDay>();
    availableDays.forEach((d) => {
      if (d.isOpen) {
        map.set(d.date, d);
      }
    });
    return map;
  }, [availableDays]);

  const appointmentsCountMap = useMemo(() => {
    const map = new Map<string, number>();
    const seenIds = new Set<string>();
    appointments.forEach((a) => {
      if (isActiveAppointment(a) && !seenIds.has(a.id)) {
        seenIds.add(a.id);
        map.set(a.date, (map.get(a.date) || 0) + 1);
      }
    });
    return map;
  }, [appointments]);

  const monthStats = useMemo(() => {
    let totalOpen = 0;
    let totalBooked = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const dayObj = openDaysMap.get(dateStr);
      if (dayObj) {
        totalOpen++;
        totalBooked += appointmentsCountMap.get(dateStr) || 0;
      }
    }

    return { totalOpen, totalClosed: daysInMonth - totalOpen, totalBooked };
  }, [daysInMonth, currentYearMonth, openDaysMap, appointmentsCountMap]);

  // Se 1 único dia aberto for selecionado, pré-carrega seus horários para edição rápida
  const toggleDateSelection = (dateStr: string) => {
    setSelectedDates((prev) => {
      const next = new Set(prev);
      if (next.has(dateStr)) {
        next.delete(dateStr);
      } else {
        next.add(dateStr);
      }

      if (next.size === 1) {
        const onlyDate = Array.from(next)[0];
        const existing = openDaysMap.get(onlyDate);
        if (existing) {
          setStartTime(existing.startTime.slice(0, 5));
          setEndTime(existing.endTime.slice(0, 5));
          if (existing.breakStart && existing.breakEnd) {
            setHasLunchBreak(true);
            setBreakStart(existing.breakStart.slice(0, 5));
            setBreakEnd(existing.breakEnd.slice(0, 5));
          } else {
            setHasLunchBreak(false);
          }
          setMaxClients(existing.maxClients || 8);
          setCustomNotes(existing.customNotes || "");
        }
      }
      return next;
    });
  };

  const singleSelectedDayInfo = useMemo(() => {
    if (selectedDates.size !== 1) return null;
    const onlyDate = Array.from(selectedDates)[0];
    return {
      dateStr: onlyDate,
      dayObj: openDaysMap.get(onlyDate) || null,
      clientCount: appointmentsCountMap.get(onlyDate) || 0,
    };
  }, [selectedDates, openDaysMap, appointmentsCountMap]);

  const anySelectedIsOpen = useMemo(() => {
    for (const d of selectedDates) {
      if (openDaysMap.has(d)) return true;
    }
    return false;
  }, [selectedDates, openDaysMap]);

  const selectTuesdayToSaturday = () => {
    const next = new Set<string>();
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(currentYearMonth.year, currentYearMonth.month - 1, day);
      const dayOfWeek = date.getDay();
      if (dayOfWeek >= 2 && dayOfWeek <= 6) {
        const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        next.add(dateStr);
      }
    }
    setSelectedDates(next);
    showToast(`${next.size} dias úteis (Ter–Sáb) selecionados.`);
  };

  const selectAllMonth = () => {
    const next = new Set<string>();
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      next.add(dateStr);
    }
    setSelectedDates(next);
    showToast(`Todos os ${daysInMonth} dias do mês selecionados.`);
  };

  const clearSelection = () => {
    setSelectedDates(new Set());
    setIsMobileDrawerOpen(false);
  };

  const applyQuickTime = (type: "manha" | "tarde" | "completo" | "estendido") => {
    switch (type) {
      case "manha":
        setStartTime("09:00");
        setEndTime("13:00");
        setHasLunchBreak(false);
        break;
      case "tarde":
        setStartTime("13:00");
        setEndTime("19:00");
        setHasLunchBreak(false);
        break;
      case "completo":
        setStartTime("09:00");
        setEndTime("19:00");
        setHasLunchBreak(true);
        setBreakStart("12:30");
        setBreakEnd("13:30");
        break;
      case "estendido":
        setStartTime("08:30");
        setEndTime("20:30");
        setHasLunchBreak(true);
        setBreakStart("12:00");
        setBreakEnd("13:00");
        break;
    }
  };

  const handleSaveBatch = async () => {
    if (selectedDates.size === 0) return;
    setIsSubmitting(true);
    try {
      const batchConfigs: (DayAvailabilityConfig & { professionalId: string; orgId: string })[] = Array.from(selectedDates).map(
        (date) => ({
          date,
          startTime,
          endTime,
          breakStart: hasLunchBreak ? breakStart : undefined,
          breakEnd: hasLunchBreak ? breakEnd : undefined,
          customNotes: customNotes.trim() || undefined,
          professionalId,
          orgId,
        })
      );

      const savedCount = await dataService.saveAvailableDaysBatch(batchConfigs);
      showToast(`✅ ${savedCount || selectedDates.size} dia(s) liberado(s) na agenda!`, "success");
      setSelectedDates(new Set());
      setIsMobileDrawerOpen(false);
      await loadMonthData();
    } catch (err) {
      console.error("Erro ao salvar dias em lote:", err);
      showToast("Houve um erro ao abrir os dias selecionados.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCloseSelectedDays = async () => {
    if (selectedDates.size === 0) return;
    setIsSubmitting(true);
    try {
      const toClose = Array.from(selectedDates).filter((d) => openDaysMap.has(d));
      await Promise.all(toClose.map((d) => dataService.closeAvailableDay(professionalId, d)));
      showToast(`${toClose.length} dia(s) fechado(s) na agenda.`, "info");
      setSelectedDates(new Set());
      setIsMobileDrawerOpen(false);
      await loadMonthData();
    } catch (err) {
      console.error("Erro ao fechar dias:", err);
      showToast("Erro ao fechar os dias selecionados.", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApplyTemplate = (tpl: AvailabilityTemplate) => {
    if (selectedDates.size === 0) {
      const nextDates = new Set<string>();
      for (let day = 1; day <= daysInMonth; day++) {
        const d = new Date(currentYearMonth.year, currentYearMonth.month - 1, day);
        const dayOfWeek = d.getDay();
        const conf = tpl.daysConfig.find((c) => c.dayOfWeek === dayOfWeek);
        if (conf && conf.isEnabled) {
          const dateStr = `${currentYearMonth.year}-${String(currentYearMonth.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
          nextDates.add(dateStr);
        }
      }
      setSelectedDates(nextDates);
    }

    const firstEnabled = tpl.daysConfig.find((c) => c.isEnabled);
    if (firstEnabled) {
      setStartTime(firstEnabled.startTime);
      setEndTime(firstEnabled.endTime);
      if (firstEnabled.breakStart && firstEnabled.breakEnd) {
        setHasLunchBreak(true);
        setBreakStart(firstEnabled.breakStart);
        setBreakEnd(firstEnabled.breakEnd);
      } else {
        setHasLunchBreak(false);
      }
    }

    showToast(`Template "${tpl.name}" aplicado. Confirme em "Liberar Dias".`, "info");
  };

  const handleSaveAsTemplate = async () => {
    if (!newTemplateName.trim()) return;
    try {
      const daysConfig = [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
        dayOfWeek: dow,
        startTime,
        endTime,
        breakStart: hasLunchBreak ? breakStart : undefined,
        breakEnd: hasLunchBreak ? breakEnd : undefined,
        isEnabled: dow >= 2 && dow <= 6,
      }));

      await dataService.saveAvailabilityTemplate({
        orgId,
        professionalId,
        name: newTemplateName.trim(),
        daysConfig,
      });

      showToast(`Template "${newTemplateName}" salvo!`, "success");
      setNewTemplateName("");
      setIsNewTemplateModalOpen(false);
      await loadMonthData();
    } catch (err) {
      console.error("Erro ao salvar template:", err);
      showToast("Não foi possível salvar o template.", "error");
    }
  };

  // Campos do formulário de turno (corpo rolável no mobile)
  const renderShiftConfigFields = () => (
    <div data-tutorial="abertura-time-config" className="space-y-4 text-[#1D3D3C]">
      {/* Chips de Turnos Rápidos */}
      <div className="space-y-1.5">
        <span className="text-[11px] font-bold text-[#80611F] uppercase tracking-wider block">
          Turno Rápido (1 toque):
        </span>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => applyQuickTime("manha")}
            className="p-2.5 rounded-xl bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hover:border-[#C7A03A]"
          >
            <Sunrise className="w-3.5 h-3.5 text-[#C7A03A]" />
            <span>Manhã 9h–13h</span>
          </button>

          <button
            type="button"
            onClick={() => applyQuickTime("tarde")}
            className="p-2.5 rounded-xl bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hover:border-[#C7A03A]"
          >
            <Sunset className="w-3.5 h-3.5 text-[#80611F]" />
            <span>Tarde 13h–19h</span>
          </button>

          <button
            type="button"
            onClick={() => applyQuickTime("completo")}
            className="p-2.5 rounded-xl bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hover:border-[#C7A03A]"
          >
            <Sun className="w-3.5 h-3.5 text-amber-500" />
            <span>Completo 9h–19h</span>
          </button>

          <button
            type="button"
            onClick={() => applyQuickTime("estendido")}
            className="p-2.5 rounded-xl bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-xs font-semibold flex items-center justify-center gap-1.5 transition-all hover:border-[#C7A03A]"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#C7A03A]" />
            <span>Estendido 8h30–20h30</span>
          </button>
        </div>
      </div>

      {/* Início, Fim e Limite */}
      <div className="grid grid-cols-2 gap-2.5">
        <div>
          <label className="text-[11px] font-bold text-[#1D3D3C] block mb-1">Início:</label>
          <input
            type="time"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0BD] text-[#1D3D3C] font-semibold text-xs outline-none focus:border-[#C7A03A]"
          />
        </div>
        <div>
          <label className="text-[11px] font-bold text-[#1D3D3C] block mb-1">Término:</label>
          <input
            type="time"
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0BD] text-[#1D3D3C] font-semibold text-xs outline-none focus:border-[#C7A03A]"
          />
        </div>
      </div>

      {/* Almoço & Limite */}
      <div className="p-3 rounded-xl bg-white border border-[#D8D0BD] space-y-2.5">
        <div className="flex items-center justify-between">
          <label htmlFor="lunchToggle" className="text-xs font-bold text-[#1D3D3C] flex items-center gap-1.5 cursor-pointer">
            <Coffee className="w-3.5 h-3.5 text-[#C7A03A]" />
            <span>Pausa de Almoço</span>
          </label>
          <input
            type="checkbox"
            id="lunchToggle"
            checked={hasLunchBreak}
            onChange={(e) => setHasLunchBreak(e.target.checked)}
            className="w-4 h-4 rounded accent-[#1D3D3C] cursor-pointer"
          />
        </div>

        {hasLunchBreak && (
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#E7DCCE]/60 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-[#736455]">De:</span>
              <input
                type="time"
                value={breakStart}
                onChange={(e) => setBreakStart(e.target.value)}
                className="w-full px-2 py-1 rounded-lg bg-[#FAF7F2] border border-[#D8D0BD] text-xs outline-none"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[#736455]">Até:</span>
              <input
                type="time"
                value={breakEnd}
                onChange={(e) => setBreakEnd(e.target.value)}
                className="w-full px-2 py-1 rounded-lg bg-[#FAF7F2] border border-[#D8D0BD] text-xs outline-none"
              />
            </div>
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div>
          <label className="text-[11px] font-bold text-[#1D3D3C] block mb-1">Máx/Dia:</label>
          <input
            type="number"
            min={1}
            max={25}
            value={maxClients}
            onChange={(e) => setMaxClients(Number(e.target.value))}
            className="w-full px-2.5 py-2 rounded-xl bg-white border border-[#D8D0BD] text-xs font-semibold outline-none"
          />
        </div>
        <div className="col-span-2">
          <label className="text-[11px] font-bold text-[#1D3D3C] block mb-1">Nota (opcional):</label>
          <input
            type="text"
            placeholder="Ex: Apoio assistente"
            value={customNotes}
            onChange={(e) => setCustomNotes(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D0BD] text-xs outline-none"
          />
        </div>
      </div>

      {/* Templates Salvos */}
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        {templates.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            onClick={() => handleApplyTemplate(tpl)}
            className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-[11px] font-semibold text-[#1D3D3C]"
          >
            {tpl.name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setIsNewTemplateModalOpen(true)}
          className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] border border-[#C7A03A]/50 text-[11px] font-semibold text-[#80611F] flex items-center gap-1"
        >
          <Plus className="w-3 h-3 text-[#C7A03A]" />
          <span>Salvar Modelo</span>
        </button>
      </div>
    </div>
  );

  // Botões de ação (inline no desktop e fixos no rodapé da gaveta mobile acima da safe-area)
  const renderShiftActionButtons = () => (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={handleSaveBatch}
        disabled={isSubmitting || selectedDates.size === 0}
        className="w-full py-3 rounded-xl gold-gradient text-[#1D3D3C] font-extrabold text-xs shadow-md flex items-center justify-center gap-2 transition-all active:scale-95 disabled:opacity-50"
      >
        {isSubmitting ? (
          <RefreshCw className="w-4 h-4 animate-spin" />
        ) : (
          <Check className="w-4 h-4 stroke-[3]" />
        )}
        <span>Liberar {selectedDates.size} dia(s) na Agenda</span>
      </button>

      <div className="flex items-center gap-2">
        {anySelectedIsOpen && (
          <button
            type="button"
            onClick={handleCloseSelectedDays}
            disabled={isSubmitting}
            className="flex-1 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <XCircle className="w-3.5 h-3.5 shrink-0" />
            <span>Fechar Dia(s)</span>
          </button>
        )}
        <button
          type="button"
          onClick={clearSelection}
          className="flex-1 py-2.5 rounded-xl bg-white hover:bg-[#FAF7F2] text-[#736455] border border-[#D8D0BD] text-xs font-semibold"
        >
          Limpar Seleção
        </button>
      </div>
    </div>
  );

  return (
    <div className="space-y-4 sm:space-y-5 relative">
      {/* Toast */}
      {toastMessage && (
        <div
          className={`fixed bottom-[calc(5.25rem+env(safe-area-inset-bottom))] md:bottom-6 right-4 left-4 sm:left-auto sm:right-6 z-50 px-4 py-3 rounded-2xl shadow-xl border flex items-center gap-2.5 text-xs font-semibold animate-fade-in max-w-md mx-auto sm:mx-0 ${
            toastMessage.type === "success"
              ? "bg-[#1D3D3C] text-[#FCF5EB] border-[#C7A03A]/60"
              : toastMessage.type === "error"
              ? "bg-red-950 text-red-100 border-red-500"
              : "bg-[#FCF5EB] text-[#1D3D3C] border-[#D8D0BD]"
          }`}
        >
          {toastMessage.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-[#D9B85F] shrink-0" />
          ) : toastMessage.type === "error" ? (
            <XCircle className="w-4 h-4 text-red-400 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-[#80611F] shrink-0" />
          )}
          <span>{toastMessage.text}</span>
        </div>
      )}

      {/* BARRA DE TOPO ENXUTA: MÊS + KPIs + SELEÇÃO RÁPIDA */}
      <div className="bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-3.5 sm:p-5 border border-[#D8D0BD] shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <div className="flex items-center bg-[#FAF7F2] rounded-xl border border-[#D8D0BD] p-1">
              <button
                type="button"
                onClick={handlePrevMonth}
                className="w-8 h-8 rounded-lg hover:bg-white text-[#1D3D3C] flex items-center justify-center"
                title="Mês Anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-2.5 text-sm sm:text-base font-bold text-[#1D3D3C] whitespace-nowrap">
                {monthNames[currentYearMonth.month - 1]} {currentYearMonth.year}
              </span>
              <button
                type="button"
                onClick={handleNextMonth}
                className="w-8 h-8 rounded-lg hover:bg-white text-[#1D3D3C] flex items-center justify-center"
                title="Próximo Mês"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleGoToday}
              className="px-3 py-1.5 rounded-xl bg-[#FCF9F0] border border-[#C7A03A]/50 text-xs font-bold text-[#80611F]"
            >
              Hoje
            </button>

            <button
              type="button"
              onClick={loadMonthData}
              disabled={isLoading}
              className="w-8 h-8 rounded-xl bg-[#FAF7F2] border border-[#D8D0BD] text-[#736455] flex items-center justify-center"
              title="Recarregar"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin text-[#C7A03A]" : ""}`} />
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
              {monthStats.totalOpen} abertos
            </span>
            <span className="px-2.5 py-1 rounded-full bg-[#FAF7F2] text-[#736455] border border-[#D8D0BD] font-semibold">
              {monthStats.totalBooked} agendados
            </span>
          </div>
        </div>

        {/* Seleção Rápida + Legenda Compacta */}
        <div
          data-tutorial="abertura-batch-actions"
          className="pt-2.5 border-t border-[#E7DCCE]/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-bold text-[#80611F] mr-1 flex items-center gap-1">
              <Sliders className="w-3 h-3 text-[#C7A03A]" />
              <span>Selecionar:</span>
            </span>
            <button
              type="button"
              onClick={selectTuesdayToSaturday}
              className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] hover:bg-[#EEE8DD] border border-[#D8D0BD] text-xs font-semibold text-[#1D3D3C]"
            >
              Terça a Sábado
            </button>
            <button
              type="button"
              onClick={selectAllMonth}
              className="px-2.5 py-1 rounded-lg bg-[#FAF7F2] hover:bg-[#EEE8DD] border border-[#D8D0BD] text-xs font-semibold text-[#1D3D3C]"
            >
              Mês Inteiro
            </button>
            {selectedDates.size > 0 && (
              <button
                type="button"
                onClick={clearSelection}
                className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700"
              >
                ✕ Limpar ({selectedDates.size})
              </button>
            )}
          </div>

          {/* Legenda minimalista em pílulas de pontos */}
          <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[#736455]">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" /> Aberto
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" /> &gt;70%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-400" /> Lotado
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E5DEC9]" /> Fechado
            </span>
          </div>
        </div>
      </div>

      {/* CORPO SPLIT-VIEW: MATRIZ DE PÍLULAS À ESQUERDA + PAINEL DE TURNOS À DIREITA (DESKTOP) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
        <div
          data-tutorial="abertura-calendar-grid"
          className="lg:col-span-7 bg-white/90 backdrop-blur-md rounded-2xl sm:rounded-3xl p-3 sm:p-5 border border-[#D8D0BD] shadow-xs space-y-2.5"
        >
          {/* Cabeçalho de Dias da Semana */}
          <div className="grid grid-cols-7 text-center text-[11px] font-bold text-[#80611F] pb-1.5 border-b border-[#E7DCCE]/60">
            {["D", "S", "T", "Q", "Q", "S", "S"].map((wd, idx) => (
              <span key={idx} className={idx === 0 ? "text-stone-400 sm:hidden" : "sm:hidden"}>
                {wd}
              </span>
            ))}
            {["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"].map((wd, idx) => (
              <span key={wd} className={`hidden sm:inline ${idx === 0 ? "text-stone-400" : ""}`}>
                {wd}
              </span>
            ))}
          </div>

          {/* Matriz Limpa de Pílulas Coloridas por Status (Zero texto espremido no celular!) */}
          <div className="grid grid-cols-7 gap-1.5 sm:gap-2 pt-1">
            {[...Array(startDayOffset)].map((_, i) => (
              <div key={`empty-${i}`} className="h-11 sm:h-20 rounded-xl bg-[#FAF7F2]/40" />
            ))}

            {[...Array(daysInMonth)].map((_, i) => {
              const dayNum = i + 1;
              const padDay = String(dayNum).padStart(2, "0");
              const padMonth = String(currentYearMonth.month).padStart(2, "0");
              const dateStr = `${currentYearMonth.year}-${padMonth}-${padDay}`;

              const isOpen = openDaysMap.has(dateStr);
              const dayObj = openDaysMap.get(dateStr);
              const isSelected = selectedDates.has(dateStr);
              const isToday = Boolean(todayStr && dateStr === todayStr);

              const clientCount = appointmentsCountMap.get(dateStr) || 0;
              const maxClientsForDay = dayObj?.maxClients || 8;
              const occupationRatio = maxClientsForDay > 0 ? clientCount / maxClientsForDay : 0;
              const isFull = isOpen && (clientCount >= maxClientsForDay || occupationRatio >= 1);
              const isHighOccupation = isOpen && !isFull && occupationRatio >= 0.7;

              let pillClasses =
                "bg-[#FAF7F2] border-[#E7DCCE] text-stone-500 hover:border-[#C7A03A]/50";

              if (isOpen) {
                if (isFull) {
                  pillClasses = "bg-rose-100/90 border-rose-300 text-rose-950 font-bold";
                } else if (isHighOccupation) {
                  pillClasses = "bg-amber-100/90 border-amber-300 text-amber-950 font-bold";
                } else {
                  pillClasses = "bg-emerald-100/85 border-emerald-300 text-emerald-950 font-bold";
                }
              }

              if (isSelected) {
                pillClasses =
                  "bg-[#1D3D3C] border-[#C7A03A] text-[#D9B85F] ring-2 ring-[#C7A03A] font-extrabold shadow-sm scale-[1.03]";
              } else if (isToday) {
                pillClasses += " ring-2 ring-[#C7A03A]/60";
              }

              return (
                <button
                  key={dateStr}
                  type="button"
                  onClick={() => toggleDateSelection(dateStr)}
                  className={`relative h-11 sm:h-20 p-1 sm:p-2 rounded-xl sm:rounded-2xl border transition-all duration-150 flex flex-col items-center sm:items-start justify-center sm:justify-between select-none active:scale-95 ${pillClasses}`}
                >
                  <div className="flex items-center justify-center sm:justify-between w-full">
                    <span className="text-sm sm:text-xs leading-none">{dayNum}</span>
                    {isSelected && (
                      <Check className="hidden sm:block w-3.5 h-3.5 text-[#D9B85F] stroke-[3]" />
                    )}
                  </div>

                  {/* Mobile: apenas ponto indicador limpo quando há clientes agendadas */}
                  {isOpen && clientCount > 0 && (
                    <span
                      className={`sm:hidden w-1.5 h-1.5 rounded-full mt-1 ${
                        isSelected ? "bg-[#D9B85F]" : "bg-current opacity-75"
                      }`}
                    />
                  )}

                  {/* Tablet/Desktop (sm+): horário resumido elegante */}
                  <div className="hidden sm:block w-full text-left">
                    {isOpen ? (
                      <>
                        <div
                          className={`text-[10px] font-bold truncate ${
                            isSelected ? "text-white" : "text-[#1D3D3C]"
                          }`}
                        >
                          {dayObj?.startTime.slice(0, 5)}–{dayObj?.endTime.slice(0, 5)}
                        </div>
                        <div
                          className={`text-[9.5px] truncate ${
                            isSelected ? "text-[#F0EFE3]/80" : "opacity-80"
                          }`}
                        >
                          {clientCount > 0 ? `${clientCount} agend.` : "Livre"}
                        </div>
                      </>
                    ) : (
                      <span className="text-[10px] opacity-60">Fechado</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Resumo Rápido quando 1 único dia é tocado (especialmente útil no Mobile!) */}
          {singleSelectedDayInfo && (
            <div className="mt-2 p-3 rounded-xl bg-[#FCF9F0] border border-[#C7A03A]/50 flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <span className="font-bold text-[#1D3D3C] block">
                  Dia {singleSelectedDayInfo.dateStr.split("-").reverse().join("/")}:{" "}
                  {singleSelectedDayInfo.dayObj ? (
                    <span className="text-emerald-800">
                      Aberto ({singleSelectedDayInfo.dayObj.startTime.slice(0, 5)} às{" "}
                      {singleSelectedDayInfo.dayObj.endTime.slice(0, 5)})
                    </span>
                  ) : (
                    <span className="text-stone-600">Fechado</span>
                  )}
                </span>
                {singleSelectedDayInfo.dayObj?.breakStart && (
                  <span className="text-[11px] text-[#736455] block">
                    Pausa: {singleSelectedDayInfo.dayObj.breakStart.slice(0, 5)}–
                    {singleSelectedDayInfo.dayObj.breakEnd?.slice(0, 5)} •{" "}
                    {singleSelectedDayInfo.clientCount} agendamento(s)
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                {singleSelectedDayInfo.dayObj && (
                  <button
                    type="button"
                    onClick={handleCloseSelectedDays}
                    disabled={isSubmitting}
                    className="lg:hidden px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-xs flex items-center gap-1 shrink-0 disabled:opacity-50 active:scale-95"
                  >
                    <XCircle className="w-3.5 h-3.5 shrink-0" />
                    <span>Fechar Dia</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsMobileDrawerOpen(true)}
                  className="lg:hidden px-3 py-1.5 rounded-xl bg-[#1D3D3C] text-[#D9B85F] font-bold text-xs shrink-0 active:scale-95"
                >
                  Editar Turno
                </button>
              </div>
            </div>
          )}
        </div>

        {/* PAINEL LATERAL FIXO NO DESKTOP (lg+) */}
        <div className="hidden lg:block lg:col-span-5 lg:sticky lg:top-20 bg-[#FCF5EB] rounded-3xl border border-[#C7A03A]/50 p-5 shadow-xs">
          {selectedDates.size === 0 ? (
            <div className="py-8 px-3 text-center space-y-3">
              <div className="w-11 h-11 rounded-2xl bg-[#C7A03A]/15 border border-[#C7A03A]/40 flex items-center justify-center text-[#80611F] mx-auto">
                <Clock className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-[#1D3D3C]">
                Toque nos dias para configurar turnos
              </h3>
              <p className="text-xs text-[#736455] leading-relaxed">
                Selecione um ou vários dias no calendário ao lado (ou use <strong>Terça a Sábado</strong>) para liberar horários ou fechar datas.
              </p>

              {templates.length > 0 && (
                <div className="pt-3 border-t border-[#D8D0BD]/70 space-y-2">
                  <span className="text-[11px] font-bold text-[#80611F] uppercase tracking-wider block">
                    Ou aplique um Modelo no Mês:
                  </span>
                  <div className="flex flex-wrap justify-center gap-1.5">
                    {templates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => handleApplyTemplate(tpl)}
                        className="px-3 py-1.5 rounded-xl bg-white hover:bg-[#FAF7F2] border border-[#D8D0BD] text-xs font-semibold text-[#1D3D3C]"
                      >
                        {tpl.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="pb-3 border-b border-[#D8D0BD] flex items-center justify-between">
                <div>
                  <span className="text-[10px] uppercase font-bold tracking-wider text-[#80611F] block">
                    Configuração em Lote
                  </span>
                  <h3 className="text-base font-extrabold text-[#1D3D3C]">
                    {selectedDates.size} dia(s) selecionado(s)
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-xs font-semibold text-[#736455] hover:text-[#1D3D3C]"
                >
                  Limpar
                </button>
              </div>
              {renderShiftConfigFields()}
              <div className="pt-3 border-t border-[#D8D0BD]">
                {renderShiftActionButtons()}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* BARRA FLUTUANTE INFERIOR NO CELULAR/TABLET (< lg) QUANDO HÁ DIAS SELECIONADOS */}
      {selectedDates.size > 0 && !isMobileDrawerOpen && (
        <div className="lg:hidden sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 bg-[#1D3D3C] text-white p-3 rounded-2xl shadow-xl border border-[#C7A03A]/60 flex items-center justify-between gap-2 animate-fade-in">
          <div className="min-w-0 pl-1">
            <span className="text-xs font-extrabold text-[#D9B85F] block">
              {selectedDates.size} dia(s) marcado(s)
            </span>
            <span className="text-[11px] text-[#F0EFE3]/85 block truncate">
              Turno: {startTime}–{endTime}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              className="px-3.5 py-2 rounded-xl gold-gradient text-[#1D3D3C] text-xs font-extrabold shadow-xs active:scale-95"
            >
              Configurar / Abrir
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="w-8 h-8 rounded-xl bg-white/10 text-white flex items-center justify-center"
              aria-label="Limpar seleção"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* GAVETA BOTTOM SHEET DE CONFIGURAÇÃO DE TURNO NO MOBILE/TABLET (< lg) */}
      {isSheetVisible &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="lg:hidden fixed inset-0 z-[90] bg-black/60 backdrop-blur-xs flex flex-col justify-end animate-fade-in"
            onClick={() => setIsMobileDrawerOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-[#FCF5EB] rounded-t-[28px] border-t border-x border-[#D8D0BD] max-h-[88vh] supports-[height:100dvh]:max-h-[90dvh] flex flex-col overflow-hidden shadow-2xl"
            >
              {/* Cabeçalho fixo */}
              <div className="shrink-0 px-4 pt-3 pb-2.5 border-b border-[#D8D0BD] space-y-2.5">
                <div className="w-11 h-1.5 bg-[#D8D0BD] rounded-full mx-auto" />
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[10px] uppercase font-bold tracking-wider text-[#80611F] block">
                      Configurar Disponibilidade
                    </span>
                    <h3 className="text-base font-extrabold text-[#1D3D3C]">
                      {selectedDates.size} dia(s) selecionado(s)
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsMobileDrawerOpen(false)}
                    className="w-9 h-9 rounded-full bg-white border border-[#D8D0BD] flex items-center justify-center text-[#736455] active:scale-95"
                    aria-label="Fechar painel"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Corpo rolável */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4">
                {renderShiftConfigFields()}
              </div>

              {/* Rodapé fixo sempre visível (acima da barra/home indicator do iPhone e Android) */}
              <div className="shrink-0 border-t border-[#D8D0BD] bg-[#FCF5EB] px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-6px_20px_rgba(29,61,60,0.08)]">
                {renderShiftActionButtons()}
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Modal para Salvar Novo Template */}
      {isNewTemplateModalOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden">
            <div className="bg-white border-t border-x sm:border border-[#D8D0BD] rounded-t-[28px] sm:rounded-3xl max-w-md w-full max-h-[90dvh] overflow-y-auto p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-6 space-y-4 shadow-2xl text-[#1D3D3C]">
            <div className="w-12 h-1.5 bg-[#D8D0BD] rounded-full mx-auto -mt-1 mb-2 sm:hidden" />

            <div className="flex items-center justify-between pb-3 border-b border-[#D8D0BD]">
              <h4 className="text-base font-bold text-[#1D3D3C] flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#C7A03A]" />
                <span>Salvar Turno como Modelo</span>
              </h4>
              <button
                type="button"
                onClick={() => setIsNewTemplateModalOpen(false)}
                className="w-7 h-7 rounded-full bg-[#FAF7F2] text-[#736455] flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[#736455]">
              Modelo com horário <strong className="text-[#1D3D3C]">{startTime} às {endTime}</strong>
              {hasLunchBreak ? ` (pausa ${breakStart}–${breakEnd})` : " (sem pausa)"}.
            </p>

            <div>
              <label className="text-xs font-bold text-[#1D3D3C] block mb-1.5">Nome do Modelo:</label>
              <input
                type="text"
                placeholder="Ex: Semana Padrão Salão"
                value={newTemplateName}
                onChange={(e) => setNewTemplateName(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#D8D0BD] text-[#1D3D3C] text-xs outline-none focus:border-[#C7A03A]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsNewTemplateModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-[#FAF7F2] text-xs font-semibold text-[#736455] border border-[#D8D0BD]"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveAsTemplate}
                className="px-5 py-2 rounded-xl gold-gradient text-[#1D3D3C] text-xs font-bold shadow-md"
              >
                Salvar Modelo
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
