'use client';

import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { CalendarDays, Pencil, MessageCircle, ArrowLeft, HeartPulse, History } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { OutcomeAppointment } from '@/hooks/useAppointmentOutcomes';
import { calendarVisitHref, visitTime } from '@/lib/appointment-navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import type { Patient, PatientStageEntry } from '@/lib/types';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { AppShell, type BeforeLeave } from '@/components/layout/AppShell';
import { PatientExports } from '@/components/patient-chart/PatientExports';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientOverviewTab } from '@/components/PatientOverviewTab';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { PatientTabsNav, type PatientProfileTabId } from '@/components/PatientTabsNav';
import { isOhip14Timepoint } from '@/lib/types/ohip14';
import { patientPanelHref, type PatientPanel } from '@/lib/patient-navigation';

const PatientEpisodeWorkspace = dynamic(() => import('@/components/episode-overview/PatientEpisodeWorkspace').then(m => m.PatientEpisodeWorkspace), {
  loading: () => <p role="status" className="p-5">Vizsgálat betöltése…</p>,
});
const TreatmentCareWorkspace = dynamic(() => import('@/components/patient-chart/TreatmentCareWorkspace').then(m => m.TreatmentCareWorkspace), {
  loading: () => <p role="status" className="p-5">Gondozási adatok betöltése…</p>,
});
const PatientChartEditor = dynamic(() => import('@/components/patient-chart/PatientChartEditor').then(m => m.PatientChartEditor), {
  loading: () => <p role="status" className="p-5">Szerkesztő betöltése…</p>,
});
const PatientForm = dynamic(() => import('@/components/PatientForm').then(m => m.PatientForm), {
  loading: () => <p role="status" className="py-4">Űrlap betöltése…</p>,
});
const PatientCommunicationTab = dynamic(() => import('@/components/PatientCommunicationTab').then(m => m.PatientCommunicationTab), {
  loading: () => <p role="status" className="py-4">Üzenetek betöltése…</p>,
});

type TabType = PatientProfileTabId;

const panelTabs: Record<PatientPanel, TabType> = {
  overview: 'attekintes', profile: 'torzsadatok', messages: 'kommunikacio',
  documents: 'adminisztracio', exam: 'anamnezis', episodes: 'anamnezis', care: 'anamnezis',
};

const VALID_TABS: TabType[] = [
  'attekintes',
  'torzsadatok',
  'anamnezis',
  'kommunikacio',
  'adminisztracio',
];

/** Régi (linkelt) fülnevek → új fül azonosító. Megőrzi a meglévő deep-linkeket. */
const LEGACY_TAB_MAP: Record<string, TabType> = {
  alapadatok: 'torzsadatok',
  torzsadatok: 'torzsadatok',
  anamnezis: 'anamnezis',
  anamnesis: 'anamnezis',
  beutalo: 'anamnezis',
  betegvizsgalat: 'anamnezis',
  fogazat: 'anamnezis',
  ohip14: 'anamnezis',
  adminisztracio: 'adminisztracio',
  documents: 'adminisztracio',
  konzilium: 'kommunikacio',
  uzenet: 'kommunikacio',
  kommunikacio: 'kommunikacio',
  attekintes: 'attekintes',
};

/**
 * A régi hivatkozások is a kijelölt kezeléshez tartozó felületre visznek.
 */
const STAGES_REDIRECT_TABS = new Set(['idopont', 'terv_idopont', 'stadiumok', 'aftercare']);
const STAGES_REDIRECT_SECTIONS = new Set(['section-idopont', 'section-stadium']);

/** `#section-X` horgony → melyik fülön él az adott szekció. */
const SECTION_TAB_MAP: Record<string, TabType> = {
  'section-alapadatok': 'torzsadatok',
  'section-szemelyes': 'torzsadatok',
  'adatfelulvizsgalat': 'anamnezis',
  'section-beutalo': 'anamnezis',
  'section-anamnezis': 'anamnezis',
  'section-betegvizsgalat': 'anamnezis',
  'section-ohip14': 'anamnezis',
  'section-adminisztracio': 'adminisztracio',
};


