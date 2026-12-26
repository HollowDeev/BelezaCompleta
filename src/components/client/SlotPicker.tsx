"use client";

import { useState, useEffect, useMemo } from "react";
import { ServiceItem } from "@/types/service";
import { Appointment, AppointmentProcedureItem } from "@/types/appointment";
import { SalonClient } from "@/types/client";
import { AvailableDay, PreReservation, PreferredPeriod } from "@/types/availability";
import {
  calculateAvailableSlots,
  calculateDaySlotGrid,
  validateServiceDateRestriction,
  AvailableSlot,
  DaySlotItem,
} from "@/lib/scheduling/engine";
import { BlackFridayCampaign, BlackFridayCampaignRow } from "@/types/blackFriday";
import { SalonStore } from "@/lib/storage/localStore";
import { SupabaseDataService } from "@/lib/supabase/api";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { formatBRL, parseHHmmToMinutes } from "@/lib/utils";
import {
  Calendar,
  Clock,
  Sparkles,
  ArrowRight,
  ArrowLeft,
  CheckCircle2,
  Zap,
  Lock,
  Eye,
  EyeOff,
  User,
  Phone,
  AlertCircle,
  Sun,
  Moon,
  CalendarDays,
  ShieldCheck,
  Check,
  Send,
  Star,
  Info,
} from "lucide-react";
import confetti from "canvas-confetti";

interface SlotPickerProps {
  service: ServiceItem;
  existingAppointments: Appointment[];
  availableDays?: AvailableDay[];
  onConfirmBooking: (appointment: Appointment) => void | Promise<void>;
  onCancel: () => void;
  onRequestPreReservation?: (preReservation: PreReservation) => void;
  campaign?: BlackFridayCampaign | BlackFridayCampaignRow | null;
  blackFridayCampaign?: BlackFridayCampaign | BlackFridayCampaignRow | null;
}

// Gera os próximos 21 dias para o seletor visual
function getUpcomingDays(count = 21) {
  const days = [];
  const base = new Date();
  for (let i = 0; i < count; i++) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const isoDate = `${yyyy}-${mm}-${dd}`;
    const weekDay = d.toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", "");
    const month = d.toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
    days.push({
      dateStr: isoDate,
      dayNum: d.getDate(),
      weekDay: weekDay.charAt(0).toUpperCase() + weekDay.slice(1),
      month: month.charAt(0).toUpperCase() + month.slice(1),
      isToday: i === 0,
      isTomorrow: i === 1,
    });
  }
  return days;
}

