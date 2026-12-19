'use client';

import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { CalendarDays, Pencil } from 'lucide-react';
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
import { treatmentPlannerHref, treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import { PatientTabsNav, type PatientProfileTabId } from '@/components/PatientTabsNav';
import { isOhip14Timepoint } from '@/lib/types/ohip14';
import { episodeAnamnesisHref, episodeOhipHref, episodeOverviewHref, newReviewHref } from '@/lib/episode-overview';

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
  const mode = useSearchParams().get('edit') === '1' ? 'edit' : 'view';
  // Re-read the patient when returning from edits or switching charts, never between form fields.
  return <PatientView key={String(params.id) + ':' + mode} />;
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
  const editing = canEditChart && searchParams.get('edit') === '1';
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
  const treatmentQuery = new URLSearchParams();
  if (episodeContextId) treatmentQuery.set('episodeId', episodeContextId);
  if (appointmentId) treatmentQuery.set('appointmentId', appointmentId);
  const treatmentHref = `/patients/${patientId}/episodes${treatmentQuery.size ? '?' + treatmentQuery : ''}`;
  const unsaved = useRef<(() => boolean) | null>(null);
  const canLeave = useCallback(async () => !unsaved.current?.() || await canNavigateAway(), []);
  const highlightDocumentId = searchParams.get('documentId');
  const [patient, setPatient] = useState<Patient | null>(null);
  const [loading, setLoading] = useState(true);
  const beforeLeave = useRef<BeforeLeave | null>(null);
  const [completenessRevision, setCompletenessRevision] = useState(0);
  const refreshCompleteness = useCallback(() => setCompletenessRevision(value => value + 1), []);
  const [activeTab, setActiveTab] = useState<TabType>('attekintes');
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
    if (!authorized || editing || (appointmentId && !selectedAppointment)) return;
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
      } else router.replace(treatmentHref);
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
          const target = treatmentWorkspaceHref(patientId, episodeContextId);
          router.replace(tabParam === 'aftercare' ? target + '#gondozas' : target);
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
    if(resolved==='anamnezis'&&userRole!=='technikus'){
      const reviewId=searchParams.get('clinicalReviewId');
      if (hash === 'section-ohip14' || tabParam === 'ohip14') {
        const tp = searchParams.get('timepoint');
        router.replace(episodeOhipHref(patientId, episodeContextId, isOhip14Timepoint(tp) ? tp : undefined));
      } else {
        router.replace(reviewId ? episodeAnamnesisHref(patientId,episodeContextId,reviewId)
          : newReviewHref(patientId,episodeContextId,appointmentId));
      }
      return;
    }
    setActiveTab(resolved);
    setLoadedTabs((prev) => new Set<TabType>([...Array.from(prev), resolved!]));
  }, [authorized, editing, searchParams, router, patientId, userRole, episodeContextId, treatmentHref, appointmentId, selectedAppointment]);

  // A hivatkozott űrlap lassú hálózaton is a megfelelő szakasznál nyíljon meg.
  useEffect(() => {
    const root = tabContent.current;
    const id = window.location.hash.slice(1);
    if (!authorized || !root || !id || !loadedTabs.has(activeTab)) return;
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
  }, [authorized, activeTab, loadedTabs]);

  const handleBack = () => router.back();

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
    if (await canLeave()) router.push(href);
  }, [router, canLeave]);
  const handleTabChange = useCallback(async (tab: TabType) => {
    if (tab === 'anamnezis') { navigate(newReviewHref(patientId,episodeContextId,appointmentId)); return; }
    if (tab === activeTab || !await canLeave()) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab',tab);
    params.delete('documentId');
    params.delete('neak');
    router.push(`/patients/${patientId}/view?${params}`, { scroll: false });
    window.scrollTo({ top: 0 });
  }, [activeTab, canLeave, navigate, searchParams, router, patientId, episodeContextId, appointmentId]);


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

  if (editing && patient.id === patientId) {
    return <PatientChartEditor patientId={patientId} patient={patient} user={authenticatedUser}
      episodeId={episodeContextId} onPatientChange={handleSavePatient} />;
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
  const canPlan = isSchedulingRole && !patient.halalDatum && !selectedAppointment;
  const openScheduling = isSchedulingRole ? (episodeId?: string, workPhaseId?: string | null) => {
    if (patient.halalDatum) return navigate(treatmentHref);
    return navigate(treatmentPlannerHref(patientId, episodeId || episodeContextId, workPhaseId));
  } : undefined;

  const focusChart = dashboard && loadedTabs.has('attekintes') && isSchedulingRole && !authenticatedUser.restrictedView && !selectedAppointment;
  const editParams = new URLSearchParams({ edit: '1', tab: 'torzsadatok' });
  if (episodeContextId) editParams.set('episodeId', episodeContextId);
  const controls = (
    <>
      {/* Állandó beteg-fejléc — minden fülön */}
      <PatientHeaderBar
        patient={patient}
        currentStage={stages.data?.timeline?.currentStage ?? null}
        canSeeRegistration={userRole !== 'technikus'}
        dashboard={dashboard}
        canSeeNextStep={canPlan && !dashboard}
        completenessRevision={completenessRevision}
        episodeId={episodeContextId}
        onImpersonate={userRole === 'admin' ? handleImpersonate : undefined}
        onEditDetails={userRole === 'technikus' && activeTab === 'attekintes' ? undefined : () => handleTabChange('torzsadatok')}
        onOpenPlan={isSchedulingRole ? () => navigate(episodeOverviewHref(patientId, episodeContextId, 'plan')) : undefined}
        canAssignDoctor={!authenticatedUser.restrictedView && (userRole === 'admin' || userRole === 'fogpótlástanász')}
        onGoToScheduling={openScheduling}
      />

      {!dashboard && isSchedulingRole && !authenticatedUser?.restrictedView && <PatientExports patientId={patientId} />}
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

      {/* Fülek — közös fülsor a terv-hub oldallal (a „Kezelési terv & időpont" fül oda navigál) */}
      <PatientTabsNav
        patientId={patientId}
        activeTab={activeTab}
        episodeId={episodeContextId}
        appointmentId={appointmentId}
        onNavigate={navigate}
        onTabChange={handleTabChange}
        showStadiumok={isSchedulingRole}
      />
    </>
  );

  return (
    <AppShell
      title="Betegkarton"
      beforeLeaveRef={beforeLeave}
      authenticatedUser={authenticatedUser}
      backTo="/patients"
      maxWidth={focusChart ? "full" : "xl"}
      focusChart={focusChart}
      actions={<>
        {dashboard && canEditChart && <button type="button" className="btn-secondary inline-flex items-center gap-2"
          onClick={() => navigate('/patients/' + encodeURIComponent(patientId) + '/view?' + editParams)}>
          <Pencil size={16} aria-hidden /> Szerkesztés
        </button>}
        {canPlan && <button type="button" className="btn-primary inline-flex items-center gap-2"
        aria-label="Kezeléstervező" onClick={() => navigate(treatmentPlannerHref(patientId, episodeContextId))}>
        <CalendarDays className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Kezeléstervező</span>
        </button>}
      </>}
    >
      {!focusChart && controls}
      {/* Fültartalom */}
      <div ref={tabContent} className="space-y-4 sm:space-y-6">
        {activeTab === 'attekintes' && loadedTabs.has('attekintes') && (
          <PatientOverviewTab
            boardControls={focusChart ? controls : undefined}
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

        {activeTab === 'torzsadatok' && <h2 className="text-xl font-semibold">Törzsadatok</h2>}
        {activeTab === 'torzsadatok' && loadedTabs.has('torzsadatok') && (
          <PatientForm
            unsavedChangesRef={unsaved}
            patient={patient}
            isViewOnly={userRole === 'technikus'}
            beforeLeaveRef={beforeLeave}
            onCompletenessChange={refreshCompleteness}
            onSave={handleSavePatient}
            onPatientRefreshed={handleSavePatient}
            onCancel={handleBack}
            showOnlySections={['alapadatok', 'szemelyes']}
          />
        )}

        {activeTab === 'anamnezis' && loadedTabs.has('anamnezis') && (
          <a className="text-sm underline" href={episodeAnamnesisHref(patientId,episodeContextId)}>A vizsgálat és a műtéti előzmények megnyitása</a>
        )}

        {activeTab === 'kommunikacio' && loadedTabs.has('kommunikacio') && patient?.id && (
          <PatientCommunicationTab
            patientId={patient.id}
            patientName={patient.nev || null}
            patientEmail={patient.email || null}
            userRole={userRole}
          />
        )}

        {activeTab === 'adminisztracio' && loadedTabs.has('adminisztracio') && (
          <PatientForm
            unsavedChangesRef={unsaved}
            patient={patient}
            isViewOnly={userRole === 'technikus'}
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
