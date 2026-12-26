"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/supabase/authContext";
import { SupabaseDataService } from "@/lib/supabase/api";
import { supabase, isSupabaseConfigured } from "@/lib/supabase/client";
import { subscribeToSync } from "@/lib/sync/syncBus";

import { Sidebar, AdminTab } from "@/components/layout/Sidebar";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { DayOperationView } from "@/components/admin/DayOperationView";
import { CalendarMasterView } from "@/components/admin/CalendarMasterView";
import { TriageReviewQueue } from "@/components/admin/TriageReviewQueue";
import { ProposalsManagerView } from "@/components/admin/ProposalsManagerView";
import { ServiceManager } from "@/components/admin/ServiceManager";
import { TriageFormsManagerView } from "@/components/admin/TriageFormsManagerView";
import { FinancialOverview } from "@/components/admin/FinancialOverview";
import { ClientsManagerView } from "@/components/admin/ClientsManagerView";
import { NewAppointmentModal } from "@/components/admin/NewAppointmentModal";
import { FloatingPill } from "@/components/admin/FloatingPill";
import { AvailabilityManagerView } from "@/components/admin/AvailabilityManagerView";
import { PreReservationQueue } from "@/components/admin/PreReservationQueue";
import { ProposalBuilderModal } from "@/components/proposal/ProposalBuilderModal";
import { SalonSettingsView } from "@/components/admin/SalonSettingsView";
import { BlackFridayManager } from "@/components/admin/BlackFridayManager";
import { LuxuryProposalPDF } from "@/components/proposal/LuxuryProposalPDF";
import { useKeyboardShortcuts } from "@/lib/useKeyboardShortcuts";
import { InteractiveTutorialTour } from "@/components/tutorial/InteractiveTutorialTour";
import { TutorialHelpModal } from "@/components/tutorial/TutorialHelpModal";
import { TUTORIAL_STEPS, UPDATE_TUTORIAL_STEPS } from "@/components/tutorial/tutorialSteps";
import { UpdateReleaseTutorialModal } from "@/components/tutorial/UpdateReleaseTutorialModal";
import { CardSkeleton } from "@/components/common/SkeletonLoader";

import { ServiceItem } from "@/types/service";
import { TriageForm, TriageSubmission } from "@/types/triage";
import { LuxuryProposal, ProposalTemplate } from "@/types/proposal";
import { Appointment } from "@/types/appointment";
import { SalonClient } from "@/types/client";
import { PreReservation, AvailableDay } from "@/types/availability";
import { SalonOrganization, UserProfile, DashboardMode } from "@/types/salon";
import {
  Sparkles,
  ArrowLeft,
  LogOut,
  Building2,
  CheckCircle2,
  Shield,
  Eye,
  RefreshCw,
  Edit3,
  ExternalLink,
  X,
  GraduationCap,
  MessageCircle,
  Trash2,
  Plus,
  CalendarCheck,
  Bell,
} from "lucide-react";
import { formatBRL, generateWhatsAppLink } from "@/lib/utils";
import { getPendingUntriagedBadgeCount } from "@/lib/appointments/badges";
import {
  DEFAULT_CONFIRMATION_MESSAGE,
  interpolateMessageTokens,
} from "@/lib/whatsapp/confirmation";
import Link from "next/link";