export function SlotPicker({
  service,
  existingAppointments,
  availableDays: initialAvailableDays,
  onConfirmBooking,
  onCancel,
  onRequestPreReservation,
  campaign: propCampaign,
  blackFridayCampaign: propBlackFridayCampaign,
}: SlotPickerProps) {
  const activeCampaign = propCampaign ?? propBlackFridayCampaign ?? null;
  const [upcomingDays, setUpcomingDays] = useState<{
    dateStr: string;
    dayNum: number;
    weekDay: string;
    month: string;
    isToday: boolean;
    isTomorrow: boolean;
  }[]>([]);
  const [selectedDate, setSelectedDate] = useState("");

  useEffect(() => {
    const days = getUpcomingDays(21);
    setUpcomingDays(days);
    setSelectedDate(days[0]?.dateStr || "");
  }, []);
  const [selectedSlot, setSelectedSlot] = useState<AvailableSlot | null>(null);
  const [slotFilter, setSlotFilter] = useState<"all" | "encaixes" | "manha" | "tarde">("all");

  // Dias com agenda aberta pela profissional
  const [daysList, setDaysList] = useState<AvailableDay[]>(initialAvailableDays || []);
  const [isLoadingDays, setIsLoadingDays] = useState(!initialAvailableDays);

  // Sessão da Cliente
  const [activeClient, setActiveClient] = useState<SalonClient | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("register");

  // Formulário de Identificação / Autenticação
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [clientPassword, setClientPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);
  const [isQuoteSuccess, setIsQuoteSuccess] = useState(false);

  // Estado de Pré-Reserva
  const [preReservationPeriod, setPreReservationPeriod] = useState<PreferredPeriod>("qualquer");
  const [preReservationNotes, setPreReservationNotes] = useState("");
  const [isSubmittingPreReservation, setIsSubmittingPreReservation] = useState(false);
  const [preReservationSuccess, setPreReservationSuccess] = useState(false);
  const [createdPreReservation, setCreatedPreReservation] = useState<PreReservation | null>(null);

  // Carrega cliente ativo se já houver sessão
  useEffect(() => {
    const existing = SalonStore.getActiveClient();
    if (existing) {
      setActiveClient(existing);
      setClientName(existing.name);
      setClientPhone(existing.phone);
    }
  }, []);

  // Carrega os dias disponíveis da profissional
  useEffect(() => {
    if (initialAvailableDays && initialAvailableDays.length > 0) {
      setDaysList(initialAvailableDays);
      setIsLoadingDays(false);
      return;
    }

    const local = SalonStore.getAvailableDays(service.professionalId || "user-gleicy-ronha");
    if (local && local.length > 0) {
      setDaysList(local);
    }

    const todayStr = new Date().toISOString().split("T")[0];
    const futureDate = new Date(Date.now() + 60 * 86400000).toISOString().split("T")[0];

    SupabaseDataService.getAvailableDays(
      service.professionalId || "user-gleicy-ronha",
      todayStr,
      futureDate
    ).then((remote) => {
      if (remote && remote.length > 0) {
        setDaysList(remote);
      }
      setIsLoadingDays(false);
    }).catch(() => {
      setIsLoadingDays(false);
    });
  }, [initialAvailableDays, service.professionalId]);

  // Mapeamento de disponibilidade para as pílulas de dias (Aberto c/ vagas, Esgotado ou Fechado)
  const dayAvailabilityMap = useMemo(() => {
    const map: Record<string, { isOpen: boolean; hasSlots: boolean; availableCount: number }> = {};
    upcomingDays.forEach((day) => {
      const dConfig = daysList.find((d) => d.date === day.dateStr && d.isOpen);
      if (!dConfig) {
        map[day.dateStr] = { isOpen: false, hasSlots: false, availableCount: 0 };
      } else {
        const slots = calculateAvailableSlots(
          service,
          day.dateStr,
          service.professionalId || "user-gleicy-ronha",
          existingAppointments,
          {
            openMinutes: parseHHmmToMinutes(dConfig.startTime),
            closeMinutes: parseHHmmToMinutes(dConfig.endTime),
            breakStartMinutes: dConfig.breakStart ? parseHHmmToMinutes(dConfig.breakStart) : undefined,
            breakEndMinutes: dConfig.breakEnd ? parseHHmmToMinutes(dConfig.breakEnd) : undefined,
            slotIntervalMinutes: 30,
            blackFridayCampaign: activeCampaign,
          }
        );
        map[day.dateStr] = {
          isOpen: true,
          hasSlots: slots.length > 0,
          availableCount: slots.length,
        };
      }
    });
    return map;
  }, [upcomingDays, daysList, service, existingAppointments, activeCampaign]);

  // Configuração do dia selecionado
  const currentDayConfig = useMemo(() => {
    return daysList.find((d) => d.date === selectedDate && d.isOpen);
  }, [daysList, selectedDate]);

  const isDayOpen = Boolean(currentDayConfig);

  // Validação de restrição de data da Black Friday
  const dateRestriction = useMemo(() => {
    return validateServiceDateRestriction(service, selectedDate, activeCampaign);
  }, [service, selectedDate, activeCampaign]);

  // Calcula a grade completa de horários do dia (incluindo ocupados por agendamento e pausas)
  const dayGridSlots = useMemo(() => {
    if (!isDayOpen) return [];

    const salonConfig = {
      openMinutes: currentDayConfig ? parseHHmmToMinutes(currentDayConfig.startTime) : 8 * 60 + 30,
      closeMinutes: currentDayConfig ? parseHHmmToMinutes(currentDayConfig.endTime) : 19 * 60,
      breakStartMinutes: currentDayConfig?.breakStart ? parseHHmmToMinutes(currentDayConfig.breakStart) : undefined,
      breakEndMinutes: currentDayConfig?.breakEnd ? parseHHmmToMinutes(currentDayConfig.breakEnd) : undefined,
      slotIntervalMinutes: 30,
      blackFridayCampaign: activeCampaign,
    };

    return calculateDaySlotGrid(
      service,
      selectedDate,
      service.professionalId || "user-gleicy-ronha",
      existingAppointments,
      salonConfig
    );
  }, [service, selectedDate, existingAppointments, isDayOpen, currentDayConfig, activeCampaign]);

  const availableSlots = useMemo(() => dayGridSlots.filter((s) => s.isAvailable), [dayGridSlots]);
  const availableSlotsCount = availableSlots.length;
  const encaixesCount = useMemo(() => dayGridSlots.filter((s) => s.isEncaixe).length, [dayGridSlots]);
  const occupiedCount = useMemo(() => dayGridSlots.filter((s) => s.status === "occupied").length, [dayGridSlots]);

  // Filtra apenas horários livres por período (experiência limpa para a cliente final)
  const filteredSlots = useMemo(() => {
    return availableSlots.filter((slot) => {
      const hour = parseInt(slot.time.split(":")[0], 10);
      if (slotFilter === "manha") return hour < 12;
      if (slotFilter === "tarde") return hour >= 12;
      return true;
    });
  }, [availableSlots, slotFilter]);

  // Alterna conta / logout do cliente
  const handleSwitchAccount = () => {
    SalonStore.setActiveClient(null);
    setActiveClient(null);
    setClientName("");
    setClientPhone("");
    setClientPassword("");
    setAuthMode("login");
  };

  const registerOrUpdateClient = async (clientPayload: SalonClient): Promise<SalonClient> => {
    if (!isSupabaseConfigured) {
      return SupabaseDataService.saveClient(clientPayload);
    }
    const res = await fetch("/api/public/client-auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "register",
        name: clientPayload.name,
        phone: clientPayload.phone,
        password: clientPayload.password,
        email: clientPayload.email,
        lastVisitAt: clientPayload.lastVisitAt,
        lastServiceTitle: clientPayload.lastServiceTitle,
      }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !data?.client) {
      throw new Error(data?.message || "Erro ao registrar dados da cliente.");
    }
    return data.client as SalonClient;
  };

  // Submissão do Agendamento com Autenticação e Registro da Cliente
  const handleBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");

    // Guard de validação pré-agendamento para restrição de datas da Black Friday
    const restriction = validateServiceDateRestriction(service, selectedDate, activeCampaign);
    if (!restriction.isAllowed && restriction.isRestrictedDate) {
      setAuthError(restriction.reason || "Agendamento bloqueado: esta data possui agenda exclusiva para procedimentos da Black Friday.");
      return;
    }

    if (!selectedSlot) {
      setAuthError("Por favor, selecione um horário disponível.");
      return;
    }

    let clientToUse: SalonClient | null = activeClient;

    setIsAuthenticating(true);

    try {
      if (!clientToUse) {
        if (!clientPhone.trim()) {
          setAuthError("Informe seu número de WhatsApp.");
          setIsAuthenticating(false);
          return;
        }

        if (!clientName.trim()) {
          setAuthError("Por favor, informe seu nome completo.");
          setIsAuthenticating(false);
          return;
        }

        // Criar ou localizar cliente de forma transparente
        const newClient: SalonClient = {
          id: `cli-${Date.now()}`,
          name: clientName.trim(),
          phone: clientPhone.trim(),
          password: clientPassword?.trim() || "123456",
          createdAt: new Date().toISOString(),
          lastVisitAt: `${selectedDate}T${selectedSlot.time}:00Z`,
          lastServiceTitle: service.title,
        };

        const savedClient = await registerOrUpdateClient(newClient);
        SalonStore.setActiveClient(savedClient);
        clientToUse = savedClient;
        setActiveClient(savedClient);
      }


      // Constrói o agendamento final vinculado à cliente
      const newAppointment: Appointment = {
        id: `apt-${Date.now()}`,
        orgId: service.orgId || "org-gleicy-ronha",
        professionalId: service.professionalId || "user-gleicy-ronha",
        professionalName: "Gleicy Ronha",
        serviceId: service.id,
        serviceTitle: service.title,
        clientName: clientToUse.name,
        clientPhone: clientToUse.phone,
        clientEmail: clientToUse.email,
        date: selectedDate,
        startTime: selectedSlot.time,
        endTime: selectedSlot.endTime,
        totalDurationMin: service.steps.reduce((sum, s) => sum + s.durationMin, 0),
        status: "pending_confirmation",
        price: service.promotionalPrice || service.price,
        paymentStatus: "pending",
        stepBlocks: selectedSlot.stepBlocks,
        procedures: service.procedures || [
          {
            title: service.title,
            durationMin: service.steps.reduce((sum, s) => sum + s.durationMin, 0),
            price: service.promotionalPrice || service.price,
            isIncluded: true,
          },
        ],
        notes: selectedSlot.isEncaixe
          ? `Agendamento via Encaixe Otimizado (${selectedSlot.encaixeDetails})`
          : "Agendamento direto pelo catálogo da cliente",
        createdAt: new Date().toISOString(),
      };

      // Atualiza dados da cliente com a nova visita
      await registerOrUpdateClient({
        ...clientToUse,
        lastVisitAt: `${selectedDate}T${selectedSlot.time}:00Z`,
        lastServiceTitle: service.title,
      });

      await Promise.resolve(onConfirmBooking(newAppointment));

      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 },
      });

      setIsSuccess(true);
    } catch (err: any) {
      console.error("Erro ao processar agendamento:", err);
      setAuthError(err.message || "Erro ao salvar agendamento. Tente novamente.");
    } finally {
      setIsAuthenticating(false);
    }
  };

  // Solicitação de Orçamento sem Bloquear Horário na Grade
  const handleRequestUncommittedQuote = async () => {
    setAuthError("");

    const targetDate = selectedDate || new Date().toISOString().split("T")[0];
    const restriction = validateServiceDateRestriction(service, targetDate, activeCampaign);
    if (!restriction.isAllowed && restriction.isRestrictedDate) {
      setAuthError(restriction.reason || "Orçamento bloqueado: esta data possui agenda exclusiva para procedimentos da Black Friday.");
      return;
    }

    let clientToUse: SalonClient | null = activeClient;
    setIsAuthenticating(true);

    try {
      if (!clientToUse) {
        if (!clientPhone.trim()) {
          setAuthError("Informe seu número de WhatsApp para receber o orçamento.");
          setIsAuthenticating(false);
          return;
        }

        if (!clientName.trim()) {
          setAuthError("Por favor, informe seu nome completo para o orçamento.");
          setIsAuthenticating(false);
          return;
        }

        const newClient: SalonClient = {
          id: `cli-${Date.now()}`,
          name: clientName.trim(),
          phone: clientPhone.trim(),
          password: clientPassword?.trim() || "123456",
          createdAt: new Date().toISOString(),
          lastVisitAt: `${selectedDate || new Date().toISOString().split("T")[0]}T09:00:00Z`,
          lastServiceTitle: service.title,
        };

        const savedClient = await registerOrUpdateClient(newClient);
        SalonStore.setActiveClient(savedClient);
        clientToUse = savedClient;
        setActiveClient(savedClient);
      }

      const finalDate = selectedDate || new Date().toISOString().split("T")[0];
      const finalTime = selectedSlot?.time || "09:00";
      const finalEndTime = selectedSlot?.endTime || "10:30";

      const newAppointment: Appointment = {
        id: `apt-${Date.now()}`,
        orgId: service.orgId || "org-gleicy-ronha",
        professionalId: service.professionalId || "user-gleicy-ronha",
        professionalName: "Gleicy Ronha",
        serviceId: service.id,
        serviceTitle: service.title,
        clientName: clientToUse.name,
        clientPhone: clientToUse.phone,
        clientEmail: clientToUse.email,
        date: finalDate,
        startTime: finalTime,
        endTime: finalEndTime,
        totalDurationMin: service.steps.reduce((sum, s) => sum + s.durationMin, 0),
        status: "uncommitted_quote",
        isUncommittedQuote: true,
        price: service.promotionalPrice || service.price,
        paymentStatus: "pending",
        stepBlocks: [],
        procedures: service.procedures || [
          {
            title: service.title,
            durationMin: service.steps.reduce((sum, s) => sum + s.durationMin, 0),
            price: service.promotionalPrice || service.price,
            isIncluded: true,
          },
        ],
        notes: "Orçamento sem compromisso (sem bloqueio de horário na grade)",
        createdAt: new Date().toISOString(),
      };

      if (isSupabaseConfigured) {
        const quoteRes = await fetch("/api/public/appointments", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(newAppointment),
        });
        const quoteJson = await quoteRes.json().catch(() => null);
        if (!quoteRes.ok || !quoteJson?.appointment) {
          throw new Error(quoteJson?.error || "Erro ao solicitar orçamento.");
        }
      } else {
        await SupabaseDataService.saveAppointment(newAppointment);
      }

      confetti({
        particleCount: 80,
        spread: 60,
        colors: ["#DBAE3B", "#C59B27", "#FAF7F2", "#8B6914"],
        origin: { y: 0.6 },
      });

      setIsQuoteSuccess(true);
    } catch (err: any) {
      console.error("Erro ao solicitar orçamento:", err);
      setAuthError(err.message || "Erro ao solicitar orçamento. Tente novamente.");
    } finally {
      setIsAuthenticating(false);
    }
  };

  // Submissão de Pré-Reserva para Datas Fora da Janela ou Sem Vagas
  const handleRequestPreReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");

    let clientToUse: SalonClient | null = activeClient;
    setIsSubmittingPreReservation(true);

    try {
      if (!clientToUse) {
        if (!clientPhone.trim()) {
          setAuthError("Informe seu número de WhatsApp para receber a confirmação.");
          setIsSubmittingPreReservation(false);
          return;
        }
        if (!clientName.trim()) {
          setAuthError("Por favor, informe seu nome completo.");
          setIsSubmittingPreReservation(false);
          return;
        }

        const tempClient: SalonClient = {
          id: `cli-${Date.now()}`,
          name: clientName.trim(),
          phone: clientPhone.trim(),
          password: clientPassword || "123",
          createdAt: new Date().toISOString(),
          lastServiceTitle: service.title,
        };
        const saved = await registerOrUpdateClient(tempClient);
        SalonStore.setActiveClient(saved);
        clientToUse = saved;
        setActiveClient(saved);
      }

      const preReservationPayload = {
        orgId: service.orgId || "org-gleicy-ronha",
        professionalId: service.professionalId || "user-gleicy-ronha",
        serviceId: service.id,
        serviceName: service.title,
        clientName: clientToUse?.name || clientName.trim(),
        clientPhone: clientToUse?.phone || clientPhone.trim(),
        clientEmail: clientToUse?.email,
        requestedDate: selectedDate,
        preferredPeriod: preReservationPeriod,
        reason: preReservationNotes.trim() || undefined,
        status: "pending" as const,
      };

      let created: PreReservation | null = null;
      if (isSupabaseConfigured) {
        const preRes = await fetch("/api/public/pre-reservations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(preReservationPayload),
        });
        const preJson = await preRes.json().catch(() => null);
        if (!preRes.ok || !preJson?.preReservation) {
          throw new Error(preJson?.error || "Não foi possível registrar a pré-reserva.");
        }
        created = preJson.preReservation;
      } else {
        created = await SupabaseDataService.createPreReservation(preReservationPayload);
      }
      if (created) {
        SalonStore.createPreReservation(created);
        setCreatedPreReservation(created);
        onRequestPreReservation?.(created);
      }

      confetti({
        particleCount: 90,
        spread: 65,
        colors: ["#DBAE3B", "#C59B27", "#FAF7F2", "#8B6914"],
        origin: { y: 0.6 },
      });

      setPreReservationSuccess(true);
    } catch (err: any) {
      console.error("Erro ao solicitar pré-reserva:", err);
      setAuthError(err.message || "Não foi possível registrar a pré-reserva. Tente novamente.");
    } finally {
      setIsSubmittingPreReservation(false);
    }
  };

  if (preReservationSuccess) {
    return (
      <div className="max-w-md mx-auto my-8 p-6 sm:p-8 bg-white rounded-3xl shadow-xl border border-[#C59B27]/40 text-center animate-fade-in">
        <div className="w-16 h-16 mx-auto rounded-full bg-gradient-to-br from-amber-100 to-amber-200 text-[#C59B27] flex items-center justify-center mb-4 border border-amber-300">
          <Sparkles className="w-8 h-8" />
        </div>
        <span className="text-[10px] font-extrabold uppercase tracking-widest text-[#AD841D]">
          Solicitação de Pré-Reserva Enviada
        </span>
        <h2 className="font-editorial text-2xl font-bold text-[#2D1914] mt-1 mb-2">
          Recebido com Sucesso, {activeClient?.name || clientName}!
        </h2>
        <p className="text-xs text-[#5E372C] leading-relaxed mb-6">
          Sua intenção de atendimento para <strong>{service.title}</strong> no dia <strong>{selectedDate}</strong> ({preReservationPeriod === 'qualquer' ? 'qualquer horário' : `período da ${preReservationPeriod}`}) foi encaminhada com prioridade para a Gleicy.
        </p>

        <div className="p-4 rounded-2xl bg-[#FAF7F2] border border-[#E7DCCE] text-left text-xs space-y-2 mb-6">
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Status:</span>
            <span className="font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full text-[10px]">
              Aguardando Avaliação da Agenda
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Data Solicitada:</span>
            <span className="font-bold text-[#2D1914]">{selectedDate}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">WhatsApp de Contato:</span>
            <span className="font-semibold text-[#2D1914]">{activeClient?.phone || clientPhone}</span>
          </div>
          {preReservationNotes && (
            <div className="pt-2 border-t border-[#E7DCCE]/60 text-[11px] text-stone-600">
              <span className="font-semibold text-stone-700 block">Sua Observação:</span>
              <span>&quot;{preReservationNotes}&quot;</span>
            </div>
          )}
        </div>

        <p className="text-[11px] text-stone-500 mb-6">
          Assim que a Gleicy avaliar a possibilidade de abertura ou encaixe, você receberá uma mensagem direta pelo WhatsApp!
        </p>

        <button
          onClick={onCancel}
          className="w-full py-3 px-6 rounded-xl text-white gold-gradient font-bold text-xs shadow-md hover:opacity-95 transition-all"
        >
          Voltar ao Catálogo
        </button>
      </div>
    );
  }

  if (isQuoteSuccess) {
    return (
      <div className="max-w-md mx-auto my-10 p-8 bg-white rounded-3xl shadow-xl border border-[#E7DCCE] text-center animate-fade-in">
        <div className="w-16 h-16 mx-auto rounded-full bg-gradient-to-br from-amber-100 to-amber-200 text-[#C59B27] flex items-center justify-center mb-4 border border-amber-300">
          <Sparkles className="w-8 h-8" />
        </div>
        <span className="text-xs font-semibold uppercase tracking-widest text-[#AD841D]">
          Orçamento sem Compromisso
        </span>
        <h2 className="font-editorial text-2xl font-bold text-[#2D1914] mt-1 mb-2">
          Orçamento Solicitado, {activeClient?.name || clientName}!
        </h2>
        <p className="text-xs text-[#5E372C] mb-6">
          Sua solicitação de orçamento para <strong>{service.title}</strong> foi registrada com sucesso.
          Nenhum horário foi bloqueado na agenda e você receberá o atendimento no seu WhatsApp.
        </p>

        <div className="p-4 rounded-2xl bg-[#FAF7F2] border border-[#E7DCCE] text-left text-xs space-y-2 mb-6">
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Status:</span>
            <span className="font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full text-[10px]">
              Orçamento sem Reserva de Horário
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Serviço:</span>
            <span className="font-bold text-[#2D1914]">{service.title}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">WhatsApp:</span>
            <span className="font-semibold text-[#2D1914]">{activeClient?.phone || clientPhone}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Valor Estimado:</span>
            <span className="font-bold text-[#C59B27]">
              {formatBRL(service.promotionalPrice || service.price)}
            </span>
          </div>
        </div>

        <button
          onClick={onCancel}
          className="w-full py-3 px-6 rounded-xl text-white gold-gradient font-bold text-xs shadow-md hover:opacity-95 transition-all"
        >
          Voltar ao Catálogo
        </button>
      </div>
    );
  }

  if (isSuccess) {
    return (
      <div className="max-w-md mx-auto my-10 p-8 bg-white rounded-3xl shadow-xl border border-[#E7DCCE] text-center animate-fade-in">
        <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mb-4">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <span className="text-xs font-semibold uppercase tracking-widest text-[#AD841D]">
          Agendamento Confirmado
        </span>
        <h2 className="font-editorial text-2xl font-bold text-[#2D1914] mt-1 mb-2">
          Te esperamos, {activeClient?.name || clientName}!
        </h2>
        <p className="text-xs text-[#5E372C] mb-6">
          Seu procedimento <strong>{service.title}</strong> foi confirmado com sucesso na agenda da Gleicy Ronha.
        </p>

        <div className="p-4 rounded-2xl bg-[#FAF7F2] border border-[#E7DCCE] text-left text-xs space-y-2 mb-6">
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Data & Horário:</span>
            <span className="font-bold text-[#2D1914]">
              {selectedDate} às {selectedSlot?.time} (até {selectedSlot?.endTime})
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Profissional:</span>
            <span className="font-semibold text-[#2D1914]">Gleicy Ronha</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Telefone / WhatsApp:</span>
            <span className="font-semibold text-[#2D1914]">{activeClient?.phone || clientPhone}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-stone-500">Valor Previsto:</span>
            <span className="font-bold text-[#C59B27]">
              {formatBRL(service.promotionalPrice || service.price)}
            </span>
          </div>
          {selectedSlot?.isEncaixe && (
            <div className="pt-2 border-t border-[#E7DCCE]/60 flex items-center gap-1.5 text-amber-800 text-[11px] font-medium">
              <Zap className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              <span>Agendado via Encaixe Inteligente em Janela de Pausa</span>
            </div>
          )}
        </div>

        <button
          onClick={onCancel}
          className="w-full py-3 px-6 rounded-xl text-white gold-gradient font-bold text-xs shadow-md hover:opacity-95 transition-all"
        >
          Voltar ao Catálogo
        </button>
      </div>
    );
  }

  return (
    <div className="w-full">
      <div className="bg-white rounded-2xl sm:rounded-3xl p-3.5 sm:p-8 border border-[#E7DCCE]">
        {/* Cabeçalho Limpo e Acolhedor do Procedimento */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[#E7DCCE]/60 pb-4 mb-5">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FAF7F2] border border-[#E7DCCE] text-[10px] font-bold text-[#AD841D] uppercase tracking-wider">
                <Sparkles className="w-3 h-3 text-[#C59B27]" />
                <span>Escolha sua Data &amp; Horário</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#FAF7F2] border border-[#E7DCCE] text-[11px] font-semibold text-[#5E372C]">
                <Clock className="w-3 h-3 text-[#C59B27]" />
                <span>
                  Duração estimada: ~{service.steps.reduce((acc, s) => acc + s.durationMin, 0)} min
                </span>
              </span>
            </div>
            <h2 className="font-editorial text-xl sm:text-2xl font-bold text-[#2D1914]">
              {service.title}
            </h2>
            {service.description && (
              <p className="text-xs text-[#5E372C] mt-1 max-w-lg line-clamp-2">
                {service.description}
              </p>
            )}

            {/* Breakdown de múltiplos procedimentos */}
            {service.procedures && service.procedures.length > 1 && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {service.procedures.map((p: AppointmentProcedureItem, idx: number) => (
                  <span
                    key={idx}
                    className="px-2.5 py-0.5 rounded-full bg-[#FAF7F2] border border-[#E7DCCE] text-[11px] font-semibold text-[#2D1914] flex items-center gap-1"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-[#C59B27]" />
                    {p.title}
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="flex sm:block items-baseline justify-between pt-2 sm:pt-0 border-t sm:border-t-0 border-[#E7DCCE]/50 sm:text-right shrink-0">
            <span className="text-[11px] text-stone-500 block">Investimento:</span>
            <div>
              <span className="font-editorial text-xl font-bold text-[#44271F]">
                {formatBRL(service.promotionalPrice || service.price)}
              </span>
              <span className="text-[10px] text-emerald-700 font-semibold block">
                5% OFF no PIX
              </span>
            </div>
          </div>
        </div>

        <form onSubmit={handleBooking} className="space-y-6">
          {/* Seletor de Dia Interativo (Próximos Dias em Pílulas + Input Calendário) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-[#2D1914] flex items-center gap-1.5">
                <CalendarDays className="w-4 h-4 text-[#C59B27]" />
                <span>Escolha o Dia do Atendimento:</span>
              </label>
              <div className="flex items-center gap-1 text-[11px] text-[#7B493B]">
                <Calendar className="w-3 h-3 text-[#AD841D]" />
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    setSelectedDate(e.target.value);
                    setSelectedSlot(null);
                  }}
                  className="bg-transparent border-b border-[#C59B27] font-semibold text-[#2D1914] text-xs outline-none cursor-pointer"
                />
              </div>
            </div>

            {/* Pílulas de Dias da Semana Próximos */}
            <div className="flex gap-1.5 sm:gap-2 overflow-x-auto pb-2 no-scrollbar sm:scrollbar-thin">
              {upcomingDays.map((day) => {
                const isSelected = selectedDate === day.dateStr;
                const statusInfo = dayAvailabilityMap[day.dateStr];
                const isOpen = statusInfo?.isOpen ?? false;
                const hasSlots = statusInfo?.hasSlots ?? false;
                const availableCount = statusInfo?.availableCount ?? 0;

                return (
                  <button
                    key={day.dateStr}
                    type="button"
                    onClick={() => {
                      setSelectedDate(day.dateStr);
                      setSelectedSlot(null);
                    }}
                    className={`shrink-0 px-3.5 py-2.5 rounded-2xl border text-center transition-all ${
                      isSelected
                        ? "bg-[#2D1914] text-white border-[#2D1914] shadow-md ring-2 ring-[#C59B27]/40"
                        : isOpen && hasSlots
                        ? "bg-[#FAF7F2] text-[#2D1914] border-[#C59B27]/40 hover:bg-[#F3ECE1] hover:border-[#AD841D]"
                        : isOpen && !hasSlots
                        ? "bg-rose-50/40 text-stone-700 border-rose-200 hover:bg-rose-50"
                        : "bg-stone-50 text-stone-500 border-stone-200 hover:bg-amber-50/50 hover:border-amber-300"
                    }`}
                  >
                    <span className="block text-[10px] uppercase font-bold tracking-wider opacity-80">
                      {day.isToday ? "Hoje" : day.isTomorrow ? "Amanhã" : day.weekDay}
                    </span>
                    <span className="block text-base font-extrabold leading-tight">
                      {day.dayNum}
                    </span>
                    <span className="block text-[9px] font-medium opacity-75">
                      {day.month}
                    </span>
                    <span
                      className={`inline-block text-[8px] font-bold mt-1 px-1.5 py-0.5 rounded-full ${
                        !isOpen
                          ? "text-amber-800 bg-amber-100/90 border border-amber-200/60"
                          : hasSlots
                          ? "text-emerald-800 bg-emerald-100 border border-emerald-200 font-bold"
                          : "text-rose-800 bg-rose-100 border border-rose-200 font-bold"
                      }`}
                    >
                      {!isOpen
                        ? "Agenda Fechada"
                        : hasSlots
                        ? `${availableCount} ${availableCount === 1 ? "Vaga" : "Vagas"}`
                        : "Esgotado"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Banner visual de restrição de agenda da Black Friday */}
          {dateRestriction.isRestrictedDate && (
            <div
              data-testid="slot-picker-restriction-banner"
              className={`p-4 rounded-2xl border shadow-sm flex items-start gap-3 transition-all ${
                !dateRestriction.isAllowed
                  ? "bg-amber-950/90 text-[#FCF5EB] border-[#C7A03A]"
                  : "bg-[#080F0E] text-[#FCF5EB] border-[#C7A03A]/60"
              }`}
            >
              {!dateRestriction.isAllowed ? (
                <AlertCircle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              ) : (
                <Sparkles className="w-5 h-5 text-[#C7A03A] shrink-0 mt-0.5" />
              )}
              <div className="text-xs space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-[#D9B85F] uppercase tracking-wide">
                    Agenda Especial Black Friday ({selectedDate})
                  </span>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                      !dateRestriction.isAllowed
                        ? "bg-rose-900/80 text-rose-200 border border-rose-700/60"
                        : "bg-[#1D3D3C] text-[#C7A03A] border border-[#C7A03A]/40"
                    }`}
                  >
                    {!dateRestriction.isAllowed ? "Procedimento Não Participante" : "Procedimento Participante"}
                  </span>
                </div>
                <p className="text-stone-300 leading-relaxed">
                  {!dateRestriction.isAllowed
                    ? (dateRestriction.reason || `A data de ${selectedDate} possui agenda exclusiva para procedimentos participantes da Black Friday. Selecione outra data no calendário para agendar "${service.title}".`)
                    : `Esta data é exclusiva para serviços da Black Friday. "${service.title}" é um procedimento participante com acesso liberado aos horários.`}
                </p>
              </div>
            </div>
          )}

          {/* Horários Disponíveis ou Card de Encaixe Especial */}
          {!isDayOpen ? (
            /* CARD DE SOLICITAÇÃO DE ENCAIXE ESPECIAL (DATA FECHADA) */
            <div className="p-5 sm:p-6 rounded-3xl bg-gradient-to-br from-[#FDF9F0] via-white to-[#FAF4E8] border border-[#C59B27]/40 shadow-sm space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#DBAE3B] to-[#C59B27] text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100/80 border border-amber-200 text-amber-900 text-[10px] font-extrabold uppercase tracking-wider mb-1">
                    <Calendar className="w-3 h-3 text-[#AD841D]" />
                    <span>Agenda Fechada para {selectedDate}</span>
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-[#2D1914]">
                    Deseja solicitar um Encaixe Especial para este dia?
                  </h3>
                  <p className="text-xs text-[#5E372C] mt-1 leading-relaxed">
                    A agenda oficial da Gleicy Ronha não possui horários regulares abertos para esta data (dia de folga ou janela ainda fechada).
                  </p>
                </div>
              </div>

              {/* Box explicativo: Como Funciona o Encaixe Especial */}
              <div className="p-3.5 sm:p-4 rounded-2xl bg-amber-50/70 border border-amber-200/80 text-xs text-[#44271F] space-y-1.5">
                <span className="font-bold text-[#AD841D] flex items-center gap-1.5 text-xs">
                  <Info className="w-3.5 h-3.5 text-[#C59B27]" />
                  Como funciona a solicitação de Encaixe Especial?
                </span>
                <ul className="text-[11px] text-stone-600 space-y-1 list-disc list-inside">
                  <li>Você escolhe o período de sua preferência (manhã, tarde ou qualquer horário).</li>
                  <li>Seu pedido entra com prioridade na fila de avaliação da Gleicy.</li>
                  <li>A Gleicy analisa a viabilidade técnica e entra em contato com você diretamente pelo WhatsApp para confirmar!</li>
                </ul>
              </div>

              {/* Período de Preferência */}
              <div>
                <label className="block text-xs font-bold text-[#2D1914] mb-2">
                  Qual período você prefere para o atendimento?
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-semibold">
                  {(
                    [
                      { id: "qualquer", label: "Qualquer Horário", icon: Sparkles },
                      { id: "manha", label: "Manhã (09h-12h)", icon: Sun },
                      { id: "tarde", label: "Tarde (13h-18h)", icon: Moon },
                      { id: "noite", label: "Final do Dia", icon: Star },
                    ] as const
                  ).map((p) => {
                    const isSelected = preReservationPeriod === p.id;
                    const IconComp = p.icon;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setPreReservationPeriod(p.id)}
                        className={`p-2.5 rounded-xl border text-center transition-all flex items-center justify-center gap-1.5 ${
                          isSelected
                            ? "bg-[#2D1914] text-white border-[#2D1914] shadow-xs"
                            : "bg-white text-stone-700 border-[#E7DCCE] hover:bg-[#FAF7F2]"
                        }`}
                      >
                        <IconComp className={`w-3.5 h-3.5 ${isSelected ? "text-amber-400" : "text-[#C59B27]"}`} />
                        <span>{p.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Observação / Motivo */}
              <div>
                <label className="block text-xs font-semibold text-[#2D1914] mb-1">
                  Motivo ou Horário Específico (Opcional):
                </label>
                <input
                  type="text"
                  value={preReservationNotes}
                  onChange={(e) => setPreReservationNotes(e.target.value)}
                  placeholder="Ex: Tenho um casamento às 17h / Preciso antes das 14h"
                  className="w-full p-2.5 rounded-xl border border-[#E7DCCE] bg-white text-xs text-[#2D1914] outline-none focus:border-[#C59B27]"
                />
              </div>

              {/* Identificação caso a cliente não esteja logada */}
              {!activeClient && (
                <div className="pt-3 border-t border-[#E7DCCE]/60 grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#2D1914] mb-1">
                      Seu Nome Completo *
                    </label>
                    <input
                      type="text"
                      required
                      value={clientName}
                      onChange={(e) => setClientName(e.target.value)}
                      placeholder="Ex: Isa Franca"
                      className="w-full p-2.5 rounded-xl border border-[#E7DCCE] bg-white text-xs text-[#2D1914] outline-none focus:border-[#C59B27]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#2D1914] mb-1">
                      WhatsApp com DDD (para contato da Gleicy) *
                    </label>
                    <input
                      type="tel"
                      required
                      value={clientPhone}
                      onChange={(e) => setClientPhone(e.target.value)}
                      placeholder="Ex: (11) 98765-4321"
                      className="w-full p-2.5 rounded-xl border border-[#E7DCCE] bg-white text-xs text-[#2D1914] outline-none focus:border-[#C59B27]"
                    />
                  </div>
                </div>
              )}

              {authError && (
                <div className="p-2.5 rounded-xl bg-red-50 text-red-700 text-xs flex items-center gap-1.5 border border-red-200">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{authError}</span>
                </div>
              )}

              {/* Botão de Envio do Encaixe Especial */}
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-4 py-2.5 text-xs font-semibold text-[#5E372C] hover:bg-[#F3ECE1] rounded-xl transition-colors"
                >
                  Cancelar
                </button>

                <button
                  type="button"
                  onClick={handleRequestPreReservation}
                  disabled={isSubmittingPreReservation}
                  className="px-6 py-2.5 rounded-xl text-xs font-bold text-white gold-gradient shadow-md hover:opacity-95 flex items-center space-x-2 transition-all disabled:opacity-50"
                >
                  {isSubmittingPreReservation ? (
                    <span>Enviando solicitação...</span>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      <span>Enviar Solicitação de Encaixe Especial</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            /* SELETOR LIMPO DE HORÁRIOS DISPONÍVEIS */
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                <div>
                  <label className="text-xs font-bold text-[#2D1914] flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-[#C59B27]" />
                    <span>Horários Disponíveis ({availableSlotsCount}):</span>
                  </label>
                </div>

                {/* Filtros por Período: Todos | Manhã | Tarde */}
                {availableSlotsCount > 0 && (
                  <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 bg-[#FAF7F2] p-1 rounded-xl border border-[#E7DCCE] text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSlotFilter("all")}
                      className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-all ${
                        slotFilter === "all"
                          ? "bg-white text-[#2D1914] shadow-2xs font-bold"
                          : "text-stone-600 hover:text-stone-900 font-medium"
                      }`}
                    >
                      Todos ({availableSlotsCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setSlotFilter("manha")}
                      className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-all flex items-center justify-center gap-1 ${
                        slotFilter === "manha"
                          ? "bg-white text-[#2D1914] shadow-2xs font-bold"
                          : "text-stone-600 hover:text-stone-900 font-medium"
                      }`}
                    >
                      <Sun className="w-3 h-3 text-amber-500" />
                      <span>Manhã</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSlotFilter("tarde")}
                      className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-all flex items-center justify-center gap-1 ${
                        slotFilter === "tarde"
                          ? "bg-white text-[#2D1914] shadow-2xs font-bold"
                          : "text-stone-600 hover:text-stone-900 font-medium"
                      }`}
                    >
                      <Moon className="w-3 h-3 text-indigo-500" />
                      <span>Tarde</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Grade Apenas de Horários Livres */}
              {availableSlotsCount > 0 && filteredSlots.length === 0 ? (
                <div className="p-4 rounded-2xl bg-[#FAF7F2] border border-[#E7DCCE] text-center text-xs text-stone-600">
                  Nenhum horário disponível neste período. Toque em <strong>Todos</strong> para ver os demais horários do dia.
                </div>
              ) : (
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 sm:gap-2.5 max-h-64 overflow-y-auto p-0.5 scrollbar-thin">
                  {filteredSlots.map((slot, idx) => {
                    const isSelected = selectedSlot?.time === slot.time;

                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() =>
                          setSelectedSlot({
                            time: slot.time,
                            endTime: slot.endTime,
                            isEncaixe: slot.isEncaixe,
                            encaixeWithAppointmentId: slot.encaixeWithAppointmentId,
                            encaixeDetails: slot.encaixeDetails,
                            stepBlocks: slot.stepBlocks!,
                          })
                        }
                        className={`py-3 px-2 rounded-2xl text-xs border text-center transition-all flex flex-col items-center justify-center active:scale-95 ${
                          isSelected
                            ? "border-[#C7A03A] bg-[#1D3D3C] text-white ring-2 ring-[#C7A03A]/40 shadow-sm"
                            : "border-[#E7DCCE] bg-white text-[#2D1914] hover:border-[#C59B27] hover:bg-[#FAF7F2]"
                        }`}
                      >
                        <span className="font-extrabold text-sm sm:text-base">
                          {slot.time}
                        </span>
                        <span
                          className={`text-[10px] mt-0.5 ${
                            isSelected ? "text-[#D9B85F]" : "text-stone-500"
                          }`}
                        >
                          até {slot.endTime}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Se o dia estiver aberto mas com 0 vagas livres */}
              {availableSlotsCount === 0 && (
                <div className="mt-3 p-4 rounded-2xl bg-amber-50/80 border border-amber-200 text-center space-y-2 animate-fade-in">
                  <div className="flex items-center justify-center gap-1.5 text-amber-900 font-bold text-xs">
                    <AlertCircle className="w-4 h-4 text-amber-600" />
                    <span>Todos os horários deste dia já foram preenchidos</span>
                  </div>
                  <p className="text-[11px] text-[#5E372C] max-w-md mx-auto leading-relaxed">
                    Deseja entrar na lista de espera para esta data? Se surgir uma vaga, a Gleicy avisa você pelo WhatsApp!
                  </p>
                  <button
                    type="button"
                    onClick={handleRequestPreReservation}
                    disabled={isSubmittingPreReservation}
                    className="px-5 py-2.5 rounded-xl text-xs font-bold text-white gold-gradient shadow-xs hover:opacity-95 transition-all inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Entrar na Lista de Espera</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Resumo Enxuto do Horário Selecionado (sem jargões internos) */}
          {selectedSlot && (
            <div className="px-4 py-3 rounded-2xl bg-emerald-50/80 border border-emerald-200 flex items-center justify-between gap-2 text-xs">
              <span className="font-bold text-emerald-950 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  Horário escolhido: {selectedSlot.time} (término previsto às {selectedSlot.endTime})
                </span>
              </span>
              <span className="text-[11px] font-semibold text-emerald-800 shrink-0">
                {selectedDate.split("-").reverse().join("/")}
              </span>
            </div>
          )}

          {/* Identificação Rápida da Cliente (apenas quando há slots abertos) */}
          {isDayOpen && availableSlots.length > 0 && (
            <>
              <div className="border-t border-[#E7DCCE] pt-5 space-y-3.5">
                <div>
                  <span className="text-[10px] font-extrabold uppercase tracking-widest text-[#AD841D] block">
                    Passo Final
                  </span>
                  <h3 className="text-sm font-bold text-[#2D1914]">
                    {activeClient ? "Confirmar com sua Conta" : "Seus Dados para Confirmação"}
                  </h3>
                </div>

                {authError && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span>{authError}</span>
                  </div>
                )}

                {/* Caso já esteja logada */}
                {activeClient ? (
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-sm">
                        {activeClient.name.charAt(0)}
                      </div>
                      <div>
                        <span className="text-xs font-bold text-emerald-950 block">
                          Conectada como {activeClient.name}
                        </span>
                        <span className="text-[11px] text-emerald-800">
                          WhatsApp: {activeClient.phone}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleSwitchAccount}
                      className="text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline px-2 py-1"
                    >
                      Trocar Conta
                    </button>
                  </div>
                ) : (
                  /* Formulário Rápido sem Fricção */
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-xs font-semibold text-[#1D3D3C] mb-1">
                        Seu Nome Completo *
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-stone-400 absolute left-3.5 top-3" />
                        <input
                          type="text"
                          required
                          value={clientName}
                          onChange={(e) => setClientName(e.target.value)}
                          placeholder="Ex: Beatriz Lima"
                          className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-[#D8D0BD] text-xs focus:border-[#C7A03A] outline-none bg-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[#1D3D3C] mb-1">
                        WhatsApp com DDD *
                      </label>
                      <div className="relative">
                        <Phone className="w-4 h-4 text-stone-400 absolute left-3.5 top-3" />
                        <input
                          type="tel"
                          required
                          value={clientPhone}
                          onChange={(e) => setClientPhone(e.target.value)}
                          placeholder="Ex: (11) 99597-5725"
                          className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-[#D8D0BD] text-xs focus:border-[#C7A03A] outline-none bg-white"
                        />
                      </div>
                      <span className="text-[10px] text-stone-500 mt-0.5 block">
                        Receba a confirmação e lembretes diretamente no seu WhatsApp.
                      </span>
                    </div>
                  </div>

                )}
              </div>

              {/* Barra Fixa Inferior no Mobile + Ações Finais */}
              <div className="sticky bottom-0 z-20 -mx-3.5 sm:mx-0 px-3.5 sm:px-0 py-3 sm:pt-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-0 bg-white/95 backdrop-blur-md border-t border-[#E7DCCE]/80 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
                <button
                  type="button"
                  onClick={onCancel}
                  className="px-4 py-2 text-xs font-semibold text-[#5E372C] hover:bg-[#F3ECE1] rounded-xl transition-colors order-3 sm:order-1 text-center"
                >
                  Cancelar
                </button>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 order-1 sm:order-2">
                  <button
                    type="button"
                    onClick={handleRequestUncommittedQuote}
                    disabled={isAuthenticating}
                    className="px-4 py-2.5 rounded-xl text-xs font-semibold text-[#5E372C] bg-[#FAF7F2] border border-[#E7DCCE] hover:bg-[#F3ECE1] transition-all flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#C59B27]" />
                    <span>Apenas Solicitar Orçamento</span>
                  </button>

                  <button
                    type="submit"
                    disabled={!selectedSlot || isAuthenticating}
                    className="px-7 py-3 rounded-xl text-xs font-bold text-[#1D3D3C] gold-gradient shadow-md hover:opacity-95 flex items-center justify-center space-x-2 transition-all disabled:opacity-50 active:scale-95"
                  >
                    {isAuthenticating ? (
                      <span>Processando...</span>
                    ) : (
                      <>
                        <span>
                          {selectedSlot
                            ? `Confirmar às ${selectedSlot.time}`
                            : "Escolha um horário acima"}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
