"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import type { AdminTab } from "./Sidebar";
import {
  Zap,
  ClipboardList,
  Calendar,
  CalendarCheck,
  Menu,
  X,
  FileText,
  Users,
  DollarSign,
  Scissors,
  Sliders,
  Settings,
  Sparkles,
  ShieldCheck,
  GraduationCap,
  LogOut,
  Trash2,
  MessageCircle,
  ExternalLink,
} from "lucide-react";

interface MobileBottomNavProps {
  currentTab: AdminTab;
  onSelectTab: (tab: AdminTab) => void;
  pendingTriageCount: number;
  pendingPreReservationsCount?: number;
  pendingConfirmationsCount?: number;
  isHiddenByModal?: boolean;
  role?: string | null;
  userName?: string;
  userSpecialty?: string;
  waState: "open" | "connecting" | "close" | "loading";
  onOpenWhatsAppSettings: () => void;
  onOpenDisconnectModal: () => void;
  onOpenUpdateNews: () => void;
  onOpenTutorial: () => void;
  onSignOut: () => void;
}

export function MobileBottomNav({
  currentTab,
  onSelectTab,
  pendingTriageCount,
  pendingPreReservationsCount = 0,
  pendingConfirmationsCount = 0,
  isHiddenByModal = false,
  role,
  userName,
  userSpecialty,
  waState,
  onOpenWhatsAppSettings,
  onOpenDisconnectModal,
  onOpenUpdateNews,
  onOpenTutorial,
  onSignOut,
}: MobileBottomNavProps) {
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [isVisible, setIsVisible] = useState(true);
  const lastScrollY = useRef(0);

  // Auto-hide suave ao rolar para baixo e reaparece ao rolar para cima
  useEffect(() => {
    if (typeof window === "undefined") return;
    lastScrollY.current = window.scrollY;

    let ticking = false;
    const handleScroll = () => {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(() => {
        const currentY = window.scrollY;
        const delta = currentY - lastScrollY.current;
        const docHeight = document.documentElement.scrollHeight;
        const viewportH = window.innerHeight;
        const nearBottom = currentY + viewportH >= docHeight - 36;

        if (currentY < 48 || nearBottom) {
          setIsVisible(true);
        } else if (delta > 10) {
          setIsVisible(false);
        } else if (delta < -8) {
          setIsVisible(true);
        }

        lastScrollY.current = currentY;
        ticking = false;
      });
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  // Trava o scroll do fundo quando a gaveta "Mais" está aberta
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isMoreOpen) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = prev;
      };
    }
  }, [isMoreOpen]);

  const primaryTabs: Array<{
    id: AdminTab;
    label: string;
    icon: typeof Zap;
    badgeCount?: number;
  }> = [
    { id: "operacao", label: "Hoje", icon: Zap },
    {
      id: "triagens",
      label: "Triagens",
      icon: ClipboardList,
      badgeCount: pendingTriageCount,
    },
    {
      id: "agenda",
      label: "Agenda",
      icon: Calendar,
      badgeCount: pendingConfirmationsCount,
    },
    {
      id: "abertura-agenda",
      label: "Abrir",
      icon: CalendarCheck,
      badgeCount: pendingPreReservationsCount,
    },
  ];

  const isMoreTabActive = !primaryTabs.some((t) => t.id === currentTab);

  const secondaryItems: Array<{
    id: AdminTab;
    label: string;
    desc: string;
    icon: typeof FileText;
    accent?: string;
  }> = [
    {
      id: "propostas",
      label: "Propostas",
      desc: "Orçamentos e PDFs",
      icon: FileText,
    },
    {
      id: "clientes",
      label: "Clientes",
      desc: "Cadastro e histórico",
      icon: Users,
    },
    {
      id: "financeiro",
      label: "Financeiro",
      desc: "Faturamento e metas",
      icon: DollarSign,
    },
    {
      id: "black-friday",
      label: "Black Friday",
      desc: "Campanhas e descontos",
      icon: Sparkles,
    },
    {
      id: "servicos",
      label: "Serviços",
      desc: "Catálogo e etapas",
      icon: Scissors,
    },
    {
      id: "modelos-triagem",
      label: "Modelos Triagem",
      desc: "Formulários técnicos",
      icon: Sliders,
    },
    {
      id: "configuracoes",
      label: "Config & Bot",
      desc: "WhatsApp, perfil e salão",
      icon: Settings,
    },
  ];

  const handleNavigate = (tab: AdminTab) => {
    onSelectTab(tab);
    setIsMoreOpen(false);
    setIsVisible(true);
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const shouldHideBar = isHiddenByModal || isMoreOpen || !isVisible;

  return (
    <>
      {/* BARRA INFERIOR DOCKADA COM AUTO-HIDE (EXCLUSIVA MOBILE < md) */}
      <nav
        aria-label="Navegação principal mobile"
        data-tutorial="mobile-bottom-nav"
        className={`md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-lg border-t border-[#D8D0BD] shadow-[0_-8px_30px_rgba(29,61,60,0.08)] transition-transform duration-300 ease-out pb-[max(0.35rem,env(safe-area-inset-bottom))] ${
          shouldHideBar ? "translate-y-full pointer-events-none" : "translate-y-0"
        }`}
      >
        <div className="grid grid-cols-5 items-stretch max-w-lg mx-auto px-1 pt-1">
          {primaryTabs.map((item) => {
            const Icon = item.icon;
            const active = currentTab === item.id;
            const hasBadge = typeof item.badgeCount === "number" && item.badgeCount > 0;

            return (
              <button
                key={item.id}
                type="button"
                data-tutorial={`mobile-nav-${item.id}`}
                onClick={() => handleNavigate(item.id)}
                className="relative flex flex-col items-center justify-center py-1.5 min-h-[52px] rounded-xl transition-all active:scale-95"
              >
                {/* Indicador superior dourado quando ativo */}
                <span
                  className={`absolute top-0 w-7 h-[2.5px] rounded-full transition-all ${
                    active ? "bg-[#C7A03A] opacity-100" : "opacity-0"
                  }`}
                />

                <div
                  className={`relative p-1.5 rounded-xl transition-colors ${
                    active
                      ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
                      : "text-[#736455]"
                  }`}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.3 : 2} />

                  {hasBadge && (
                    <span className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#C7A03A] text-[#1D3D3C] text-[9px] font-black flex items-center justify-center ring-2 ring-white">
                      {item.badgeCount! > 99 ? "99+" : item.badgeCount}
                    </span>
                  )}
                </div>

                <span
                  className={`text-[10px] mt-0.5 tracking-tight truncate max-w-[64px] ${
                    active ? "font-extrabold text-[#1D3D3C]" : "font-medium text-[#736455]"
                  }`}
                >
                  {item.label}
                </span>
              </button>
            );
          })}

          {/* Botão 5: Mais (abre Bottom Sheet com todas as demais páginas) */}
          <button
            type="button"
            data-tutorial="mobile-nav-more"
            onClick={() => setIsMoreOpen(true)}
            className="relative flex flex-col items-center justify-center py-1.5 min-h-[52px] rounded-xl transition-all active:scale-95"
          >
            <span
              className={`absolute top-0 w-7 h-[2.5px] rounded-full transition-all ${
                isMoreTabActive ? "bg-[#C7A03A] opacity-100" : "opacity-0"
              }`}
            />

            <div
              className={`relative p-1.5 rounded-xl transition-colors ${
                isMoreTabActive
                  ? "bg-[#1D3D3C] text-[#D9B85F] shadow-xs"
                  : "text-[#736455]"
              }`}
            >
              <Menu className="w-[18px] h-[18px]" strokeWidth={isMoreTabActive ? 2.3 : 2} />
            </div>

            <span
              className={`text-[10px] mt-0.5 tracking-tight ${
                isMoreTabActive ? "font-extrabold text-[#1D3D3C]" : "font-medium text-[#736455]"
              }`}
            >
              Mais
            </span>
          </button>
        </div>
      </nav>

      {/* BOTTOM SHEET "MAIS" (ESTILO APP NATIVO) */}
      {isMoreOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/55 backdrop-blur-xs animate-fade-in"
          onClick={() => setIsMoreOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-[#FCF5EB] rounded-t-[28px] border-t border-x border-[#D8D0BD] shadow-2xl max-h-[86vh] flex flex-col overflow-hidden pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            {/* Handle + Cabeçalho */}
            <div className="pt-2.5 pb-3 px-5 border-b border-[#D8D0BD]/70 bg-white/80 shrink-0">
              <div className="w-11 h-1.5 bg-[#D8D0BD] rounded-full mx-auto mb-3" />
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-[#1D3D3C] border border-[#C7A03A]/50 flex items-center justify-center p-2 shrink-0">
                    <img
                      src="/brand/logo/simbolo-dourado.svg"
                      alt=""
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#1D3D3C] truncate">
                      {userName || "Gleicy Ronha"}
                    </p>
                    <p className="text-[11px] text-[#736455] truncate">
                      {role === "super_admin"
                        ? "Super Admin SaaS"
                        : role === "salon_owner"
                          ? "Dona do Salão"
                          : "Especialista"}{" "}
                      • {userSpecialty || "Espaço da Beleza"}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setIsMoreOpen(false)}
                  className="w-9 h-9 rounded-full bg-[#FAF7F2] border border-[#D8D0BD] flex items-center justify-center text-[#736455]"
                  aria-label="Fechar menu Mais"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Corpo rolável */}
            <div className="overflow-y-auto p-4 space-y-5">
              {/* Status rápido WhatsApp + Ação */}
              <div className="p-3.5 rounded-2xl bg-white border border-[#D8D0BD] flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setIsMoreOpen(false);
                    onOpenWhatsAppSettings();
                  }}
                  className="flex items-center gap-2.5 text-left min-w-0 flex-1"
                >
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                      waState === "open"
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : waState === "connecting"
                          ? "bg-amber-50 text-amber-700 border border-amber-200"
                          : "bg-stone-100 text-stone-500 border border-stone-200"
                    }`}
                  >
                    <MessageCircle className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#1D3D3C]">
                      {waState === "open"
                        ? "WhatsApp & Bot Ativos"
                        : waState === "connecting"
                          ? "WhatsApp Pareando..."
                          : "WhatsApp Desconectado"}
                    </p>
                    <p className="text-[11px] text-[#736455] truncate">
                      Toque para gerenciar bot e conversas
                    </p>
                  </div>
                </button>

                {waState === "open" && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsMoreOpen(false);
                      onOpenDisconnectModal();
                    }}
                    className="p-2 rounded-xl bg-red-50 border border-red-200 text-red-600 shrink-0"
                    title="Remover Sincronização WhatsApp"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Grid de todas as páginas secundárias */}
              <div className="space-y-2">
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-[#80611F] px-1 block">
                  Módulos do Salão
                </span>
                <div className="grid grid-cols-2 gap-2.5">
                  {secondaryItems.map((item) => {
                    const Icon = item.icon;
                    const active = currentTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNavigate(item.id)}
                        className={`p-3.5 rounded-2xl border text-left transition-all active:scale-[0.98] flex flex-col gap-2 ${
                          active
                            ? "bg-[#1D3D3C] border-[#C7A03A] text-white shadow-sm"
                            : "bg-white border-[#D8D0BD] text-[#1D3D3C] hover:border-[#C7A03A]/60"
                        }`}
                      >
                        <div
                          className={`w-8 h-8 rounded-xl flex items-center justify-center ${
                            active
                              ? "bg-white/10 text-[#D9B85F]"
                              : "bg-[#FCF9F0] text-[#80611F] border border-[#C7A03A]/30"
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold leading-tight">{item.label}</p>
                          <p
                            className={`text-[10px] mt-0.5 leading-tight ${
                              active ? "text-[#F0EFE3]/80" : "text-[#736455]"
                            }`}
                          >
                            {item.desc}
                          </p>
                        </div>
                      </button>
                    );
                  })}

                  {role === "super_admin" && (
                    <Link
                      href="/saas-admin"
                      onClick={() => setIsMoreOpen(false)}
                      className="p-3.5 rounded-2xl border border-[#C7A03A]/50 bg-[#1D3D3C] text-white text-left flex flex-col gap-2"
                    >
                      <div className="w-8 h-8 rounded-xl bg-white/10 text-[#D9B85F] flex items-center justify-center">
                        <ShieldCheck className="w-4 h-4" />
                      </div>
                      <div>
                        <p className="text-xs font-bold leading-tight flex items-center gap-1">
                          <span>Painel SaaS</span>
                          <ExternalLink className="w-3 h-3 text-[#D9B85F]" />
                        </p>
                        <p className="text-[10px] text-[#F0EFE3]/80 mt-0.5">
                          Controle Master &amp; IA
                        </p>
                      </div>
                    </Link>
                  )}
                </div>
              </div>

              {/* Ações secundárias (Novidades, Tutorial, Sair) */}
              <div className="space-y-2 pt-1 border-t border-[#D8D0BD]/70">
                <div className="grid grid-cols-2 gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsMoreOpen(false);
                      onOpenUpdateNews();
                    }}
                    className="p-3 rounded-2xl bg-gradient-to-r from-[#1D3D3C] to-[#254d4c] text-white text-xs font-bold flex items-center justify-center gap-2 border border-[#C7A03A]/50"
                  >
                    <Sparkles className="w-4 h-4 text-[#F0C961]" />
                    <span>Novidades</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsMoreOpen(false);
                      onOpenTutorial();
                    }}
                    className="p-3 rounded-2xl bg-[#FCF9F0] border border-[#C7A03A]/50 text-[#80611F] text-xs font-bold flex items-center justify-center gap-2"
                  >
                    <GraduationCap className="w-4 h-4 text-[#C7A03A]" />
                    <span>Tutorial &amp; Guia</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setIsMoreOpen(false);
                    onSignOut();
                  }}
                  className="w-full p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sair da Conta</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
