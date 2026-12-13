'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { CalendarDays } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { OutcomeAppointment } from '@/hooks/useAppointmentOutcomes';
import { calendarVisitHref, visitTime } from '@/lib/appointment-navigation';
import { getCurrentUser } from '@/lib/auth';
import { PatientForm } from '@/components/PatientForm';
import { Patient, PatientStageEntry } from '@/lib/types';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { AppShell } from '@/components/layout/AppShell';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientOverviewTab } from '@/components/PatientOverviewTab';
import { PatientCommunicationTab } from '@/components/PatientCommunicationTab';
import { treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import { PatientTabsNav, type PatientProfileTabId } from '@/components/PatientTabsNav';
import { episodeAnamnesisHref } from '@/lib/episode-overview';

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
  adminisztracio: 'adminisztracio',
  documents: 'adminisztracio',
  konzilium: 'kommunikacio',
  uzenet: 'kommunikacio',
  kommunikacio: 'kommunikacio',
  attekintes: 'attekintes',
};

/**
 * A régi „Kezelési terv & időpont" fül tartalma a /patients/[id]/stages hub-ra
 * költözött — az ide mutató deep-linkeket oda irányítjuk át.
 */
const STAGES_REDIRECT_TABS = new Set(['idopont', 'terv_idopont', 'stadiumok', 'aftercare']);
const STAGES_REDIRECT_SECTIONS = new Set(['section-idopont', 'section-stadium']);

/** `#section-X` horgony → melyik fülön él az adott szekció. */
const SECTION_TAB_MAP: Record<string, TabType> = {
  'section-alapadatok': 'torzsadatok',
  'section-szemelyes': 'torzsadatok',
  'section-beutalo': 'anamnezis',
  'section-anamnezis': 'anamnezis',
  'section-betegvizsgalat': 'anamnezis',
  'section-ohip14': 'anamnezis',
  'section-adminisztracio': 'adminisztracio',
};


export default function PatientViewPage() {
  const params = useParams();
  // Switching between two charts must never retain a previous patient's draft or header.
  return <PatientView key={String(params.id)} />;
}