export default function PatientViewPage() {
  const params = useParams();
  return <PatientView key={String(params.id)} />;
}

function PatientView() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const patientId = params.id as string;
  const [authenticatedUser, setAuthenticatedUser] = useState<AuthUser | null>(null);
  const authorized = !!authenticatedUser;
  const userRole = authenticatedUser?.role ?? null;
  const isSchedulingRole = userRole === 'admin' || userRole === 'beutalo_orvos' || userRole === 'fogpótlástanász';
  const canEditChart = isSchedulingRole && !authenticatedUser?.restrictedView && !searchParams.get('appointmentId');
  const panelParam = searchParams.get('panel');
  const requestedPanel = panelParam && Object.prototype.hasOwnProperty.call(panelTabs, panelParam)
    ? panelParam as PatientPanel : null;
  const legacyEdit = canEditChart && searchParams.get('edit') === '1';
  const oldTab = searchParams.get('tab');
  const legacyPanel = oldTab === 'anamnezis' ? 'exam' : oldTab === 'adminisztracio' ? 'documents' :
    oldTab === 'kommunikacio' ? 'messages' : 'profile';
  const requestedTool = requestedPanel ?? (legacyEdit ? legacyPanel : null);
  const clinicalAccess = isSchedulingRole && !authenticatedUser?.restrictedView;
  const panel = requestedTool && panelTabs[requestedTool] === 'anamnezis' && !clinicalAccess ? 'overview' : requestedTool;
  const canSeeTasks = userRole !== 'technikus' && !!authenticatedUser?.intezmeny?.trim();
  const requestedEpisode = searchParams.get('episodeId');
  const appointmentId = searchParams.get('appointmentId');
  type VisitSummary = Pick<OutcomeAppointment, 'id' | 'patientId' | 'startTime' | 'previousStartTime' | 'durationMinutes' | 'timePrecision' |
    'phaseLabels' | 'typeLabel' | 'appointmentType' | 'stepLabel' | 'episodeId'>;
  const visit = useRemoteData<{ appointments: VisitSummary[] }>(
    authorized && appointmentId ? '/api/appointments?' + new URLSearchParams({ patientId, appointmentId }) : null,
  );
  const selectedAppointment = visit.data?.appointments?.find(appointment =>
    appointment.id === appointmentId && appointment.patientId === patientId &&
    (!requestedEpisode || appointment.episodeId === requestedEpisode));
  const episodeContextId = appointmentId ? selectedAppointment?.episodeId ?? null : requestedEpisode;
  const treatmentHref = patientPanelHref(patientId,'episodes',{episodeId:episodeContextId,appointmentId});
  const highlightDocumentId = searchParams.get('documentId');
  const [patient, setPatient] = useState<Patient | null>(null);
  const [loading, setLoading] = useState(true);
  const beforeLeave = useRef<BeforeLeave | null>(null);
  const [completenessRevision, setCompletenessRevision] = useState(0);
  const refreshCompleteness = useCallback(() => setCompletenessRevision(value => value + 1), []);
  const [legacyTab, setActiveTab] = useState<TabType>('attekintes');
  const activeTab = panel ? panelTabs[panel] : legacyTab;
  const context = { episodeId: episodeContextId, appointmentId };
  const overviewHref = patientPanelHref(patientId, 'overview', context);
  // A közvetlenül megnyitott fülek előtt ne induljon el az áttekintés összes lekérése.
  const [loadedTabs, setLoadedTabs] = useState<Set<TabType>>(new Set());
  const tabContent = useRef<HTMLDivElement>(null);
  // A stádium csak a fejlécben szerepel. A beteghez való hozzáférés ellenőrzése után kérjük le.
  const stages = useRemoteData<{ timeline?: { currentStage?: PatientStageEntry | null } }>(
    authorized ? `/api/patients/${patientId}/stages` : null,
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const checkAuth = async () => {
      try {
        const user = await getCurrentUser();
        if (signal.aborted) return;
        if (!user) {
          router.push('/login');
          return;
        }

        try {
          const response = await fetch(`/api/patients/${patientId}`, {
            credentials: 'include', signal,
          });

          if (signal.aborted) return;
          if (!response.ok) {
            if (response.status === 403 || response.status === 404) {
              router.push('/patients');
              return;
            }
            throw new Error('Failed to fetch patient');
          }

          const data = await response.json();
          if (signal.aborted) return;
          setPatient(data.patient);
          setAuthenticatedUser(user);
        } catch (error) {
          if (signal.aborted) return;
          console.error('Error fetching patient:', error);
          router.push('/patients');
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        console.error('Auth check error:', error);
        router.push('/login');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    if (patientId) {
      checkAuth();
    }
    return () => controller.abort();
  }, [router, patientId]);

  // Deep-link: ?tab=… (régi nevekkel is) + #section-… horgonyból fül kikövetkeztetése.
  useEffect(() => {
    if (authorized && requestedTool && panelTabs[requestedTool] === 'anamnezis' && !clinicalAccess && isSchedulingRole) {
      const query = new URLSearchParams(searchParams.toString());
      query.delete('panel');
      const path = requestedTool === 'exam' ? 'anamnesis' : requestedTool === 'care' ? 'stages' : 'episodes';
      router.replace('/patients/' + encodeURIComponent(patientId) + '/' + path + '?' + query + window.location.hash);
      return;
    }
    if (!authorized || panel || (appointmentId && !selectedAppointment)) return;
    const tabParam = searchParams.get('tab');
    const hash = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '';

    if (userRole !== 'technikus' && (tabParam === 'epizod' || tabParam === 'kezelesek' || searchParams.get('rebookEpisode'))) {
      if (searchParams.get('rebookEpisode')) {
        const rebook = new URLSearchParams({episodeId: searchParams.get('rebookEpisode')!});
        const step = searchParams.get('rebookStep');
        const phase = searchParams.get('rebookPhase');
        if (phase) rebook.set('workPhaseId', phase);
        else if (step) rebook.set('stepCode', step);
        router.replace(`/patients/${patientId}/planner?${rebook}`);
      } else router.replace(patientPanelHref(patientId,'episodes',{episodeId:episodeContextId,appointmentId}));
      return;
    }
    // A régi terv/időpont fülre mutató linkek a terv-hub oldalra visznek —
    // de csak foglalási jogosultságú szerepnek (a hub oldala technikust
    // visszadobná a főoldalra); nekik a profil alap füle marad.
    if ((tabParam && STAGES_REDIRECT_TABS.has(tabParam)) || STAGES_REDIRECT_SECTIONS.has(hash)) {
      const canOpenHub =
        userRole === 'admin' || userRole === 'beutalo_orvos' || userRole === 'fogpótlástanász';
      if (canOpenHub) {
        if (tabParam === 'aftercare' || tabParam === 'stadiumok' || hash === 'section-stadium') {
          router.replace(patientPanelHref(patientId, 'care', {episodeId:episodeContextId,appointmentId,
            view:tabParam === 'aftercare' ? 'aftercare' : null}, tabParam === 'aftercare' ? 'gondozas' : ''));
        } else {
          const query = new URLSearchParams({ appointments: '1' });
          if (episodeContextId) query.set('episodeId', episodeContextId);
          if (appointmentId) query.set('statusAppointmentId', appointmentId);
          router.replace('/patients/' + encodeURIComponent(patientId) + '/planner?' + query);
        }
        return;
      }
    }

    let resolved: TabType | undefined = tabParam ? LEGACY_TAB_MAP[tabParam] : undefined;
    if (!resolved && hash && SECTION_TAB_MAP[hash]) {
      resolved = SECTION_TAB_MAP[hash];
    }

    if (!resolved) resolved = 'attekintes';
    if (!VALID_TABS.includes(resolved)) return;
    if(resolved==='anamnezis'&&clinicalAccess){
      const reviewId=searchParams.get('clinicalReviewId');
      if (hash === 'section-ohip14' || tabParam === 'ohip14') {
        const tp = searchParams.get('timepoint');
        router.replace(patientPanelHref(patientId, 'exam', {episodeId:episodeContextId,appointmentId,timepoint:isOhip14Timepoint(tp) ? tp : null}, 'section-ohip14'));
      } else {
        router.replace(patientPanelHref(patientId, 'exam', {episodeId:episodeContextId,appointmentId,
          clinicalReviewId:reviewId, newReview:reviewId ? null : '1'}, 'adatfelulvizsgalat'));
      }
      return;
    }
    setActiveTab(resolved);
    setLoadedTabs((prev) => new Set<TabType>([...Array.from(prev), resolved!]));
  }, [authorized, panel, requestedTool, isSchedulingRole, searchParams, router, patientId, clinicalAccess, userRole, episodeContextId, treatmentHref, appointmentId, selectedAppointment]);

  // A hivatkozott űrlap lassú hálózaton is a megfelelő szakasznál nyíljon meg.
  useEffect(() => {
    const root = tabContent.current;
    const id = window.location.hash.slice(1);
    if (!authorized || !root || !id || (!panel && !loadedTabs.has(activeTab))) return;
    const scroll = () => {
      const el = document.getElementById(id);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return !!el;
    };
    if (scroll() || SECTION_TAB_MAP[id] !== activeTab) return;
    const observer = new MutationObserver(() => {
      if (scroll()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [authorized, activeTab, loadedTabs, panel]);

  const handleBack = () => router.push(overviewHref);

  const handleImpersonate = async () => {
    if (!patientId || !await canNavigateAway()) return;
    try {
      const response = await fetch('/api/patient-portal/auth/impersonate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ patientId }),
      });
      if (response.ok) {
        const data = await response.json();
        window.location.href = data.redirectUrl || '/patient-portal/dashboard';
      } else {
        const data = await response.json();
        alert(data.error || 'Hiba történt a bejelentkezéskor');
      }
    } catch (error) {
      console.error('Error impersonating patient:', error);
      alert('Hiba történt a bejelentkezéskor');
    }
  };

  const handleSavePatient = async (savedPatient: Patient) => {
    setPatient(savedPatient);
  };

  const navigate = useCallback(async (href: string) => {
    if (await canNavigateAway()) router.push(href);
  }, [router]);
  const handleTabChange = (tab: TabType) => {
    const next = ({ attekintes: 'overview', torzsadatok: 'profile', anamnezis: 'exam',
      kommunikacio: 'messages', adminisztracio: 'documents' } as const)[tab];
    if (next) void navigate(patientPanelHref(patientId, next, context));
  };

  if (loading || (authorized && appointmentId && visit.status === 'loading')) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="animate-pulse text-gray-500 dark:text-gray-400">Betöltés...</div>
      </div>
    );
  }

  if (!authenticatedUser || !patient) {
    return null;
  }

  if (appointmentId && !selectedAppointment) {
    return <AppShell title="Betegkarton" backTo="/patients" authenticatedUser={authenticatedUser}>
      <section role="alert" className="card space-y-3">
        <h2 className="text-xl font-semibold">{patient.nev}</h2>
        <p>{visit.status === 'error'
          ? 'Az időpontot nem sikerült ellenőrizni.'
          : 'A kiválasztott időpont már nem tartozik ehhez a beteghez vagy kezeléshez.'}</p>
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn-secondary" onClick={visit.retry}>Újrapróbálás</button>
          <Link className="btn-primary" href={`/patients/${patientId}/view`}>Karton megnyitása időpont nélkül</Link>
        </div>
      </section>
    </AppShell>;
  }
  const time = selectedAppointment && visitTime(selectedAppointment);
  const dashboard = activeTab === 'attekintes';
  const loaded = !!panel || loadedTabs.has(activeTab);
  const exam = activeTab === 'anamnezis' && clinicalAccess;
  const profileEditor = canEditChart && (panel === 'profile' || panel === 'documents');
  const navigation = <PatientTabsNav
    patientId={patientId} activeTab={activeTab} episodeId={episodeContextId}
    appointmentId={appointmentId} onNavigate={navigate} showStadiumok={isSchedulingRole}
    className={dashboard ? '' : 'mb-4'} />;
  const openScheduling = isSchedulingRole ? (episodeId?: string, workPhaseId?: string | null) => {
    if (patient.halalDatum) return navigate(treatmentHref);
    return navigate(treatmentPlannerHref(patientId, episodeId || episodeContextId, workPhaseId));
  } : undefined;

  const focusChart = dashboard && loaded && isSchedulingRole && !authenticatedUser.restrictedView && !selectedAppointment;
  const controls = (
    <>
      {/* Állandó beteg-fejléc — minden fülön */}
      <PatientHeaderBar
        patient={patient}
        currentStage={stages.data?.timeline?.currentStage ?? null}
        canSeeRegistration={userRole !== 'technikus'}
        dashboard={dashboard}
        canSeeNextStep={false}
        completenessRevision={completenessRevision}
        episodeId={episodeContextId}
        onImpersonate={userRole === 'admin' ? handleImpersonate : undefined}
        canAssignDoctor={!authenticatedUser.restrictedView && (userRole === 'admin' || userRole === 'fogpótlástanász')}
        onGoToScheduling={openScheduling}
      />

      {selectedAppointment && time && (
        <Link href={calendarVisitHref(selectedAppointment)} prefetch={false}
          className="group inline-flex min-h-11 items-center gap-2 text-sm text-medical-primary font-semibold">
          <CalendarDays size={16} className="shrink-0" />
          <span>
            {selectedAppointment.timePrecision !== 'day' && (
              <PreviousAppointmentTime previousStartTime={selectedAppointment.previousStartTime} startTime={selectedAppointment.startTime} />
            )}
            <span className="group-hover:underline">Időpont · {new Date(time.start).toLocaleDateString('hu-HU', { timeZone:'Europe/Budapest', month:'short', day:'numeric' })} {time.from}{time.until && ' – ' + time.until}</span>
          </span>
        </Link>
      )}

    </>
  );

  return (
    <AppShell
      title="Betegkarton"
      beforeLeaveRef={beforeLeave}
      authenticatedUser={authenticatedUser}
      backTo={dashboard ? '/patients' : overviewHref}
      maxWidth={focusChart ? "full" : "xl"}
      focusChart={focusChart}
      actions={dashboard && canEditChart ? <button type="button" className="btn-secondary inline-flex items-center gap-2"
        onClick={() => handleTabChange('torzsadatok')}>
        <Pencil size={16} aria-hidden /> Szerkesztés
      </button> : undefined}
    >
      {!focusChart && <>{controls}{navigation}</>}
      <div ref={tabContent} className="space-y-4 sm:space-y-6">
        {dashboard && loaded && (
          <PatientOverviewTab
            boardControls={focusChart ? controls : undefined}
            boardNavigation={focusChart ? navigation : undefined}
            selectedAppointment={selectedAppointment}
            canSeeTasks={canSeeTasks}
            patient={patient}
            episodeId={episodeContextId}
            onGoToTab={(tab) => handleTabChange(tab as TabType)}
            onGoToScheduling={openScheduling}
            canSeeClinical={isSchedulingRole && !authenticatedUser.restrictedView}
            onPatientRefreshed={handleSavePatient}
          />
        )}

        {activeTab === 'torzsadatok' && loaded && <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold">{profileEditor ? 'Alapadatok szerkesztése' : 'Törzsadatok'}</h2>
          <div className="flex flex-wrap items-center gap-3">
            <Link href={patientPanelHref(patientId,'messages',context)} prefetch={false} className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-medical-primary">
              <MessageCircle size={16}/> Üzenetek
            </Link>
            <Link href={overviewHref} prefetch={false} className="btn-secondary inline-flex items-center gap-2"><ArrowLeft size={16}/> Vissza a kartonhoz</Link>
          </div>
        </div>}
        {profileEditor && <PatientChartEditor patientId={patientId} patient={patient} user={authenticatedUser}
          episodeId={episodeContextId} onPatientChange={handleSavePatient} documents={panel === 'documents'}
          onCompletenessChange={refreshCompleteness} beforeLeaveRef={beforeLeave} />}
        {!profileEditor && activeTab === 'torzsadatok' && loaded && (
          <PatientForm
            patient={patient}
            isViewOnly={userRole === 'technikus' || !!authenticatedUser.restrictedView}
            beforeLeaveRef={beforeLeave}
            onCompletenessChange={refreshCompleteness}
            onSave={handleSavePatient}
            onPatientRefreshed={handleSavePatient}
            onCancel={handleBack}
            showOnlySections={['alapadatok', 'szemelyes']}
          />
        )}

        {exam && panel && <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-medical-primary">
            {panel !== 'exam' && <Link prefetch={false} href={patientPanelHref(patientId, 'exam', context)}
              className="inline-flex min-h-11 items-center gap-2"><ArrowLeft size={16}/> Vissza a vizsgálathoz</Link>}
            {panel !== 'episodes' && <Link prefetch={false} href={patientPanelHref(patientId, 'episodes', context)}
              className="inline-flex min-h-11 items-center gap-2"><History size={16}/> Epizódok</Link>}
            {panel !== 'care' && <Link prefetch={false} href={patientPanelHref(patientId, 'care', context)}
              className="inline-flex min-h-11 items-center gap-2"><HeartPulse size={16}/> Fogpótlások és gondozás</Link>}
          </div>
          {panel === 'care' ?
            <TreatmentCareWorkspace key={searchParams.toString()} embedded patient={patient} user={authenticatedUser}/> :
            <PatientEpisodeWorkspace key={searchParams.toString()} patientId={patientId}
              embedded patient={patient} user={authenticatedUser}
              initialEpisodeId={episodeContextId || undefined} initialAppointmentId={appointmentId || undefined}
              section={panel === 'episodes' ? 'episode' : 'anamnesis'}
              initiallyEditing={panel === 'episodes' && searchParams.get('editPlan') === '1'}
              initiallyCreating={searchParams.get('new') === '1'} />}
        </>}
        {activeTab === 'kommunikacio' && loaded && patient?.id && (<>
          <Link href={overviewHref} prefetch={false} className="inline-flex min-h-11 items-center gap-2 font-semibold text-medical-primary">
            <ArrowLeft size={16}/> Vissza a kartonhoz
          </Link>
          <PatientCommunicationTab
            patientId={patient.id}
            patientName={patient.nev || null}
            patientEmail={patient.email || null}
            userRole={userRole}
          />
        </>)}

        {!profileEditor && activeTab === 'adminisztracio' && loaded && (
          <PatientForm
            patient={patient}
            isViewOnly={userRole === 'technikus' || !!authenticatedUser.restrictedView}
            beforeLeaveRef={beforeLeave}
            onCompletenessChange={refreshCompleteness}
            onSave={handleSavePatient}
            onPatientRefreshed={handleSavePatient}
            onCancel={handleBack}
            showOnlySections={['adminisztracio']}
            episodeId={episodeContextId} clinicalReviewId={searchParams.get('clinicalReviewId')}
            highlightDocumentId={highlightDocumentId}
          />
        )}
      </div>
      {dashboard && isSchedulingRole && !authenticatedUser.restrictedView &&
        <div className={focusChart ? "px-5 py-3" : "mt-4"}><PatientExports patientId={patientId}/></div>}
    </AppShell>
  );
}