export default function DashboardPage() {
  const router = useRouter();
  const { user, profile, role, session, loading: authLoading, signOut } = useAuth();

  // Estados principais da aplicação
  const [adminTab, setAdminTab] = useState<AdminTab>("operacao");
  const [dashboardMode, setDashboardMode] = useState<DashboardMode>("intermediary");

  // Dados sincronizados (Supabase / localStore)
  const [organization, setOrganization] = useState<SalonOrganization | null>(null);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [triageForms, setTriageForms] = useState<TriageForm[]>([]);
  const [triageSubmissions, setTriageSubmissions] = useState<TriageSubmission[]>([]);
  const [proposals, setProposals] = useState<LuxuryProposal[]>([]);
  const [proposalTemplates, setProposalTemplates] = useState<ProposalTemplate[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [clients, setClients] = useState<SalonClient[]>([]);
  const [preReservations, setPreReservations] = useState<PreReservation[]>([]);
  const [availableDays, setAvailableDays] = useState<AvailableDay[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(true);

  // Modais e visualizadores
  const [selectedDate, setSelectedDate] = useState("");

  useEffect(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    setSelectedDate(`${y}-${m}-${d}`);
  }, []);
  const [isNewAppointmentModalOpen, setIsNewAppointmentModalOpen] = useState(false);
  const [appointmentToEdit, setAppointmentToEdit] = useState<Appointment | null>(null);
  const [newAppointmentPrefill, setNewAppointmentPrefill] = useState<{
    date?: string;
    time?: string;
    clientName?: string;
    clientPhone?: string;
    serviceId?: string;
    preReservationId?: string;
  }>({});
  const [activeSubmissionForProposal, setActiveSubmissionForProposal] = useState<TriageSubmission | null>(null);
  const [activePreReservationForProposal, setActivePreReservationForProposal] = useState<PreReservation | null>(null);
  const [editingProposal, setEditingProposal] = useState<LuxuryProposal | null>(null);
  const [isCreatingManualProposal, setIsCreatingManualProposal] = useState<boolean>(false);
  const [viewingProposalModal, setViewingProposalModal] = useState<LuxuryProposal | null>(null);
  const [proposalSendNotice, setProposalSendNotice] = useState<{
    status: "sending" | "sent" | "fallback";
    clientName: string;
  } | null>(null);

  // Estados de Sincronização do WhatsApp no Dashboard
  const [waState, setWaState] = useState<"open" | "connecting" | "close" | "loading">("loading");
  const [showDashboardDisconnectModal, setShowDashboardDisconnectModal] = useState(false);
  const [isRemovingWhatsAppSync, setIsRemovingWhatsAppSync] = useState(false);
  const [settingsInitialSubTab, setSettingsInitialSubTab] = useState<"contato" | "meta" | "mensagens" | "senha" | "perfil">("contato");
  const [availabilitySubTab, setAvailabilitySubTab] = useState<"disponibilidade" | "pre-reservas">("disponibilidade");

  const getAuthHeaders = (includeJson = false): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (includeJson) headers["Content-Type"] = "application/json";
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
    return headers;
  };

  const checkDashboardWhatsApp = async () => {
    try {
      const res = await fetch("/api/whatsapp/status", { headers: getAuthHeaders() });
      const data = await res.json();
      setWaState(data.state || "close");
    } catch {
      setWaState("close");
    }
  };

  const handleRemoveWhatsAppSyncFromDashboard = async () => {
    setIsRemovingWhatsAppSync(true);
    try {
      const res = await fetch("/api/whatsapp/disconnect", {
        method: "POST",
        headers: getAuthHeaders(),
      });
      const data = await res.json();
      if (data.success) {
        setWaState("close");
        setShowDashboardDisconnectModal(false);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsRemovingWhatsAppSync(false);
    }
  };

  useEffect(() => {
    if (authLoading) return;
    checkDashboardWhatsApp();
    const interval = setInterval(checkDashboardWhatsApp, 8000);
    return () => clearInterval(interval);
  }, [authLoading, session?.access_token]);

  // Estados do Algoritmo de Ensino (Tutorial Interativo, Novidades da Atualização & Central)
  const [isTutorialTourOpen, setIsTutorialTourOpen] = useState(false);
  const [tutorialStepIndex, setTutorialStepIndex] = useState(0);
  const [isTutorialHelpModalOpen, setIsTutorialHelpModalOpen] = useState(false);
  const [isUpdateTutorialOpen, setIsUpdateTutorialOpen] = useState(false);
  const [isUpdateTourActive, setIsUpdateTourActive] = useState(false);

  // Disparo automático do Tutorial de Novidades no próximo acesso pós-atualização
  useEffect(() => {
    if (typeof window === "undefined" || authLoading) return;
    const hasSeenUpdate = localStorage.getItem("glaicy_update_tutorial_v2_seen");
    if (!hasSeenUpdate) {
      const timer = setTimeout(() => {
        setIsUpdateTutorialOpen(true);
      }, 900);
      return () => clearTimeout(timer);
    }
  }, [authLoading]);

  // Disparo automático do Tutorial inicial caso seja primeiro acesso absoluto
  useEffect(() => {
    if (typeof window === "undefined" || authLoading) return;
    const hasSeenTutorial = localStorage.getItem("glaicy_tutorial_dashboard_seen");
    const hasSeenUpdate = localStorage.getItem("glaicy_update_tutorial_v2_seen");
    if (!hasSeenTutorial && hasSeenUpdate) {
      const timer = setTimeout(() => {
        setIsTutorialTourOpen(true);
        setTutorialStepIndex(0);
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [authLoading]);

  const handleCloseUpdateTutorial = () => {
    setIsUpdateTutorialOpen(false);
    if (typeof window !== "undefined") {
      localStorage.setItem("glaicy_update_tutorial_v2_seen", "true");
    }
  };

  const handleStartUpdateTour = () => {
    setIsUpdateTutorialOpen(false);
    setIsUpdateTourActive(true);
    setTutorialStepIndex(0);
    setIsTutorialTourOpen(true);
  };

  const handleCompleteTutorialTour = () => {
    setIsTutorialTourOpen(false);
    if (typeof window !== "undefined") {
      if (isUpdateTourActive) {
        localStorage.setItem("glaicy_update_tutorial_v2_seen", "true");
        setIsUpdateTourActive(false);
      } else {
        localStorage.setItem("glaicy_tutorial_dashboard_seen", "true");
      }
    }
  };

  const handleSkipTutorialTour = () => {
    setIsTutorialTourOpen(false);
    if (typeof window !== "undefined") {
      if (isUpdateTourActive) {
        localStorage.setItem("glaicy_update_tutorial_v2_seen", "true");
        setIsUpdateTourActive(false);
      } else {
        localStorage.setItem("glaicy_tutorial_dashboard_seen", "true");
      }
    }
  };

  const handleStartTourFromBeginning = () => {
    setIsUpdateTourActive(false);
    setTutorialStepIndex(0);
    setIsTutorialTourOpen(true);
  };

  // Atalhos de teclado globais do Dashboard
  useKeyboardShortcuts({
    onNewAppointment: () => {
      setNewAppointmentPrefill({});
      setIsNewAppointmentModalOpen(true);
    },
    onGoToToday: () => {
      const now = new Date();
      const y = now.getFullYear();
      const m = String(now.getMonth() + 1).padStart(2, "0");
      const d = String(now.getDate()).padStart(2, "0");
      setSelectedDate(`${y}-${m}-${d}`);
    },
    onPrevDay: () => {
      setSelectedDate((prev) => {
        const d = new Date(prev + "T00:00:00");
        d.setDate(d.getDate() - 1);
        return d.toISOString().split("T")[0];
      });
    },
    onNextDay: () => {
      setSelectedDate((prev) => {
        const d = new Date(prev + "T00:00:00");
        d.setDate(d.getDate() + 1);
        return d.toISOString().split("T")[0];
      });
    },
  });

  // Verificação estrita de autenticação e autorização
  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.replace("/login");
      } else if (role === "client") {
        router.replace("/");
      }
    }
  }, [user, role, authLoading, router]);

  // Carregamento de dados assíncronos do Supabase
  const refreshAll = async () => {
    setIsLoadingData(true);
    try {
      const [org, profs, srvs, forms, subs, props, tpls, apts, preRes, avDays] = await Promise.all([
        SupabaseDataService.getOrganization(),
        SupabaseDataService.getProfiles(),
        SupabaseDataService.getServices(),
        SupabaseDataService.getTriageForms(),
        SupabaseDataService.getTriageSubmissions(),
        SupabaseDataService.getProposals(),
        SupabaseDataService.getProposalTemplates(),
        SupabaseDataService.getAppointments(),
        SupabaseDataService.getPreReservations("11111111-1111-4111-8111-111111111111"),
        SupabaseDataService.getAvailableDays("58f26242-1e53-432e-b924-dea25ee2068a"),
      ]);

      const clis = await SupabaseDataService.getClients(apts, subs, preRes || []);

      setOrganization(org);
      setProfiles(profs);
      setServices(srvs);
      setTriageForms(forms);
      setTriageSubmissions(subs);
      setProposals(props);
      setProposalTemplates(tpls);
      setAppointments(apts);
      setClients(clis);
      setPreReservations(preRes || []);
      setAvailableDays(avDays || []);

      if (profile?.dashboardMode) {
        setDashboardMode(profile.dashboardMode);
      }
    } catch (err) {
      console.error("Erro ao carregar dados do Supabase", err);
    } finally {
      setIsLoadingData(false);
    }
  };

  // Só carrega os dados após confirmar que o usuário está autenticado e autorizado
  useEffect(() => {
    if (!authLoading && user && role && role !== "client") {
      refreshAll();
    }
  }, [authLoading, user, role]);

  // Barramento Instantâneo Local / Cross-Tab (0ms de latência entre abas)
  useEffect(() => {
    if (authLoading || !user || role === "client") return;
    const unsubscribe = subscribeToSync((payload) => {
      console.log("Realtime syncBus signal received:", payload);
      refreshAll();
    });
    return unsubscribe;
  }, [authLoading, user, role]);

  // Polling de segurança inteligente (5 min) e re-sincronização imediata ao focar na janela/aba
  useEffect(() => {
    if (authLoading || !user || role === "client") return;

    const handleFocus = () => {
      refreshAll();
    };
    window.addEventListener("focus", handleFocus);

    // Polling a cada 5 minutos e SOMENTE se a aba estiver visível (evita consumo desnecessário de egress quando a aba está em segundo plano)
    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        refreshAll();
      }
    }, 5 * 60 * 1000);

    return () => {
      window.removeEventListener("focus", handleFocus);
      clearInterval(intervalId);
    };
  }, [authLoading, user, role]);

  // Assinatura em Tempo Real (Supabase Realtime) para Triagens, Agendamentos, Propostas e Pré-Reservas
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || authLoading || !user || role === "client") return;

    const channel = supabase
      .channel("dashboard-realtime-sync")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "triage_submissions" },
        async () => {
          try {
            const [subs, preRes, clis] = await Promise.all([
              SupabaseDataService.getTriageSubmissions(),
              SupabaseDataService.getPreReservations("11111111-1111-4111-8111-111111111111"),
              SupabaseDataService.getClients(),
            ]);
            setTriageSubmissions(subs);
            setPreReservations(preRes || []);
            setClients(clis);
          } catch (e) {
            console.error("Erro ao atualizar triagens em realtime:", e);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "pre_reservations" },
        async () => {
          try {
            const [preRes, clis] = await Promise.all([
              SupabaseDataService.getPreReservations(
                "11111111-1111-4111-8111-111111111111"
              ),
              SupabaseDataService.getClients(),
            ]);
            setPreReservations(preRes || []);
            setClients(clis);
          } catch (e) {
            console.error("Erro ao atualizar pré-reservas em realtime:", e);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "proposals" },
        async () => {
          try {
            await refreshAll();
          } catch (e) {
            console.error("Erro ao atualizar propostas em realtime:", e);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointments" },
        async () => {
          try {
            await refreshAll();
          } catch (e) {
            console.error("Erro ao atualizar agendamentos em realtime:", e);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "salon_clients" },
        async () => {
          try {
            const clis = await SupabaseDataService.getClients();
            setClients(clis);
          } catch (e) {
            console.error("Erro ao atualizar clientes em realtime:", e);
          }
        }
      )
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") {
          console.log("✓ Canal Realtime do Dashboard conectado com sucesso!");
        }
      });

    return () => {
      if (supabase) {
        supabase.removeChannel(channel);
      }
    };
  }, [authLoading, user, role]);

  // Salvar agendamento (criação ou edição)
  const handleSaveNewAppointment = async (newApt: Appointment) => {
    const saved = await SupabaseDataService.saveAppointment(newApt);
    if (newAppointmentPrefill.preReservationId) {
      await SupabaseDataService.updatePreReservationStatus(
        newAppointmentPrefill.preReservationId,
        "converted",
        undefined,
        saved.id
      );
    }
    await refreshAll();
    setIsNewAppointmentModalOpen(false);
    setAppointmentToEdit(null);
    setNewAppointmentPrefill({});
  };

  // Abrir modal para editar agendamento existente (R3.1)
  const handleEditAppointment = (apt: Appointment) => {
    setAppointmentToEdit(apt);
    setNewAppointmentPrefill({});
    setIsNewAppointmentModalOpen(true);
  };

  // Confirmar agendamento e abrir WhatsApp com mensagem padrão (R4.2)
  const handleConfirmAppointment = async (apt: Appointment) => {
    const confirmedApt: Appointment = {
      ...apt,
      status: "confirmed",
    };
    await SupabaseDataService.saveAppointment(confirmedApt);
    await refreshAll();

    const template = organization?.settings?.defaultConfirmationMessage || DEFAULT_CONFIRMATION_MESSAGE;
    if (apt.clientPhone) {
      let sentViaApi = false;
      try {
        const res = await fetch("/api/whatsapp/send-confirmation", {
          method: "POST",
          headers: getAuthHeaders(true),
          body: JSON.stringify({ appointmentId: confirmedApt.id, appointment: confirmedApt, template }),
        });
        const data = await res.json().catch(() => ({}));
        sentViaApi = Boolean(res.ok && data?.success);
      } catch {
        sentViaApi = false;
      }

      if (!sentViaApi && typeof window !== "undefined") {
        const msg = interpolateMessageTokens(template, {
          cliente: apt.clientName,
          servico: apt.serviceTitle,
          data: apt.date,
          horario: apt.startTime,
          valor: formatBRL(apt.price),
        });
        const waLink = generateWhatsAppLink(apt.clientPhone, msg);
        window.open(waLink, "_blank", "noopener,noreferrer");
      }
    }
  };

  // Aprovação Direta de Triagem sem Proposta Comercial (R10.1)
  const handleDirectApproveTriage = async (
    submission: TriageSubmission,
    date: string,
    time: string,
    price: number,
    openWhatsApp: boolean
  ) => {
    const srv = services.find((s) => s.id === submission.serviceId) || services[0];
    const totalDuration = srv?.steps ? srv.steps.reduce((sum, s) => sum + s.durationMin, 0) : 60;
    const [h, m] = (time || "09:00").split(":").map(Number);
    const startMinutes = (isNaN(h) ? 9 : h) * 60 + (isNaN(m) ? 0 : m);
    const endMinutes = startMinutes + totalDuration;
    const endTimeStr = `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`;

    let cursor = startMinutes;
    const blocks = (srv?.steps || []).map((st) => {
      const stepStart = cursor;
      const stepEnd = cursor + st.durationMin;
      cursor = stepEnd;
      return {
        id: `blk-${Date.now()}-${st.id}`,
        stepId: st.id,
        stepTitle: st.title,
        type: st.type,
        startTime: `${String(Math.floor(stepStart / 60)).padStart(2, "0")}:${String(stepStart % 60).padStart(2, "0")}`,
        endTime: `${String(Math.floor(stepEnd / 60)).padStart(2, "0")}:${String(stepEnd % 60).padStart(2, "0")}`,
        durationMin: st.durationMin,
        maxPauseDurationMin: st.maxPauseDurationMin,
        isParallelSlotAllowed: st.type === "pause",
      };
    });

    const existingApt = appointments.find((a) => a.triageSubmissionId === submission.id);
    const aptToSave: Appointment = existingApt
      ? {
          ...existingApt,
          date,
          startTime: time,
          endTime: endTimeStr,
          status: "confirmed",
          price: price || existingApt.price,
          totalDurationMin: totalDuration,
          stepBlocks: blocks.length > 0 ? blocks : existingApt.stepBlocks,
        }
      : {
          id: `apt-${Date.now()}`,
          orgId: submission.orgId || organization?.id || "11111111-1111-4111-8111-111111111111",
          professionalId: srv?.professionalId || profile?.id || "58f26242-1e53-432e-b924-dea25ee2068a",
          professionalName: profile?.name || "Gleicy Ronha",
          serviceId: srv?.id || submission.serviceId,
          serviceTitle: srv?.title || submission.serviceTitle,
          clientName: submission.clientName,
          clientPhone: submission.clientPhone,
          clientEmail: submission.clientEmail,
          date,
          startTime: time,
          endTime: endTimeStr,
          totalDurationMin: totalDuration,
          status: "confirmed",
          price: price || srv?.promotionalPrice || srv?.price || 150,
          paymentStatus: "pending",
          stepBlocks: blocks,
          triageSubmissionId: submission.id,
          notes: "Triagem aprovada diretamente sem proposta comercial.",
          createdAt: new Date().toISOString(),
        };

    await SupabaseDataService.saveAppointment(aptToSave);
    await SupabaseDataService.approveTriageDirectly(submission.id);

    if (submission.preReservationId) {
      await SupabaseDataService.updatePreReservationStatus(
        submission.preReservationId,
        "converted",
        undefined,
        aptToSave.id
      );
    }

    await refreshAll();

    if (openWhatsApp && submission.clientPhone) {
      const template = organization?.settings?.defaultConfirmationMessage || DEFAULT_CONFIRMATION_MESSAGE;
      let sentViaApi = false;
      try {
        const res = await fetch("/api/whatsapp/send-confirmation", {
          method: "POST",
          headers: getAuthHeaders(true),
          body: JSON.stringify({ appointmentId: aptToSave.id, appointment: aptToSave, template }),
        });
        const data = await res.json().catch(() => ({}));
        sentViaApi = Boolean(res.ok && data?.success);
      } catch {
        sentViaApi = false;
      }

      if (!sentViaApi && typeof window !== "undefined") {
        const msg = interpolateMessageTokens(template, {
          cliente: submission.clientName,
          servico: srv?.title || submission.serviceTitle,
          data: date,
          horario: time,
          valor: formatBRL(price || aptToSave.price),
        });
        const waLink = generateWhatsAppLink(submission.clientPhone, msg);
        window.open(waLink, "_blank", "noopener,noreferrer");
      }
    }
  };

  // Salvar proposta gerada ou editada
  const handleSaveProposal = async (proposal: LuxuryProposal, openWhatsApp?: boolean) => {
    const savedProposal = await SupabaseDataService.saveProposal(proposal);

    // Atualiza a triagem vinculada com o UUID real retornado
    if (proposal.triageSubmissionId) {
      const sub = triageSubmissions.find((s) => s.id === proposal.triageSubmissionId);
      if (sub) {
        await SupabaseDataService.saveTriageSubmission({
          ...sub,
          status: "proposal_sent",
          proposalId: savedProposal.id,
        });
      }

      // Sincroniza o agendamento associado à triagem com o ID da proposta e preço aprovado
      const matchedApt = appointments.find((a) => a.triageSubmissionId === proposal.triageSubmissionId);
      if (matchedApt) {
        await SupabaseDataService.saveAppointment({
          ...matchedApt,
          proposalId: savedProposal.id,
          price: savedProposal.totalWithDiscount || savedProposal.totalOriginal || matchedApt.price,
        });
      }
    }

    await refreshAll();
    setActiveSubmissionForProposal(null);
    setEditingProposal(null);
    setViewingProposalModal(savedProposal);

    // Disparo automático via API WhatsApp (Bot) com aviso visual na tela e fallback para WhatsApp Web
    if (savedProposal.clientPhone) {
      setProposalSendNotice({ status: "sending", clientName: savedProposal.clientName });
      try {
        const sendRes = await fetch("/api/whatsapp/send-proposal", {
          method: "POST",
          headers: getAuthHeaders(true),
          body: JSON.stringify({ proposalId: savedProposal.id, proposal: savedProposal }),
        });
        const sendData = await sendRes.json().catch(() => ({}));
        if (sendRes.ok && sendData.success) {
          setProposalSendNotice({ status: "sent", clientName: savedProposal.clientName });
        } else {
          setProposalSendNotice({ status: "fallback", clientName: savedProposal.clientName });
          if (openWhatsApp) {
            const origin = typeof window !== "undefined" ? window.location.origin : "";
            const proposalUrl = `${origin}/proposta/${savedProposal.id}`;
            const msg = `Olá, ${savedProposal.clientName}! ✨\n\nSua proposta personalizada do Espaço da Beleza Gleicy Ronha já está pronta!\n\nAcesse o link para analisar, aprovar e confirmar seu agendamento:\n🔗 ${proposalUrl}\n\nSe quiser mudar algum detalhe, responda com 0 para falar diretamente com a Gleicy!`;
            const waLink = generateWhatsAppLink(savedProposal.clientPhone, msg);
            window.open(waLink, "_blank", "noopener,noreferrer");
          }
        }
      } catch {
        setProposalSendNotice({ status: "fallback", clientName: savedProposal.clientName });
        if (openWhatsApp) {
          const origin = typeof window !== "undefined" ? window.location.origin : "";
          const proposalUrl = `${origin}/proposta/${savedProposal.id}`;
          const msg = `Olá, ${savedProposal.clientName}! ✨\n\nSua proposta personalizada do Espaço da Beleza Gleicy Ronha já está pronta!\n\nAcesse o link para analisar, aprovar e confirmar seu agendamento:\n🔗 ${proposalUrl}\n\nSe quiser mudar algum detalhe, responda com 0 para falar diretamente com a Gleicy!`;
          const waLink = generateWhatsAppLink(savedProposal.clientPhone, msg);
          window.open(waLink, "_blank", "noopener,noreferrer");
        }
      }
    } else {
      setProposalSendNotice(null);
    }
  };

  // Aprovação de proposta
  const handleApproveProposal = async (proposalId: string) => {
    await SupabaseDataService.approveProposal(proposalId);
    await refreshAll();
  };

  // Troca de modo
  const handleModeChange = (newMode: DashboardMode) => {
    setDashboardMode(newMode);
    if (user) {
      SupabaseDataService.updateCurrentUserDashboardMode(user.id, newMode);
    }
  };

  // Redireciona caso o usuário clique na aba SaaS e for Super Admin
  const handleSelectTab = (tab: AdminTab) => {
    if (tab === "saas") {
      if (role === "super_admin") {
        router.push("/saas-admin");
        return;
      }
    }
    setAdminTab(tab);
  };

  // Proteção visual estrita: se não estiver autenticado ou for perfil de cliente, bloqueia renderização
  if (authLoading || !user || role === "client") {
    return (
      <div className="min-h-screen bg-[#122B2A] text-[#FCF5EB] flex flex-col items-center justify-center space-y-4">
        <div className="w-12 h-12 rounded-full border-4 border-[#C7A03A] border-t-transparent animate-spin" />
        <div className="text-center space-y-1">
          <p className="font-editorial text-[#FCF5EB] text-lg tracking-wide">
            {!user ? "Verificando credenciais de acesso seguro..." : "Carregando Painel Operacional..."}
          </p>
          <p className="text-xs text-[#D3D0B5]/60 font-sans">
            Espaço da Beleza Gleicy Ronha · Acesso Restrito à Gestão
          </p>
        </div>
      </div>
    );
  }

  // Se o usuário autenticado estiver inativo
  if (profile && profile.isActive === false) {
    return (
      <div className="min-h-screen bg-[#122B2A] text-[#FCF5EB] flex flex-col items-center justify-center p-6 text-center">
        <div className="w-14 h-14 rounded-2xl bg-red-500/20 text-red-400 flex items-center justify-center mb-4 border border-red-500/30">
          <Shield className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold text-white">Acesso Desativado</h1>
        <p className="text-sm text-[#D3D0B5] mt-2 max-w-sm">
          Sua conta no Espaço da Beleza Gleicy Ronha está inativa. Entre em contato com a administração.
        </p>
        <button
          onClick={() => signOut().then(() => router.replace("/login"))}
          className="mt-6 px-5 py-2.5 bg-[#C7A03A] text-[#122B2A] rounded-xl text-xs font-bold hover:bg-[#d9b85f] transition-all"
        >
          Retornar ao Login
        </button>
      </div>
    );
  }

  const pendingTriageCount = triageSubmissions.filter((s) => s.status === "pending_review").length;
  const pendingPreReservationsCount = preReservations.filter((p) => p.status === "pending").length;
  const pendingConfirmationsCount = getPendingUntriagedBadgeCount(appointments);

  const TAB_TITLES: Record<AdminTab, string> = {
    operacao: "Operação do Dia",
    agenda: "Agenda & Calendário",
    "abertura-agenda": "Abertura de Agenda",
    triagens: "Fila de Triagens",
    propostas: "Propostas",
    clientes: "Clientes",
    servicos: "Serviços",
    "modelos-triagem": "Modelos de Triagem",
    financeiro: "Financeiro",
    configuracoes: "Configurações & Bot",
    saas: "Painel SaaS",
    "black-friday": "Black Friday",
  };

  const hasOpenModal = Boolean(
    isNewAppointmentModalOpen ||
      activeSubmissionForProposal ||
      editingProposal ||
      isCreatingManualProposal ||
      viewingProposalModal ||
      isTutorialTourOpen ||
      isTutorialHelpModalOpen ||
      isUpdateTutorialOpen ||
      showDashboardDisconnectModal
  );

  return (
    <div className="min-h-screen bg-[#FCF5EB] text-[#1D3D3C] flex relative overflow-x-hidden">
      {/* Grafismos Oficiais da Marca em Marca d'água no Fundo */}
      <div className="fixed top-0 right-0 w-[440px] h-[440px] opacity-[0.08] pointer-events-none z-0">
        <img
          src="/brand/Grafismos/linha-grafismo-3.png"
          alt=""
          className="w-full h-full object-contain object-top-right"
        />
      </div>
      <div className="fixed bottom-0 left-72 w-[380px] h-[380px] opacity-[0.05] pointer-events-none z-0 hidden lg:block">
        <img
          src="/brand/Grafismos/linha-grafismo-4.png"
          alt=""
          className="w-full h-full object-contain object-bottom-left"
        />
      </div>

      {/* Sidebar de Navegação Lateral (Desktop/Tablet >= md) */}
      <Sidebar
        currentTab={adminTab}
        onSelectTab={handleSelectTab}
        pendingTriageCount={pendingTriageCount}
        pendingPreReservationsCount={pendingPreReservationsCount}
        pendingConfirmationsCount={pendingConfirmationsCount}
        role={role}
      />

      {/* Conteúdo Principal do Painel */}
      <div className="flex-1 flex flex-col min-w-0 relative z-10 w-full">
        {/* HEADER MOBILE ENXUTO (< md) */}
        <header className="md:hidden bg-white/95 backdrop-blur-md border-b border-[#D8D0BD] px-3 py-2.5 flex items-center justify-between sticky top-0 z-30 shadow-2xs gap-2 relative after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[1px] after:bg-gradient-to-r after:from-transparent after:via-[#C7A03A]/40 after:to-transparent">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-xl bg-[#1D3D3C] border border-[#C7A03A]/40 flex items-center justify-center p-1.5 shrink-0 shadow-xs">
              <img
                src="/brand/logo/simbolo-dourado.svg"
                alt=""
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <h1 className="font-bold text-sm text-[#1D3D3C] truncate leading-tight">
                {TAB_TITLES[adminTab] || "Espaço Gleicy Ronha"}
              </h1>
              <span className="text-[10px] text-[#736455] truncate block leading-tight">
                Espaço Gleicy Ronha
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Pílula discreta do WhatsApp (clicável) */}
            <button
              type="button"
              onClick={() => {
                setAdminTab("configuracoes");
                setSettingsInitialSubTab("mensagens");
              }}
              className={`h-9 px-2.5 rounded-xl border text-[11px] font-bold flex items-center gap-1.5 transition-all active:scale-95 ${
                waState === "open"
                  ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                  : waState === "connecting"
                    ? "bg-amber-50 border-amber-300 text-amber-800"
                    : "bg-[#FAF7F2] border-[#D8D0BD] text-stone-600"
              }`}
              title="Status do WhatsApp e Bot"
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  waState === "open"
                    ? "bg-emerald-500 animate-pulse"
                    : waState === "connecting"
                      ? "bg-amber-500 animate-bounce"
                      : "bg-stone-400"
                }`}
              />
              <span>WA</span>
            </button>

            {/* Atalho rápido "+" para Novo Agendamento */}
            <button
              type="button"
              onClick={() => {
                setAppointmentToEdit(null);
                setNewAppointmentPrefill({ date: selectedDate });
                setIsNewAppointmentModalOpen(true);
              }}
              className="w-9 h-9 rounded-xl gold-gradient text-[#1D3D3C] shadow-xs flex items-center justify-center active:scale-95 transition-transform"
              title="Novo Agendamento"
              aria-label="Novo Agendamento"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
            </button>

            {/* Atualizar */}
            <button
              type="button"
              onClick={refreshAll}
              disabled={isLoadingData}
              className="w-9 h-9 rounded-xl bg-[#FAF7F2] hover:bg-[#EEE8DD] text-[#736455] border border-[#D8D0BD] flex items-center justify-center transition-all active:scale-95"
              title="Atualizar dados"
              aria-label="Atualizar dados"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingData ? "animate-spin" : ""}`} />
            </button>
          </div>
        </header>

        {/* HEADER DESKTOP / TABLET (>= md) */}
        <header className="hidden md:flex bg-white/95 backdrop-blur-md border-b border-[#D8D0BD] px-8 py-3.5 items-center justify-between sticky top-0 z-30 shadow-2xs gap-2 relative after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[1px] after:bg-gradient-to-r after:from-transparent after:via-[#C7A03A]/40 after:to-transparent">
          <div data-tutorial="header-profile" className="flex items-center space-x-2 sm:space-x-3 min-w-0 flex-1">
            <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-2xl bg-[#1D3D3C] border border-[#C7A03A]/40 flex items-center justify-center p-1.5 shrink-0 shadow-xs">
              <img
                src="/brand/logo/simbolo-dourado.svg"
                alt=""
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0 truncate">
              <div className="flex items-center space-x-1.5 sm:space-x-2 truncate">
                <span className="font-bold text-xs sm:text-sm text-[#1D3D3C] truncate font-sans">
                  {profile?.name || (user?.user_metadata?.name as string) || user?.email || "Gleicy Ronha"}
                </span>
                <span className="text-[9px] sm:text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]/40 shrink-0">
                  {role === "super_admin"
                    ? "Super Admin"
                    : role === "salon_owner"
                    ? "Dona do Salão"
                    : "Especialista Parceira"}
                </span>
              </div>
              <span className="text-[10px] sm:text-[11px] text-[#736455] truncate block">
                {profile?.specialty || "Espaço da Beleza Gleicy Ronha"}
              </span>
            </div>
          </div>

          <div data-tutorial="header-actions" className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Status do Banco Supabase */}
            <div data-tutorial="header-status" className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-full bg-[#FAF7F2] border border-[#D8D0BD] text-[#1D3D3C] text-[11px] font-medium shrink-0" title="Banco de dados Supabase em tempo real">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <span className="hidden sm:inline">Sincronizado</span>
            </div>

            {/* Status & Ações de Sincronização do WhatsApp */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setAdminTab("configuracoes");
                  setSettingsInitialSubTab("mensagens");
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-medium shrink-0 cursor-pointer transition-all ${
                  waState === "open"
                    ? "bg-emerald-50 border-emerald-300 text-emerald-800 hover:bg-emerald-100"
                    : waState === "connecting"
                    ? "bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100"
                    : "bg-[#FAF7F2] border-[#D8D0BD] text-stone-600 hover:bg-[#EEE8DD]"
                }`}
                title="Status da Integração WhatsApp - Clique para abrir configurações"
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    waState === "open"
                      ? "bg-emerald-500 animate-pulse"
                      : waState === "connecting"
                      ? "bg-amber-500 animate-bounce"
                      : "bg-stone-400"
                  }`}
                />
                <span className="hidden sm:inline">
                  {waState === "open"
                    ? "WhatsApp Ativo"
                    : waState === "connecting"
                    ? "WhatsApp Pareando"
                    : "WhatsApp Off"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowDashboardDisconnectModal(true)}
                className="px-2.5 py-1 rounded-full bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer shadow-2xs"
                title="Remover sincronização com o WhatsApp"
              >
                <Trash2 className="w-3 h-3 text-red-600 shrink-0" />
                <span className="hidden lg:inline">Remover Sincronização</span>
              </button>
            </div>

            {/* Botão de Novidades da Atualização */}
            <button
              data-tutorial="header-update-news"
              onClick={() => setIsUpdateTutorialOpen(true)}
              className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl bg-gradient-to-r from-[#1D3D3C] to-[#254d4c] hover:from-[#152e2d] hover:to-[#1D3D3C] text-white border border-[#C7A03A]/60 text-xs font-bold transition-all flex items-center space-x-1.5 shadow-2xs group relative cursor-pointer"
              title="Aprender tudo que mudou nesta nova atualização (10 Novidades)"
            >
              <Sparkles className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#F0C961] animate-pulse shrink-0" />
              <span className="hidden md:inline">Novidades da Atualização</span>
              <span className="md:hidden">Novidades</span>
              <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#E5C158] opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#C59B27]"></span>
              </span>
            </button>

            {/* Botão de Tutorial & Guia do Sistema */}
            <button
              onClick={() => setIsTutorialHelpModalOpen(true)}
              className="px-3 py-2 rounded-xl bg-[#FCF9F0] hover:bg-[#F5ECCF] text-[#80611F] border border-[#C7A03A]/50 text-xs font-bold transition-all flex items-center space-x-1.5 shadow-2xs group cursor-pointer"
              title="Abrir Tutorial e Guia Completo do Sistema"
            >
              <GraduationCap className="w-4 h-4 text-[#C7A03A] group-hover:scale-110 transition-transform" />
              <span className="hidden sm:inline">Tutorial & Guia</span>
            </button>

            {/* Botão de Atualizar Dados */}
            <button
              onClick={refreshAll}
              disabled={isLoadingData}
              className="p-2 rounded-xl bg-[#FAF7F2] hover:bg-[#EEE8DD] text-[#736455] border border-[#D8D0BD] transition-all"
              title="Recarregar Dados do Banco"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingData ? "animate-spin" : ""}`} />
            </button>

            {/* Logout */}
            <button
              onClick={() => signOut().then(() => router.push("/login"))}
              className="p-2 rounded-xl bg-[#FAF7F2] hover:bg-red-50 text-[#736455] hover:text-red-700 border border-[#D8D0BD] hover:border-red-200 transition-all"
              title="Encerrar Sessão"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Banner de Aviso de Modo Super Admin */}
        {role === "super_admin" && (
          <div className="bg-[#1D3D3C] text-white px-4 sm:px-8 py-2 text-xs flex items-center justify-between border-b border-[#C7A03A]/30">
            <div className="flex items-center space-x-2">
              <Shield className="w-3.5 h-3.5 text-[#C7A03A]" />
              <span>Você está navegando com privilégios de Super Admin SaaS.</span>
            </div>
            <Link
              href="/saas-admin"
              className="text-[#C7A03A] hover:underline font-semibold text-[11px]"
            >
              Voltar ao Painel SaaS →
            </Link>
          </div>
        )}

        {/* Área de Visualização Dinâmica das Abas (com padding inferior extra no mobile para barra dockada) */}
        <main className="flex-1 p-3 sm:p-8 pb-24 md:pb-8 max-w-7xl w-full mx-auto space-y-5 sm:space-y-6">
          {isLoadingData && (
            <div className="space-y-4 animate-fade-in">
              <div className="flex items-center justify-between pb-2">
                <span className="text-xs font-semibold text-stone-400">Sincronizando dados da sua agenda...</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                <CardSkeleton />
                <CardSkeleton />
                <CardSkeleton />
              </div>
            </div>
          )}

          {!isLoadingData && adminTab === "operacao" && (
            <DayOperationView
              appointments={appointments}
              triageSubmissions={triageSubmissions}
              services={services}
              selectedDate={selectedDate}
              onDateChange={setSelectedDate}
              onOpenNewAppointment={() => {
                setAppointmentToEdit(null);
                setNewAppointmentPrefill({});
                setIsNewAppointmentModalOpen(true);
              }}
              onOpenQuickProposal={(submission) => {
                if (submission) {
                  setActiveSubmissionForProposal(submission);
                } else if (triageSubmissions.length > 0) {
                  setActiveSubmissionForProposal(triageSubmissions[0]);
                }
              }}
              onViewProposal={(propId: string) => {
                const prop = proposals.find((p) => p.id === propId);
                if (prop) setViewingProposalModal(prop);
              }}
              onConfirmAppointment={handleConfirmAppointment}
              onEditAppointment={handleEditAppointment}
              dailyTargetRevenue={organization?.settings?.dailyTargetRevenue || 1500}
            />
          )}

          {adminTab === "agenda" && (
            <CalendarMasterView
              appointments={appointments}
              selectedDate={selectedDate}
              onSelectDate={setSelectedDate}
              onNewAppointment={(prefilledDate?: string, prefilledTime?: string) => {
                setAppointmentToEdit(null);
                setNewAppointmentPrefill({ date: prefilledDate, time: prefilledTime });
                setIsNewAppointmentModalOpen(true);
              }}
              onEditAppointment={handleEditAppointment}
              onConfirmAppointment={handleConfirmAppointment}
              onSelectProposal={(propId: string) => {
                const prop = proposals.find((p) => p.id === propId);
                if (prop) setViewingProposalModal(prop);
              }}
              defaultConfirmationMessage={organization?.settings?.defaultConfirmationMessage}
            />
          )}

          {adminTab === "abertura-agenda" && (
            <div className="space-y-4 sm:space-y-5">
              {/* Abas Limpas no Topo: Disponibilidade vs Solicitações de Encaixe */}
              <div className="grid grid-cols-2 sm:inline-flex p-1 bg-white/90 backdrop-blur-md rounded-2xl border border-[#D8D0BD] shadow-2xs gap-1">
                <button
                  type="button"
                  onClick={() => setAvailabilitySubTab("disponibilidade")}
                  className={`px-3.5 sm:px-5 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all ${
                    availabilitySubTab === "disponibilidade"
                      ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
                      : "text-[#736455] hover:text-[#1D3D3C]"
                  }`}
                >
                  <CalendarCheck className="w-4 h-4 shrink-0" />
                  <span className="truncate">Disponibilidade &amp; Turnos</span>
                </button>

                <button
                  type="button"
                  onClick={() => setAvailabilitySubTab("pre-reservas")}
                  className={`px-3.5 sm:px-5 py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all ${
                    availabilitySubTab === "pre-reservas"
                      ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
                      : "text-[#736455] hover:text-[#1D3D3C]"
                  }`}
                >
                  <Bell className="w-4 h-4 shrink-0" />
                  <span className="truncate">Pré-Reservas</span>
                  {pendingPreReservationsCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                        availabilitySubTab === "pre-reservas"
                          ? "bg-[#C7A03A] text-[#1D3D3C]"
                          : "bg-amber-100 text-amber-900 border border-amber-300"
                      }`}
                    >
                      {pendingPreReservationsCount}
                    </span>
                  )}
                </button>
              </div>

              {availabilitySubTab === "disponibilidade" ? (
                <AvailabilityManagerView
                  orgId={organization?.id || "11111111-1111-4111-8111-111111111111"}
                  professionalId={profile?.id || "58f26242-1e53-432e-b924-dea25ee2068a"}
                  dataService={SupabaseDataService}
                  appointments={appointments}
                  onOpenPreReservations={() => setAvailabilitySubTab("pre-reservas")}
                />
              ) : (
                <PreReservationQueue
                  orgId={organization?.id || "11111111-1111-4111-8111-111111111111"}
                  professionalId={profile?.id || "58f26242-1e53-432e-b924-dea25ee2068a"}
                  dataService={SupabaseDataService}
                  onConvertToAppointment={(pr) => {
                    setNewAppointmentPrefill({
                      date: pr.requestedDate,
                      time: pr.preferredTime || (pr.preferredPeriod === "manha" ? "09:30" : "14:00"),
                      clientName: pr.clientName,
                      clientPhone: pr.clientPhone,
                      serviceId: pr.serviceId,
                      preReservationId: pr.id,
                    });
                    setIsNewAppointmentModalOpen(true);
                  }}
                  onViewTriage={(subId) => {
                    setAdminTab("triagens");
                    const sub = triageSubmissions.find((s) => s.id === subId);
                    if (sub) {
                      setActiveSubmissionForProposal(sub);
                    }
                  }}
                  onBuildProposal={(pr) => {
                    setActivePreReservationForProposal(pr);
                    const existingSub = pr.triageSubmissionId
                      ? triageSubmissions.find((s) => s.id === pr.triageSubmissionId)
                      : null;
                    if (existingSub) {
                      setActiveSubmissionForProposal(existingSub);
                    } else {
                      const mappedSub: TriageSubmission = {
                        id: pr.triageSubmissionId || `sub-pr-${pr.id}`,
                        orgId: pr.orgId,
                        formId: "form-pr-custom",
                        serviceId: pr.serviceId || "srv-custom",
                        serviceTitle: pr.serviceName || "Atendimento Personalizado",
                        clientName: pr.clientName,
                        clientPhone: pr.clientPhone,
                        clientEmail: pr.clientEmail || "",
                        preferredDate: pr.requestedDate,
                        preferredTimeSlot:
                          pr.preferredTime ||
                          (pr.preferredPeriod === "manha"
                            ? "Encaixe (Manhã)"
                            : pr.preferredPeriod === "tarde"
                            ? "Encaixe (Tarde)"
                            : "Encaixe (Flexível)"),
                        answers: pr.adminNotes
                          ? [
                              {
                                questionId: "notes",
                                questionTitle: "Observações da Pré-Reserva",
                                answerText: pr.adminNotes,
                              },
                            ]
                          : [],
                        photos: {},
                        status: "pending_review",
                        submittedAt: pr.createdAt || new Date().toISOString(),
                      };
                      setActiveSubmissionForProposal(mappedSub);
                    }
                  }}
                />
              )}
            </div>
          )}

          {adminTab === "triagens" && (
            <TriageReviewQueue
              submissions={triageSubmissions}
              services={services}
              proposals={proposals}
              existingAppointments={appointments}
              availableDays={availableDays}
              onGenerateProposal={(proposal: LuxuryProposal, openWhatsApp?: boolean) => {
                handleSaveProposal(proposal, openWhatsApp);
              }}
              onViewProposal={(propId: string) => {
                const prop = proposals.find((p) => p.id === propId);
                if (prop) setViewingProposalModal(prop);
              }}
              onDirectApprove={handleDirectApproveTriage}
              onDeleteSubmission={async (subId: string) => {
                await SupabaseDataService.deleteTriageSubmission(subId);
                await refreshAll();
              }}
            />
          )}

          {adminTab === "propostas" && (
            <ProposalsManagerView
              proposals={proposals}
              onViewProposal={(propId: string) => {
                const prop = proposals.find((p) => p.id === propId);
                if (prop) setViewingProposalModal(prop);
              }}
              onEditProposal={(prop: LuxuryProposal) => {
                setEditingProposal(prop);
              }}
              onDeleteProposal={async (propId: string) => {
                await SupabaseDataService.deleteProposal(propId);
                await refreshAll();
              }}
              onCreateManualProposal={() => {
                setIsCreatingManualProposal(true);
              }}
            />
          )}

          {adminTab === "clientes" && (
            <ClientsManagerView
              clients={clients}
              appointments={appointments}
              proposals={proposals}
              triageSubmissions={triageSubmissions}
              onSaveClient={async (newCli) => {
                await SupabaseDataService.saveClient(newCli);
                await refreshAll();
              }}
              onDeleteClient={async (clientId: string) => {
                await SupabaseDataService.deleteClient(clientId);
                await refreshAll();
              }}
              onViewProposal={(propId: string) => {
                const prop = proposals.find((p) => p.id === propId);
                if (prop) setViewingProposalModal(prop);
              }}
            />
          )}

          {adminTab === "servicos" && (
            <ServiceManager
              services={services}
              triageForms={triageForms}
              profiles={profiles}
              onRefresh={refreshAll}
            />
          )}

          {adminTab === "modelos-triagem" && (
            <TriageFormsManagerView
              forms={triageForms}
              services={services}
              onRefresh={refreshAll}
            />
          )}

          {adminTab === "financeiro" && (
            <FinancialOverview
              mode={dashboardMode}
              appointments={appointments}
              services={services}
            />
          )}

          {adminTab === "configuracoes" && (
            <SalonSettingsView
              organization={organization}
              profile={profile}
              initialSubTab={settingsInitialSubTab}
              onUpdateOrganization={async (updatedOrg) => {
                await SupabaseDataService.updateOrganization(updatedOrg);
                await refreshAll();
              }}
              onUpdateProfile={async (updatedProf) => {
                if (profile?.id) {
                  await SupabaseDataService.updateUserProfile(profile.id, updatedProf);
                  await refreshAll();
                }
              }}
            />
          )}

          {adminTab === "black-friday" && (
            <BlackFridayManager
              organization={organization}
              services={services}
              onRefresh={refreshAll}
            />
          )}
        </main>
      </div>

      {/* Ilha Dinâmica Flutuante de Pausa Química */}
      <FloatingPill activeChemicalPause={null} />

      {/* Modal Novo / Editar Agendamento */}
      {isNewAppointmentModalOpen && (
        <NewAppointmentModal
          services={services}
          clients={clients}
          prefilledDate={newAppointmentPrefill.date}
          prefilledTime={newAppointmentPrefill.time}
          prefilledClientName={newAppointmentPrefill.clientName}
          prefilledClientPhone={newAppointmentPrefill.clientPhone}
          prefilledServiceId={newAppointmentPrefill.serviceId}
          appointmentToEdit={appointmentToEdit}
          onSave={handleSaveNewAppointment}
          onDelete={async (aptId: string) => {
            await SupabaseDataService.deleteAppointment(aptId);
            await refreshAll();
          }}
          onClose={() => {
            setIsNewAppointmentModalOpen(false);
            setAppointmentToEdit(null);
            setNewAppointmentPrefill({});
          }}
        />
      )}

      {/* Modal Gerador ou Editor de Proposta de Luxo */}
      {(activeSubmissionForProposal || editingProposal || isCreatingManualProposal) && (
        <ProposalBuilderModal
          submission={
            isCreatingManualProposal
              ? null
              : activeSubmissionForProposal ||
                triageSubmissions.find((s) => s.id === editingProposal?.triageSubmissionId) ||
                null
          }
          isManualMode={isCreatingManualProposal || (!activeSubmissionForProposal && !editingProposal?.triageSubmissionId)}
          initialProposal={editingProposal}
          services={services}
          preReservation={activePreReservationForProposal}
          existingAppointments={appointments}
          availableDays={availableDays}
          onSave={(prop, openWA) => {
            handleSaveProposal(prop, openWA);
            setActivePreReservationForProposal(null);
            setIsCreatingManualProposal(false);
          }}
          onClose={() => {
            setActiveSubmissionForProposal(null);
            setEditingProposal(null);
            setActivePreReservationForProposal(null);
            setIsCreatingManualProposal(false);
          }}
        />
      )}

      {/* Modal Visualizador de Proposta para a Gleicy (Contido na Altura do Monitor) */}
      {viewingProposalModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-6 overflow-hidden">
          <div className="bg-[#FAF7F2] rounded-t-[28px] sm:rounded-3xl rounded-b-none sm:rounded-b-3xl max-w-4xl w-full max-h-[94vh] sm:max-h-[90vh] flex flex-col shadow-2xl border-t border-x sm:border border-[#D8D0BD] overflow-hidden animate-slide-up-sheet">
            {/* Puxador Visual Mobile (Bottom Sheet Handle) */}
            <div className="w-12 h-1.5 bg-[#D8D0BD] rounded-full mx-auto my-2 sm:hidden shrink-0" />

            <div className="p-4 sm:p-5 brand-green-gradient text-white border-b border-[#C7A03A]/40 flex flex-wrap items-center justify-between gap-3 shrink-0 relative overflow-hidden">
              {/* Pattern Gold Green sutil */}
              <div className="absolute inset-0 bg-pattern-gold-green opacity-10 pointer-events-none" />

              <div className="flex items-center gap-2 relative z-10">
                <span className="text-xs uppercase tracking-wider text-[#D9B85F] font-extrabold">
                  Proposta Comercial
                </span>
                <span className="text-[#C7A03A]/60">•</span>
                <span className="text-xs font-bold text-white">{viewingProposalModal.clientName}</span>
              </div>

              <div className="flex items-center gap-2 relative z-10">
                {viewingProposalModal.clientPhone && (
                  <button
                    type="button"
                    onClick={async () => {
                      const prop = viewingProposalModal;
                      const fallbackMsg = `Olá, ${prop.clientName}! ✨\n\nSua proposta comercial personalizada do Espaço da Beleza Gleicy Ronha já está pronta com todo carinho!\n\nVocê pode conferir todos os detalhes, valores e confirmar seu horário no link abaixo:\n🔗 ${typeof window !== "undefined" ? window.location.origin : ""}/proposta/${prop.id}\n\nQualquer dúvida estou à disposição!`;
                      let sentViaApi = false;
                      try {
                        const res = await fetch("/api/whatsapp/send-proposal", {
                          method: "POST",
                          headers: getAuthHeaders(true),
                          body: JSON.stringify({ proposalId: prop.id, proposal: prop }),
                        });
                        const data = await res.json().catch(() => ({}));
                        sentViaApi = Boolean(res.ok && data?.success);
                      } catch {
                        sentViaApi = false;
                      }
                      if (sentViaApi) {
                        alert("Proposta enviada automaticamente pelo bot do WhatsApp! ✅");
                      } else if (typeof window !== "undefined") {
                        window.open(
                          generateWhatsAppLink(prop.clientPhone, fallbackMsg),
                          "_blank",
                          "noopener,noreferrer"
                        );
                      }
                    }}
                    className="px-3.5 py-1.5 text-xs font-bold text-[#1D3D3C] gold-gradient hover:opacity-95 rounded-xl flex items-center gap-1.5 transition-all shadow-md active:scale-95"
                    title="Enviar proposta automaticamente pelo bot do WhatsApp (fallback para WhatsApp Web)"
                  >
                    <MessageCircle className="w-3.5 h-3.5 fill-[#1D3D3C]" />
                    <span>Enviar no WhatsApp</span>
                  </button>
                )}

                <button
                  onClick={() => {
                    const toEdit = viewingProposalModal;
                    setViewingProposalModal(null);
                    setEditingProposal(toEdit);
                  }}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 border border-white/20 rounded-xl flex items-center gap-1.5 transition-all shadow-2xs"
                >
                  <Edit3 className="w-3.5 h-3.5 text-[#D9B85F]" />
                  <span>Editar</span>
                </button>

                <a
                  href={`/proposta/${viewingProposalModal.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-white/10 hover:bg-white/20 border border-white/20 rounded-xl flex items-center gap-1.5 transition-all shadow-2xs"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-[#D9B85F]" />
                  <span>Ver Página Web</span>
                </a>

                <button
                  onClick={() => setViewingProposalModal(null)}
                  className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 flex items-center justify-center text-white transition-colors"
                  title="Fechar visualização"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {viewingProposalModal.clientPhone && (
              <div
                className={`border-b px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0 ${
                  proposalSendNotice?.status === "fallback"
                    ? "bg-amber-50 border-amber-200 text-amber-900"
                    : "bg-emerald-50 border-emerald-100 text-emerald-900"
                }`}
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    {proposalSendNotice?.status === "sending" ? (
                      <>
                        Avisando <strong>{viewingProposalModal.clientName}</strong> automaticamente pelo bot do WhatsApp...
                      </>
                    ) : proposalSendNotice?.status === "sent" ? (
                      <>
                        <strong>Proposta enviada!</strong> O bot já avisou{" "}
                        <strong>{viewingProposalModal.clientName}</strong> no WhatsApp ({viewingProposalModal.clientPhone}).
                      </>
                    ) : proposalSendNotice?.status === "fallback" ? (
                      <>
                        Não foi possível enviar pelo bot agora. Clique ao lado para enviar manualmente para{" "}
                        <strong>{viewingProposalModal.clientName}</strong>.
                      </>
                    ) : (
                      <>
                        Proposta pronta para envio para <strong>{viewingProposalModal.clientName}</strong> ({viewingProposalModal.clientPhone}).
                      </>
                    )}
                  </span>
                </div>
                <a
                  href={generateWhatsAppLink(
                    viewingProposalModal.clientPhone,
                    `Olá, ${viewingProposalModal.clientName}! ✨\n\nSua proposta personalizada do Espaço da Beleza Gleicy Ronha já está pronta!\n\nAcesse o link para analisar, aprovar e confirmar seu agendamento:\n🔗 ${typeof window !== "undefined" ? window.location.origin : ""}/proposta/${viewingProposalModal.id}\n\nSe quiser mudar algum detalhe, responda com 0 para falar diretamente com a Gleicy!`
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-bold text-emerald-700 bg-white hover:bg-emerald-100 px-3 py-1 rounded-lg border border-emerald-200 transition-colors shadow-2xs"
                >
                  <MessageCircle className="w-3.5 h-3.5 text-emerald-600 fill-emerald-600/20" />
                  <span>Abrir conversa no WhatsApp &rarr;</span>
                </a>
              </div>
            )}

            <div className="overflow-y-auto flex-1 p-3 sm:p-6">
              <LuxuryProposalPDF
                proposal={viewingProposalModal}
                isModalView={true}
                onEdit={() => {
                  const toEdit = viewingProposalModal;
                  setViewingProposalModal(null);
                  setEditingProposal(toEdit);
                }}
                onApprove={(propId: string) => {
                  handleApproveProposal(propId);
                  setViewingProposalModal(null);
                }}
                onBack={() => setViewingProposalModal(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Motor de Tour Guiado Interativo (Holofote) */}
      <InteractiveTutorialTour
        steps={isUpdateTourActive ? UPDATE_TUTORIAL_STEPS : TUTORIAL_STEPS}
        currentStepIndex={tutorialStepIndex}
        isOpen={isTutorialTourOpen}
        onNext={() =>
          setTutorialStepIndex((prev) =>
            Math.min(
              prev + 1,
              (isUpdateTourActive ? UPDATE_TUTORIAL_STEPS.length : TUTORIAL_STEPS.length) - 1
            )
          )
        }
        onPrev={() => setTutorialStepIndex((prev) => Math.max(prev - 1, 0))}
        onSkip={handleSkipTutorialTour}
        onComplete={handleCompleteTutorialTour}
        onSelectTab={(tab) => handleSelectTab(tab as AdminTab)}
      />

      {/* Central de Treinamento & Manual Completo */}
      <TutorialHelpModal
        isOpen={isTutorialHelpModalOpen}
        onClose={() => setIsTutorialHelpModalOpen(false)}
        onStartInteractiveTour={handleStartTourFromBeginning}
      />

      {/* Modal Dedicado das 10 Novidades da Atualização 2.0 */}
      <UpdateReleaseTutorialModal
        isOpen={isUpdateTutorialOpen}
        onClose={handleCloseUpdateTutorial}
        onStartInteractiveTour={handleStartUpdateTour}
        onNavigateToTab={(tab) => handleSelectTab(tab as AdminTab)}
      />
      {/* Modal de Confirmação: Remover Sincronização do WhatsApp */}
      {showDashboardDisconnectModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-5 border border-[#D8D0BD] shadow-2xl animate-scale-up">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-base font-bold text-[#2D1914]">
                  Remover Sincronização do WhatsApp?
                </h3>
                <p className="text-xs text-stone-500">
                  Esta ação encerrará a conexão da API de WhatsApp do salão.
                </p>
              </div>
            </div>

            <p className="text-xs text-stone-600 leading-relaxed bg-[#FAF7F2] p-3.5 rounded-xl border border-[#D8D0BD]">
              Ao remover a sincronização, o bot de pré-triagem, o envio automático de propostas e os lembretes 24h serão pausados até que uma nova conexão seja feita.
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowDashboardDisconnectModal(false)}
                disabled={isRemovingWhatsAppSync}
                className="px-4 py-2 rounded-xl border border-[#D8D0BD] bg-white text-xs font-bold text-[#736455] hover:bg-[#FAF7F2] transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleRemoveWhatsAppSyncFromDashboard}
                disabled={isRemovingWhatsAppSync}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-all cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isRemovingWhatsAppSync ? "Removendo..." : "Sim, Remover Sincronização"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Barra Inferior Mobile com Auto-Hide & Bottom Sheet "Mais" */}
      <MobileBottomNav
        currentTab={adminTab}
        onSelectTab={handleSelectTab}
        pendingTriageCount={pendingTriageCount}
        pendingPreReservationsCount={pendingPreReservationsCount}
        pendingConfirmationsCount={pendingConfirmationsCount}
        isHiddenByModal={hasOpenModal}
        role={role}
        userName={profile?.name || (user?.user_metadata?.name as string) || user?.email || "Gleicy Ronha"}
        userSpecialty={profile?.specialty || "Espaço da Beleza Gleicy Ronha"}
        waState={waState}
        onOpenWhatsAppSettings={() => {
          setAdminTab("configuracoes");
          setSettingsInitialSubTab("mensagens");
        }}
        onOpenDisconnectModal={() => setShowDashboardDisconnectModal(true)}
        onOpenUpdateNews={() => setIsUpdateTutorialOpen(true)}
        onOpenTutorial={() => setIsTutorialHelpModalOpen(true)}
        onSignOut={() => signOut().then(() => router.push("/login"))}
      />
    </div>
  );
}