function PatientView() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const patientId = params.id as string;
  const [authorized, setAuthorized] = useState(false);
  const requestedEpisode = searchParams.get('episodeId');
  const appointmentId = searchParams.get('appointmentId');
  type VisitSummary = Pick<OutcomeAppointment, 'id' | 'patientId' | 'startTime' | 'durationMinutes' | 'timePrecision' |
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
  const [userRole, setUserRole] = useState<string | null>(null);
  const [canSeeTasks, setCanSeeTasks] = useState(false);
  const [patientEmail, setPatientEmail] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>('attekintes');
  const [loadedTabs, setLoadedTabs] = useState<Set<TabType>>(new Set<TabType>(['attekintes']));
  const [currentStage, setCurrentStage] = useState<PatientStageEntry | null>(null);

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const user = await getCurrentUser();
        if (!user) {
          router.push('/login');
          return;
        }

        setUserRole(user.role);
        setCanSeeTasks(user.role !== 'technikus' && !!user.intezmeny?.trim());

        try {
          const response = await fetch(`/api/patients/${patientId}`, {
            credentials: 'include',
          });

          if (!response.ok) {
            if (response.status === 403 || response.status === 404) {
              router.push('/patients');
              return;
            }
            throw new Error('Failed to fetch patient');
          }

          const data = await response.json();
          setPatient(data.patient);
          setPatientEmail(data.patient?.email || null);
          setAuthorized(true);

          try {
            const stagesResponse = await fetch(`/api/patients/${patientId}/stages`, {
              credentials: 'include',
            });
            if (stagesResponse.ok) {
              const stagesData = await stagesResponse.json();
              setCurrentStage(stagesData.timeline?.currentStage || null);
            }
          } catch (error) {
            console.error('Error fetching current stage:', error);
          }
        } catch (error) {
          console.error('Error fetching patient:', error);
          router.push('/patients');
          return;
        }
      } catch (error) {
        console.error('Auth check error:', error);
        router.push('/login');
      } finally {
        setLoading(false);
      }
    };

    if (patientId) {
      checkAuth();
    }
  }, [router, patientId]);

  // Deep-link: ?tab=… (régi nevekkel is) + #section-… horgonyból fül kikövetkeztetése.
  useEffect(() => {
    if (!authorized || (appointmentId && !selectedAppointment)) return;
    const tabParam = searchParams.get('tab');
    const hash = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '';

    if (userRole !== 'technikus' && (tabParam === 'epizod' || tabParam === 'kezelesek' || searchParams.get('rebookEpisode'))) {
      if (searchParams.get('rebookEpisode')) {
        const rebook = new URLSearchParams({episodeId: searchParams.get('rebookEpisode')!});
        const step = searchParams.get('rebookStep');
        if (step) rebook.set('rebookStep', step);
        router.replace(`/patients/${patientId}/episodes?${rebook}#kezelesi-alkalmak`);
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
        const target = treatmentWorkspaceHref(patientId, episodeContextId);
        router.replace(tabParam === 'aftercare' ? target + '#gondozas' : target);
      }
      return;
    }

    let resolved: TabType | undefined = tabParam ? LEGACY_TAB_MAP[tabParam] : undefined;
    if (!resolved && hash && SECTION_TAB_MAP[hash]) {
      resolved = SECTION_TAB_MAP[hash];
    }

    if (!resolved) resolved = 'attekintes';
    if (!VALID_TABS.includes(resolved)) return;
    if(resolved==='anamnezis'&&userRole!=='technikus'){
      router.replace(episodeAnamnesisHref(patientId,episodeContextId));
      return;
    }
    setActiveTab(resolved);
    setLoadedTabs((prev) => new Set<TabType>([...Array.from(prev), resolved!]));
  }, [authorized, searchParams, router, patientId, userRole, episodeContextId, treatmentHref, appointmentId, selectedAppointment]);

  // #section-… → görgetés a szekcióhoz a fül betöltése után.
  useEffect(() => {
    if (!authorized || typeof window === 'undefined') return;
    const hash = window.location.hash;
    if (!hash || hash.length < 2) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(hash.slice(1));
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 350);
    return () => clearTimeout(timer);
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
    if (tab === 'anamnezis') { navigate(episodeAnamnesisHref(patientId,episodeContextId)); return; }
    if (tab === activeTab || !await canLeave()) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab',tab);
    params.delete('documentId');
    params.delete('neak');
    router.push(`/patients/${patientId}/view?${params}`, { scroll: false });
    window.scrollTo({ top: 0 });
  }, [activeTab, canLeave, navigate, searchParams, router, patientId, episodeContextId]);

  const isSchedulingRole =
    userRole === 'admin' || userRole === 'beutalo_orvos' || userRole === 'fogpótlástanász';

  if (loading || (authorized && appointmentId && visit.status === 'loading')) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="animate-pulse text-gray-500 dark:text-gray-400">Betöltés...</div>
      </div>
    );
  }

  if (!authorized || !patient) {
    return null;
  }

  if (appointmentId && !selectedAppointment) {
    return <AppShell title="Betegkarton" backTo="/patients">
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

  return (
    <AppShell
      title="Betegkarton"
      backTo="/patients"
      maxWidth="xl"
    >
      {/* Állandó beteg-fejléc — minden fülön */}
      <PatientHeaderBar
        patient={patient}
        currentStage={currentStage}
        canSeeRegistration={userRole !== 'technikus'}
        canSeeNextStep={isSchedulingRole && !selectedAppointment}
        episodeId={episodeContextId}
        onImpersonate={userRole === 'admin' ? handleImpersonate : undefined}
        onEditDetails={() => handleTabChange('torzsadatok')}
        onOpenPlan={isSchedulingRole ? () => navigate(treatmentHref + '#kezelesi-terv') : undefined}
        canAssignDoctor={userRole === 'admin' || userRole === 'fogpótlástanász'}
        onGoToScheduling={
          isSchedulingRole ? () => navigate(treatmentHref) : undefined
        }
      />

      {selectedAppointment && time && (
        <Link href={calendarVisitHref(selectedAppointment)} prefetch={false}
          className="inline-flex min-h-11 items-center gap-2 text-sm text-medical-primary font-semibold hover:underline">
          <CalendarDays size={16} className="shrink-0" />
          <span>Időpont · {new Date(time.start).toLocaleDateString('hu-HU', { timeZone:'Europe/Budapest', month:'short', day:'numeric' })} {time.from}{time.until && ' – ' + time.until}</span>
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

      {/* Fültartalom */}
      <div className="space-y-4 sm:space-y-6">
        {activeTab === 'attekintes' && loadedTabs.has('attekintes') && (
          <PatientOverviewTab
            selectedAppointment={selectedAppointment}
            canSeeTasks={canSeeTasks}
            patient={patient}
            episodeId={episodeContextId}
            onGoToTab={(tab) => handleTabChange(tab as TabType)}
            onGoToScheduling={
              isSchedulingRole ? () => navigate(treatmentHref) : undefined
            }
            canSeeClinical={isSchedulingRole}
            onPatientRefreshed={handleSavePatient}
          />
        )}

        {activeTab === 'torzsadatok' && <h2 className="text-xl font-semibold">Törzsadatok</h2>}
        {activeTab === 'torzsadatok' && loadedTabs.has('torzsadatok') && (
          <PatientForm
            unsavedChangesRef={unsaved}
            patient={patient}
            isViewOnly={userRole === 'technikus'}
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
            patientEmail={patientEmail}
            userRole={userRole}
          />
        )}

        {activeTab === 'adminisztracio' && loadedTabs.has('adminisztracio') && (
          <PatientForm
            unsavedChangesRef={unsaved}
            patient={patient}
            isViewOnly={userRole === 'technikus'}
            onSave={handleSavePatient}
            onPatientRefreshed={handleSavePatient}
            onCancel={handleBack}
            showOnlySections={['adminisztracio']}
            episodeId={episodeContextId} clinicalReviewId={searchParams.get('clinicalReviewId')}
            highlightDocumentId={highlightDocumentId}
          />
        )}
      </div>
    </AppShell>
  );
}
