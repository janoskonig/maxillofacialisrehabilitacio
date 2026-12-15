'use client';

import { ReactNode, useState, useEffect, useLayoutEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { ChatCookieConsent } from '@/components/CookieConsent';
import { Logo } from '@/components/Logo';
import { LogOut, LayoutDashboard, Calendar, FileText, User, MessageCircle, ClipboardList, AlertTriangle } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { PortalBottomNav } from './PortalBottomNav';
import { useChatViewport } from '@/hooks/useKeyboardInset';
import { SkipLink } from '@/components/layout/SkipLink';
import {
  applyPortalScaleToHtml,
  clearPortalScaleFromHtml,
  isPortalDisplayScale,
  NEXT_PORTAL_SCALE,
  PORTAL_SCALE_EVENT,
  PORTAL_SCALE_LABELS,
  PORTAL_SCALE_STORAGE_KEY,
  setPortalScale,
  type PortalDisplayScale,
} from '@/lib/portal-display-scale';

interface PortalLayoutProps {
  children: ReactNode;
  // Pass through information already loaded by the current page.
  patientName?: string | null;
  ohipPending?: boolean;
}

export function PortalLayout({ children, patientName: suppliedName, ohipPending: suppliedPending }: PortalLayoutProps) {
  const router = useRouter();
  const pathname = usePathname();
  const chatViewport = pathname === '/patient-portal/messages';
  const viewportRef = useChatViewport(chatViewport);
  const { showToast } = useToast();
  const [fetchedName, setPatientName] = useState<string | null>(null);
  const [fetchedPending, setOhipPending] = useState(false);
  const needsName = suppliedName === undefined;
  const needsOhip = suppliedPending === undefined;
  const patientName = needsName ? fetchedName : suppliedName;
  const ohipPending = suppliedPending ?? fetchedPending;
  const [displayScale, setDisplayScale] = useState<PortalDisplayScale>('normal');
  const [consent, setConsent] = useState<{
    needsAction: boolean;
    needsNoticeAck: boolean;
    needsResearch: boolean;
  } | null>(null);

  // Kényelmi mód: localStorage cache azonnal (villanásmentes), majd szerver-szinkron.
  useLayoutEffect(() => {
    try {
      const cached = window.localStorage.getItem(PORTAL_SCALE_STORAGE_KEY);
      if (isPortalDisplayScale(cached)) {
        setDisplayScale(cached);
        applyPortalScaleToHtml(cached);
      }
    } catch {
      // localStorage tiltva (pl. privát mód) — marad a normál fokozat.
    }
    return () => clearPortalScaleFromHtml();
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    fetch('/api/patient-portal/display-scale', { credentials: 'include', signal: ac.signal })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        if (data && isPortalDisplayScale(data.scale)) {
          setDisplayScale(data.scale);
          applyPortalScaleToHtml(data.scale);
          try {
            window.localStorage.setItem(PORTAL_SCALE_STORAGE_KEY, data.scale);
          } catch {}
        }
      })
      .catch(() => {});
    return () => ac.abort();
  }, []);

  // Ha máshol (pl. Profil-kártya) váltanak fokozatot, a fejléc gomb is kövesse.
  useEffect(() => {
    const onScaleChange = (e: Event) => {
      const detail = (e as CustomEvent<PortalDisplayScale>).detail;
      if (isPortalDisplayScale(detail)) setDisplayScale(detail);
    };
    window.addEventListener(PORTAL_SCALE_EVENT, onScaleChange);
    return () => window.removeEventListener(PORTAL_SCALE_EVENT, onScaleChange);
  }, []);

  const changeDisplayScale = (next: PortalDisplayScale) => {
    setDisplayScale(next);
    setPortalScale(next);
  };

  useEffect(() => {
    const ac = new AbortController();

    const fetchPatientInfo = async () => {
      try {
        const response = await fetch('/api/patient-portal/patient', {
          credentials: 'include',
          signal: ac.signal,
        });
        if (!response.ok || ac.signal.aborted) return;
        const data = await response.json();
        if (!ac.signal.aborted) {
          setPatientName(data.patient?.nev || null);
        }
      } catch (error) {
        if ((error as Error).name === 'AbortError') return;
        console.error('Error fetching patient info:', error);
      }
    };

    let ohipVersion = 0;
    const checkOhipStatus = async () => {
      const version = ++ohipVersion;
      try {
        const [ohipRes, stagesRes] = await Promise.all([
          fetch('/api/patient-portal/ohip14', { credentials: 'include', signal: ac.signal }),
          fetch('/api/patient-portal/stages/current', { credentials: 'include', signal: ac.signal }),
        ]);
        if (ac.signal.aborted || !ohipRes.ok || !stagesRes.ok) return;
        const ohipData = await ohipRes.json();
        const stagesData = await stagesRes.json();
        if (ac.signal.aborted) return;
        const cs = stagesData.currentStage;
        const stageCode = cs?.stageCode ?? null;
        const dd = cs?.deliveryDate ? new Date(cs.deliveryDate) : null;
        const completedTps = (ohipData.responses || []).map((r: { timepoint: string }) => r.timepoint);

        const { getTimepointAvailability } = await import('@/lib/ohip14-timepoint-stage');
        const { ohip14TimepointOptions } = await import('@/lib/types');
        const pending = !!cs?.episodeId && ohip14TimepointOptions.some((tp) => {
          const avail = getTimepointAvailability(tp.value, stageCode, dd);
          return avail.allowed && !completedTps.includes(tp.value);
        });
        if (!ac.signal.aborted && version === ohipVersion) setOhipPending(pending);
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    };

    const checkConsentStatus = async () => {
      try {
        const res = await fetch('/api/patient-portal/consent-status', {
          credentials: 'include',
          signal: ac.signal,
        });
        if (ac.signal.aborted || !res.ok) return;
        const data = await res.json();
        if (!ac.signal.aborted) {
          setConsent({
            needsAction: data.needsAction === true,
            needsNoticeAck: data.needsNoticeAck === true,
            needsResearch: data.needsResearch === true,
          });
        }
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    };

    if (needsName) void fetchPatientInfo();
    if (needsOhip) {
      void checkOhipStatus();
      window.addEventListener('portal-ohip-saved', checkOhipStatus);
    }
    void checkConsentStatus();
    return () => {
      window.removeEventListener('portal-ohip-saved', checkOhipStatus);
      ac.abort();
    };
  }, [needsName, needsOhip]);

  const handleLogout = async () => {
    window.dispatchEvent(new Event('chat-logout'));
    try {
      const response = await fetch('/api/patient-portal/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
      
      if (response.ok) {
        showToast('Sikeresen kijelentkezett', 'success');
        router.push('/patient-portal');
      }
    } catch (error) {
      console.error('Error logging out:', error);
      // Still redirect even if logout fails
      router.push('/patient-portal');
    }
  };

  return (
    <div
      ref={viewportRef}
      className={`bg-gray-50 dark:bg-gray-950 ${chatViewport ? 'chat-viewport flex flex-col' : 'min-h-screen'}`}
    >
      <SkipLink />
      {/* Header */}
      <header className="bg-white dark:bg-gray-900 shadow-sm border-b sticky top-0 z-30 max-sm:mobile-safe-top">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-8">
          <div className="flex items-center justify-between py-3 sm:py-4">
            <div className="flex items-center gap-2 sm:gap-4 min-w-0 flex-1">
              <div className="flex-shrink-0">
                <Logo width={40} height={46} />
              </div>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg lg:text-xl font-bold text-medical-primary truncate">
                  Páciens portál
                </h1>
                {patientName && (
                  <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 truncate">{patientName}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              {chatViewport && <ChatCookieConsent />}
              <button
                onClick={() => changeDisplayScale(NEXT_PORTAL_SCALE[displayScale])}
                className="btn-secondary flex items-center gap-1.5 text-sm px-3 py-2"
                aria-label={`Betűméret: ${PORTAL_SCALE_LABELS[displayScale]}. Kattintson a következő fokozathoz.`}
                title={`Betűméret: ${PORTAL_SCALE_LABELS[displayScale]}`}
              >
                <span aria-hidden="true" className="font-semibold">
                  Aa
                </span>
                <span className="hidden md:inline text-xs text-gray-500 dark:text-gray-400">
                  {PORTAL_SCALE_LABELS[displayScale]}
                </span>
              </button>
              <button
                onClick={handleLogout}
                className="hidden sm:flex btn-secondary items-center gap-2 text-sm px-3 py-2"
              >
                <LogOut className="w-4 h-4" />
                Kijelentkezés
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Desktop Navigation */}
      <nav className="bg-white dark:bg-gray-900 border-b hidden sm:block">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-8">
          <div className="flex gap-0.5 sm:gap-1 overflow-x-auto scrollbar-hide">
            <a
              href="/patient-portal/dashboard"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/dashboard'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <LayoutDashboard className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline">Áttekintés</span>
              <span className="xs:hidden">Áttek.</span>
            </a>
            <a
              href="/patient-portal/tasks"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/tasks'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Feladataim
            </a>
            <a
              href="/patient-portal/appointments"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/appointments'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <Calendar className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline">Időpontok</span>
              <span className="xs:hidden">Időpont</span>
            </a>
            <a
              href="/patient-portal/documents"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/documents'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <FileText className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Dokumentumok
            </a>
            <a
              href="/patient-portal/ohip14"
              className={`relative flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/ohip14'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline">Kérdőív</span>
              <span className="xs:hidden">Kérdőív</span>
              {ohipPending && (
                <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-white" />
              )}
            </a>
            <a
              href="/patient-portal/messages"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/messages'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <MessageCircle className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline">Üzenetek</span>
              <span className="xs:hidden">Üzenet</span>
            </a>
            <a
              href="/patient-portal/profile"
              className={`flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-2 sm:py-3 text-xs sm:text-sm font-medium whitespace-nowrap border-b-2 transition-colors flex-shrink-0 ${
                pathname === '/patient-portal/profile'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <User className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline">Adataim</span>
              <span className="xs:hidden">Adatok</span>
            </a>
          </div>
        </div>
      </nav>

      {/* Consent obligation banner */}
      {consent?.needsAction && pathname !== '/patient-portal/profile' && (
        <div className="portal-consent-banner bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800">
          <div className="max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <div className="flex items-start gap-2 flex-1 min-w-0">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
              <p className="text-sm text-amber-900 dark:text-amber-200">
                {consent.needsNoticeAck && consent.needsResearch
                  ? 'Kérjük, ismerje meg az adatkezelési tájékoztatót, és nyilatkozzon a kutatási hozzájárulásáról.'
                  : consent.needsNoticeAck
                    ? 'Kérjük, ismerje meg és vegye tudomásul az adatkezelési tájékoztatót.'
                    : 'Kérjük, nyilatkozzon a kutatási hozzájárulásáról.'}
              </p>
            </div>
            <a
              href="/patient-portal/profile"
              className="btn-primary text-sm whitespace-nowrap self-start sm:self-auto"
            >
              Nyilatkozom
            </a>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main
        id="main-content"
        tabIndex={-1}
        className={chatViewport
          ? 'chat-main flex-1 min-h-0 w-full max-w-7xl mx-auto outline-none'
          : 'max-w-7xl mx-auto px-3 sm:px-4 lg:px-8 py-4 sm:py-6 pb-mobile-nav-portal sm:pb-6 outline-none'}
      >
        {children}
      </main>

      <PortalBottomNav ohipPending={ohipPending} />
    </div>
  );
}

