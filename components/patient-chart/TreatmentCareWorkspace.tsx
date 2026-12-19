'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { Patient } from '@/lib/types';
import type { AftercareWorkspace } from '@/lib/aftercare/model';
import { treatmentPlannerHref, treatmentWorkspacePhase } from '@/lib/treatment-workspace';
import { stageDisplay } from '@/components/TreatmentPlanGantt/stage-display';
import { useTimelineData } from '@/components/TreatmentPlanGantt/useTimelineData';
import type { TimelineStep } from '@/components/TreatmentPlanGantt/types';
import { PatientTreatmentJourney } from '@/components/PatientTreatmentJourney';
import { PatientAftercare } from '@/components/aftercare/PatientAftercare';
import { ProsthesisLifecycle } from '@/components/prosthesis-lifecycle/ProsthesisLifecycle';
import type { PatientEpisode, PatientStageEntry, StageEventEntry } from '@/lib/types';
import Link from 'next/link';
import { BarChart3, CalendarClock, ChevronDown, HeartPulse, Plus } from 'lucide-react';
import { ToothIcon } from '@/components/icons/ToothIcon';
import { AppShell } from '@/components/layout/AppShell';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { canPlanDevices, plannerTarget } from '@/lib/prosthesis-lifecycle/flow';
import { FlowAppointments } from '@/components/treatment-flow/FlowAppointments';
import { PatientStageSelector } from '@/components/PatientStageSelector';
import { PatientStageStepper } from '@/components/PatientStageStepper';
import { PatientCareTimeline } from '@/components/PatientCareTimeline';
import { PatientQuickTaskBlock } from '@/components/PatientQuickTaskBlock';
import { resolveTreatment, episodeOverviewHref, episodeAnamnesisHref } from '@/lib/episode-overview';
import { EpisodeRecallPanel } from '@/components/EpisodeRecallPanel';
import { EpisodeObstaclesPanel } from '@/components/EpisodeObstaclesPanel';
import { patientPanelHref } from '@/lib/patient-navigation';
import { canNavigateAway, useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { useToast } from '@/contexts/ToastContext';

function WorkspaceSection({ id, title, open, onToggle, children }: {
  id?: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return <section id={id} className="scroll-mt-24 rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
    <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50">
      {title}<ChevronDown className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
    {open && <div className="border-t border-gray-100 p-3 sm:p-4 dark:border-gray-800">{children}</div>}
  </section>;
}

interface Props {
  embedded?: boolean;
  patient?: Patient;
  user?: AuthUser;
}

const canViewCare = (user: AuthUser) => ['admin', 'beutalo_orvos', 'fogpótlástanász'].includes(user.role);

export function TreatmentCareWorkspace(props: Props) {
  const { id } = useParams<{id: string}>();
  if (props.embedded && (!props.user || !canViewCare(props.user) || props.user.restrictedView || props.patient?.id !== id)) {
    return <p role="alert" className="card">A gondozási adatok ezen a kartonon nem érhetők el.</p>;
  }
  return <CareWorkspace key={id} {...props} patientId={id}/>;
}

function CareWorkspace({embedded = false, patient: chartPatient, user: chartUser, patientId}: Props & {patientId:string}) {
  const router = useRouter();
  const workspaceQuery=useSearchParams().toString();
  const { showToast, confirm } = useToast();
  const [entryState,setEntryState]=useState({dirty:false,saving:false});
  const canLeaveWork=async()=>embedded ? canNavigateAway() : !entryState.saving&&(!entryState.dirty||await confirm('A kitöltött ellátási adatok még nincsenek mentve. Elveted őket és továbblépsz?'));
  const [authorized, setAuthorized] = useState(embedded);
  const [standalonePatient, setPatient] = useState<Patient | null>(null);
  const patient = embedded ? chartPatient : standalonePatient;
  const [loading, setLoading] = useState(true);
  const [standaloneUser, setCurrentUser] = useState<AuthUser | null>(null);
  const currentUser = embedded ? chartUser : standaloneUser;
  const userRole = currentUser?.role;
  const [episodesFailed, setEpisodesFailed] = useState(false);
  const [currentStage, setCurrentStage] = useState<PatientStageEntry | StageEventEntry | null>(null);
  const [episodes, setEpisodes] = useState<PatientEpisode[]>([]);
  const [useNewModel, setUseNewModel] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [appointmentsOpen, setAppointmentsOpen] = useState(false);
  const [statusAppointmentId, setStatusAppointmentId] = useState<string | null>(null);
  const [standaloneHistory, setStandaloneHistory] = useState(false);
  const [recallOpen, setRecallOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [workView, setWorkView] = useState<'aftercare' | 'prostheses' | null>(null);
  const [care, setCare] = useState<AftercareWorkspace | null>(null);
  const [careError, setCareError] = useState('');
  const [careRetry, setCareRetry] = useState(0);
  const [requestedAppointment, setRequestedAppointment] = useState<string | undefined>();
  const handleCareChanged = useCallback((data: AftercareWorkspace) => {
    setCare(data);
    setSettingsVersion((v) => v + 1);
  }, []);
  useEffect(() => {
    if (!authorized) return;
    const controller = new AbortController();
    setCareError('');
    fetch(`/api/patients/${patientId}/aftercare`, { credentials: 'include', signal: controller.signal })
      .then(async (res) => { if (!res.ok) throw new Error('A gondozási adatok nem tölthetők be.'); return res.json(); })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (![data?.appointments, data?.prostheses, data?.encounters, data?.requests].every(Array.isArray)) {
          throw new Error('A gondozási adatok hiányosak.');
        }
        setCare(data);
      })
      .catch((error) => { if (!controller.signal.aborted) setCareError(error.message); });
    return () => controller.abort();
  }, [authorized, patientId, careRetry]);

  // Multiple active treatments require an explicit choice before editing.
  const [selectedEpisodeId, setSelectedEpisodeId] = useState<string | null>(null);

  useEffect(() => {
    const query = new URLSearchParams(workspaceQuery);
    setSelectedEpisodeId(query.get('episodeId'));
    setStatusAppointmentId(query.get('statusAppointmentId'));
    if (query.get('statusAppointmentId')) setAppointmentsOpen(true);
    setStandaloneHistory(false);
    const requested = query.get('appointmentId') || undefined;
    setRequestedAppointment(requested);
    const anchor = window.location.hash;
    const view = query.get('view') ?? (anchor === '#fogpotlasok' ? 'prostheses' : anchor === '#gondozas' || requested ? 'aftercare' : null);
    setWorkView(view === 'aftercare' || view === 'prostheses' ? view : null);
  }, [workspaceQuery]);

  function replaceContext(query: URLSearchParams, hash = '') {
    if (embedded) {
      router.replace(patientPanelHref(patientId, 'care', Object.fromEntries(query), hash), { scroll: false });
    } else {
      window.history.replaceState(null, '', `/patients/${patientId}/stages?${query}${hash}`);
    }
  }

  const episodeHref = (episodeId?: string, create = false) => embedded
    ? patientPanelHref(patientId, 'episodes', { episodeId, new: create ? '1' : undefined })
    : episodeOverviewHref(patientId, episodeId) + (create ? '?new=1' : '');
  const examHref = (episodeId: string) => embedded
    ? patientPanelHref(patientId, 'exam', { episodeId })
    : episodeAnamnesisHref(patientId, episodeId);

  const refreshStagesAndEpisodes = useCallback(() => {
    setRefreshKey((k) => k + 1);
    // Tranziens hibánál (pl. 429/500) az utolsó ismert állapot marad — egy
    // hibatest-JSON different useNewModel=false-ra billentené a stádium-blokkot.
    fetch(`/api/patients/${patientId}/stages`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        setCurrentStage(data.timeline?.currentStage ?? null);
        setUseNewModel(!!data.useNewModel);
      })
      .catch(() => {});
    fetch(`/api/patients/${patientId}/episodes`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) setEpisodes(data.episodes ?? []);
      })
      .catch(() => {});
  }, [patientId]);

  useEffect(() => {
    const handler = () => refreshStagesAndEpisodes();
    window.addEventListener('episode-created', handler);
    return () => window.removeEventListener('episode-created', handler);
  }, [refreshStagesAndEpisodes]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      if (!embedded) {
        const user = await getCurrentUser();
        if (signal.aborted) return;
        if (!user) { router.push('/login'); return; }
        if (!canViewCare(user)) {
          showToast('Nincs jogosultsága az oldal megtekintéséhez', 'error');
          router.push('/');
          return;
        }
        setCurrentUser(user);
        const response = await fetch(`/api/patients/${patientId}`, { credentials: 'include', signal });
        const profile = response.ok ? (await response.json()).patient : null;
        if (signal.aborted) return;
        if (profile?.id !== patientId) { router.push('/'); return; }
        setPatient(profile);
        setAuthorized(true);
      }
      const read = async (part: string) => {
        const res = await fetch(`/api/patients/${patientId}/${part}`, { credentials: 'include', signal });
        return res.ok ? res.json() : null;
      };
      const [stages, records] = await Promise.all([
        read('stages').catch(() => null), read('episodes').catch(() => null),
      ]);
      if (signal.aborted) return;
      setCurrentStage(stages?.timeline?.currentStage ?? null);
      setUseNewModel(!!stages?.useNewModel);
      setEpisodesFailed(!Array.isArray(records?.episodes));
      if (Array.isArray(records?.episodes)) setEpisodes(records.episodes);
    }
    void load().catch(() => {
      if (!signal.aborted) router.push('/login');
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [router, patientId, showToast, embedded]);

  useEffect(() => {
    function refreshFlow(event: Event) {
      if ((event as CustomEvent).detail?.patientId !== patientId) return;
      setCareRetry(n => n + 1);
      refreshStagesAndEpisodes();
    }
    window.addEventListener('treatment-flow:changed', refreshFlow);
    return () => window.removeEventListener('treatment-flow:changed', refreshFlow);
  }, [patientId, refreshStagesAndEpisodes]);

  const handleStageChanged = () => refreshStagesAndEpisodes();

  const linkedAppointment = requestedAppointment ?? (statusAppointmentId && typeof statusAppointmentId==='string'?statusAppointmentId:undefined);
  // A standalone booking stays in the patient's full history after the deep link is
  // acknowledged. Auto-selecting a single active episode would hide that booking.
  const {episode:activeEpisode,issue} = standaloneHistory && !linkedAppointment && !selectedEpisodeId
    ? { episode: null, issue: 'choose' as const }
    : resolveTreatment(episodes, selectedEpisodeId, linkedAppointment, care?.appointments);
  const handleStatusOpened = useCallback(() => {
    setStandaloneHistory(issue === 'choose' && !requestedAppointment);
    setStatusAppointmentId(null);
  }, [issue, requestedAppointment]);
  useEffect(()=>{
    // Preserve the episode resolved from an appointment if the status panel closes.
    if (!selectedEpisodeId && activeEpisode && linkedAppointment) setSelectedEpisodeId(activeEpisode.id);
  },[activeEpisode,selectedEpisodeId,linkedAppointment]);
  const selectableEpisodes = episodes;
  const timeline = useTimelineData({ status: 'all', providerId: '', searchDebounced: '', patientId,
    careWorkspace: care, episodeId: activeEpisode?.id, enabled: authorized && !!activeEpisode,
    refreshTrigger: settingsVersion + refreshKey });
  const timelineEpisode = timeline.episodes.find((e) => e.episodeId === activeEpisode?.id) ?? null;
  const phase = treatmentWorkspacePhase(timelineEpisode, care, activeEpisode?.id ?? '');
  const aftercareDefault = phase === 'aftercare' || (phase === 'mixed' && ['STAGE_6', 'STAGE_7'].includes(timelineEpisode?.currentStageCode ?? ''));
  const shownView = workView ?? (aftercareDefault ? 'aftercare' : null);
  const isDeceased = Boolean(patient?.halalDatum);
  const canSchedule = !isDeceased && !currentUser?.restrictedView && (!activeEpisode || activeEpisode.status === 'open');
  const appointmentsHref = plannerTarget(patientId, activeEpisode?.id, { appointments: '1' });
  async function openAppointments(target?: string) {
    if (!canSchedule) {
      setStatusAppointmentId(target ?? null);
      setAppointmentsOpen(true);
      document.getElementById('gyors-foglalas')?.scrollIntoView?.({ block: 'start' });
      return;
    }
    if (await canLeaveWork()) router.push(plannerTarget(patientId, activeEpisode?.id, { appointments: '1', statusAppointmentId: target }));
  }

  // Resolve the original calendar or episode context before forwarding a bookmark.
  useEffect(() => {
    if (loading || !authorized || !patient || episodesFailed || (linkedAppointment && !care) ||
      issue === 'appointment' || issue === 'episode' || entryState.dirty || entryState.saving) return;
    const episodeId = activeEpisode?.id;
    const openLegacy = () => {
      const query = new URLSearchParams(workspaceQuery);
      const hash = window.location.hash;
      if (hash === '#gyors-foglalas' || statusAppointmentId) {
        if (!canSchedule) { setAppointmentsOpen(true); return; }
        router.replace(plannerTarget(patientId, episodeId, { appointments: '1', statusAppointmentId: statusAppointmentId ?? undefined }));
      } else if (canSchedule && episodeId && (query.get('plan') === '1' || hash === '#kezelesi-terv' || hash === '#finanszirozas')) {
        router.replace(plannerTarget(patientId, episodeId, { section: hash === '#finanszirozas' ? 'financing' : 'clinical', appointmentId: requestedAppointment }));
      } else if (canSchedule && episodeId && (query.get('view') === 'plan' || hash === '#kezelesi-alkalmak')) {
        router.replace(plannerTarget(patientId, episodeId, { appointmentId: requestedAppointment, workPhaseId: query.get('workPhaseId') ?? undefined }));
      }
    };
    openLegacy();
    window.addEventListener('hashchange', openLegacy);
    return () => window.removeEventListener('hashchange', openLegacy);
  }, [activeEpisode?.id, authorized, canSchedule, care, entryState.dirty, entryState.saving, episodesFailed, issue, linkedAppointment,
    loading, patient, patientId, requestedAppointment, router, statusAppointmentId, workspaceQuery]);
  const currentStageDisplay = stageDisplay(timelineEpisode?.currentStageCode);
  async function chooseWorkView(view:'aftercare'|'prostheses'){
    if(view===shownView||!await canLeaveWork())return;
    setWorkView(view);setRequestedAppointment(undefined);setStatusAppointmentId(null);setEntryState({dirty:false,saving:false});
    const query=new URLSearchParams({view});if(activeEpisode)query.set('episodeId',activeEpisode.id);
    replaceContext(query, view === 'prostheses' ? '#fogpotlasok' : '#gondozas');
  }
  useUnsavedNavigation({...entryState,navigate:href=>router.push(href)});
  const openTimelineStep = async (step: TimelineStep) => {
    if (step.appointmentId && step.status === 'completed') {
      await openCareVisit(step.appointmentId);
    } else if (step.appointmentId && step.status === 'booked') openAppointments(step.appointmentId);
    else if (activeEpisode?.status === 'open' && step.workPhaseId && canSchedule) {
      if (await canLeaveWork()) router.push(treatmentPlannerHref(patientId, activeEpisode.id, step.workPhaseId));
    }
    else if (!canSchedule) await openAppointments(step.appointmentId ?? undefined);
    else if (activeEpisode && await canLeaveWork()) router.push(treatmentPlannerHref(patientId, activeEpisode.id));
  };
  async function openCareVisit(appointmentId:string){
    if(shownView==='aftercare'&&requestedAppointment===appointmentId)return;
    if(!await canLeaveWork())return;
    const episodeId=care?.appointments.find(a=>a.id===appointmentId)?.episodeId??activeEpisode?.id;
    setRequestedAppointment(appointmentId);setWorkView('aftercare');setEntryState({dirty:false,saving:false});
    if(episodeId)setSelectedEpisodeId(episodeId);
    const query=new URLSearchParams({view:'aftercare',appointmentId});if(episodeId)query.set('episodeId',episodeId);
    replaceContext(query, '#gondozas');
  }
  const careLoaded = Boolean(care);
  useEffect(() => {
    if (linkedAppointment && !careLoaded) return;
    if(window.location.hash==='#gyors-foglalas'){
      document.getElementById('gyors-foglalas')?.scrollIntoView?.({block:'start'});
      return;
    }
    if (workView === 'aftercare' && (requestedAppointment || window.location.hash==='#gondozas')) document.getElementById('gondozas')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    if (workView === 'prostheses') document.getElementById('fogpotlasok')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [workView, requestedAppointment, linkedAppointment, careLoaded, loading]);
  const rawReason = activeEpisode?.reason ?? patient?.kezelesreErkezesIndoka ?? null;
  const patientReason =
    !rawReason ? undefined : (rawReason as 'traumás sérülés' | 'veleszületett rendellenesség' | 'onkológiai kezelés utáni állapot' | 'MRONJ');
  // A PatientHeaderBar a legacy stádium-bejegyzést ismeri (badge) — új modellnél nincs badge, mint a profilon.
  const headerStage = currentStage && 'stage' in currentStage ? currentStage : null;

  if (loading) {
    if (embedded) return <p role="status" className="p-4">Gondozási adatok betöltése…</p>;
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="animate-pulse text-gray-500 dark:text-gray-400">Betöltés...</div>
      </div>
    );
  }

  if (!authorized || !patient) {
    return null;
  }

  const appointmentSection = canSchedule ? (
    <Link href={appointmentsHref} className="inline-flex min-h-11 items-center gap-2 font-medium text-medical-primary underline">
      <CalendarClock className="h-4 w-4" aria-hidden/>Időpontok és előzmények a Treatment Flow-ban
    </Link>
  ) : (
    <WorkspaceSection id="gyors-foglalas" title="Összes időpont és előzmény" open={appointmentsOpen} onToggle={() => setAppointmentsOpen((v) => !v)}>
      {isDeceased && <p className="mb-3 text-sm">Az ellátás lezárult. Új időpont nem foglalható.</p>}
      <FlowAppointments key={activeEpisode?.id ?? 'none'} patientId={patientId} episodes={episodes}
        episodeId={activeEpisode?.id ?? null} patientName={patient.nev}
        canPlan={false}
        statusAppointmentId={statusAppointmentId} onStatusOpened={handleStatusOpened} />
    </WorkspaceSection>
  );

  const tools = (
    <>
      {episodesFailed ? <div role="alert" className="card">
        A kezeléseket nem sikerült betölteni. <button type="button" className="btn-secondary" onClick={()=>window.location.reload()}>Újrapróbálás</button>
      </div> : linkedAppointment&&!care?<section className="rounded-xl border p-4">
        {careError?<p role="alert">{careError} <button type="button" className="min-h-11 underline" onClick={()=>setCareRetry(v=>v+1)}>Újrapróbálás</button></p>:<p role="status">Időpont ellenőrzése…</p>}
      </section>:issue?<section className="space-y-3 rounded-xl border p-4">
        {issue!=='choose'&&<p role="alert" className="rounded-xl bg-amber-50 p-3 text-amber-900">A hivatkozott kezelés vagy időpont nem található a megadott adatokkal.</p>}
        {episodes.length>0?<label className="block font-medium">Kezelés kiválasztása
          <select value="" className="mt-2 block min-h-11 w-full rounded-lg border p-2 dark:bg-slate-900" onChange={e=>{
            const id=e.target.value;
            const query=new URLSearchParams({episodeId:id});
            if (workView) query.set('view', workView);
            else if (new URLSearchParams(workspaceQuery).get('view') === 'plan') query.set('view', 'plan');
            setRequestedAppointment(undefined);setStatusAppointmentId(null);setSelectedEpisodeId(id);
            replaceContext(query, window.location.hash);
          }}>
            <option value="" disabled>Válassz kezelést…</option>
            {episodes.map(ep=><option key={ep.id} value={ep.id}>{ep.caseTitle||ep.chiefComplaint||'Kezelés'} · {ep.id.slice(0,8)} · {ep.status==='open'?'Aktív':ep.status==='closed'?'Lezárt':'Szünetel'}</option>)}
          </select>
        </label>:<Link href={episodeHref()} className="inline-block py-3 underline">Kezelések megnyitása</Link>}
        {issue === 'choose' && !requestedAppointment && appointmentSection}
      </section>:<div className="space-y-4">
        {!embedded && <div><h1 className="text-2xl font-semibold">Kezelés, fogpótlások és gondozás</h1><p className="mt-1 text-sm text-slate-500">Közös idővonal az elkészítéstől az átadáson át a kontrollokig.</p></div>}
        <section className="rounded-xl border border-gray-200 bg-white px-4 py-3 dark:border-gray-800 dark:bg-gray-900">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0 basis-full sm:flex-1">
              {activeEpisode ? <>
                {selectableEpisodes.length > 1 ? <label className="block text-xs text-gray-500 dark:text-gray-400">Kezelés kiválasztása
                  <select value={activeEpisode.id} onChange={async event => {
                    const id = event.target.value;
                    if (!await canLeaveWork()) return;
                    const view = embedded ? workView : null;
                    setSelectedEpisodeId(id);
                    setWorkView(view);
                    setRequestedAppointment(undefined);
                    setStatusAppointmentId(null);
                    setEntryState({dirty:false,saving:false});
                    const query = new URLSearchParams({episodeId:id});
                    if (view) query.set('view', view);
                    replaceContext(query, view === 'aftercare' ? '#gondozas' : view === 'prostheses' ? '#fogpotlasok' : '');
                  }} className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm font-medium text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100">
                    {selectableEpisodes.map((ep) => <option key={ep.id} value={ep.id}>{ep.caseTitle || ep.chiefComplaint || 'Kezelés'} · {ep.id.slice(0,8)}{ep.status === 'closed' ? ' · Lezárt' : ep.status === 'paused' ? ' · Szünetel' : ''}</option>)}
                  </select>
                </label> : <>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{activeEpisode.status === 'open' ? 'Aktív kezelés' : 'Korábbi kezelés'}</p>
                  <h2 className="mt-0.5 font-semibold text-gray-900 dark:text-gray-100">{activeEpisode.caseTitle || activeEpisode.chiefComplaint || 'Kezelés'}</h2>
                </>}
                {timelineEpisode?.currentStageCode && <span className={`mt-1 inline-block rounded px-2 py-0.5 text-xs ${currentStageDisplay.badge}`}>{timelineEpisode.currentStageLabel && timelineEpisode.currentStageLabel !== timelineEpisode.currentStageCode ? timelineEpisode.currentStageLabel : currentStageDisplay.label}</span>}
                {activeEpisode.chiefComplaint&&<p className="mt-2 line-clamp-2 text-sm text-slate-600 dark:text-slate-400">Indok: {activeEpisode.chiefComplaint}</p>}
                {activeEpisode.assignedProviderName && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Felelős orvos: {activeEpisode.assignedProviderName}</p>}
              </> : <p className="text-sm text-gray-500 dark:text-gray-400">{isDeceased ? 'Az ellátás lezárult.' : 'Nincs aktív kezelés.'}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {activeEpisode?.status === 'open' && canSchedule &&
                <Link className="btn-primary inline-flex items-center gap-2" href={treatmentPlannerHref(patientId,activeEpisode.id)}
                  onClick={async e=>{e.preventDefault();if(await canLeaveWork())router.push(treatmentPlannerHref(patientId,activeEpisode.id));}}>
                  <CalendarClock className="h-4 w-4" />Kezeléstervező
                </Link>}
              {activeEpisode&&<Link href={episodeHref(activeEpisode.id)} onClick={async e=>{e.preventDefault();if(await canLeaveWork())router.push(episodeHref(activeEpisode.id));}} className="text-sm font-medium text-medical-primary underline">Kezelés összefoglalója</Link>}
              {!activeEpisode&&!isDeceased&&<Link href={episodeHref(undefined,true)} className="inline-flex items-center gap-1 text-sm font-medium text-medical-primary"><Plus className="h-4 w-4"/>Új kezelés indítása</Link>}
              {activeEpisode?.status==='open'&&activeEpisode.reason&&<button type="button" onClick={()=>setDetailsOpen(v=>!v)} aria-expanded={detailsOpen} className="inline-flex items-center gap-1 text-sm text-gray-500">Stádium módosítása<ChevronDown className={`h-4 w-4 ${detailsOpen?'rotate-180':''}`}/></button>}
            </div>
          </div>
          {detailsOpen&&activeEpisode?.status==='open'&&activeEpisode.reason&&<div className="mt-4 border-t border-gray-100 pt-4 dark:border-gray-800">
            {useNewModel?<PatientStageStepper key={`stepper-${activeEpisode.id}`} episodeId={activeEpisode.id} currentStage={currentStage} onStageChanged={handleStageChanged} refreshTrigger={refreshKey} embedded/>:<PatientStageSelector patientId={patientId} currentStage={currentStage} onStageChanged={handleStageChanged} activeEpisodeId={activeEpisode.id} reason={patientReason} useNewModel={useNewModel}/>}
          </div>}
        </section>

          {activeEpisode && (
            <EpisodeObstaclesPanel
              key={`obstacles-${activeEpisode.id}`}
              compactEmpty
              episodeId={activeEpisode.id}
              onChanged={() => setSettingsVersion((version) => version + 1)}
            />
          )}

        {activeEpisode && <>
          {timelineEpisode && <PatientTreatmentJourney key={`journey-${activeEpisode.id}`} episode={timelineEpisode} care={care} serverNow={timeline.meta?.serverNow} onOpenStep={openTimelineStep} />}
          {timeline.error && <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">Az idővonal nem tölthető be. <button type="button" className="underline" onClick={() => setSettingsVersion((v) => v + 1)}>Újra</button></p>}
        </>}
        <div role="group" aria-label="Kezelési munkanézet" className="grid gap-2 sm:grid-cols-2">
          {([
            {id:'prostheses',title:'Fogpótlások',hint:'Készülékek, átadás és javítások',icon:ToothIcon},
            {id:'aftercare',title:'Gondozás / igazítás',hint:'Vizitek és visszarendelés',icon:HeartPulse},
          ] as const).map(item=><button key={item.id} type="button" aria-label={item.title} aria-pressed={shownView===item.id} disabled={!activeEpisode&&item.id!=='prostheses'} onClick={()=>{void chooseWorkView(item.id);}}
            className={`flex items-center gap-3 rounded-2xl border p-3 text-left disabled:opacity-40 sm:p-4 ${shownView===item.id?'border-blue-600 bg-blue-50 text-blue-900 dark:bg-blue-950 dark:text-blue-100':'border-slate-200 bg-white text-slate-700 hover:border-blue-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'}`}>
            <item.icon className="h-6 w-6 shrink-0"/><span><span className="block text-sm font-semibold">{item.title}</span><span className="mt-1 block text-xs opacity-70">{item.hint}</span></span>
          </button>)}
        </div>
        {phase==='mixed'&&<p className="text-xs text-amber-700 dark:text-amber-300">Készítés és gondozás párhuzamosan</p>}
        {activeEpisode&&(phase==='assessment'||phase==='planning')&&<Link href={examHref(activeEpisode.id)} className="inline-block text-sm text-medical-primary underline">Anamnézis és vizsgálati adatok</Link>}
        {shownView==='prostheses'?<section id="fogpotlasok" className="scroll-mt-24">
          <ProsthesisLifecycle key={`devices-${activeEpisode?.id??'all'}-${requestedAppointment??''}`} patientId={patientId} selectedEpisodeId={activeEpisode?.id} initialAppointmentId={requestedAppointment} embedded onStateChange={setEntryState} canPlan={canPlanDevices(currentUser)&&!isDeceased} onPlan={async href=>{if(await canLeaveWork())router.push(href);}} onOpenLegacyVisit={id=>{void openCareVisit(id);}} onSaved={()=>{setCareRetry(v=>v+1);refreshStagesAndEpisodes();setSettingsVersion(v=>v+1);}}/>
        </section>:activeEpisode&&shownView === 'aftercare' && <div id="gondozas" className="scroll-mt-24 rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <button type="button" onClick={()=>{void chooseWorkView('prostheses');}} className="mb-4 text-sm font-medium text-medical-primary underline">Fogpótlások, javítások és gondozási előzmények</button>
            {care ? <PatientAftercare hideScheduling={!canSchedule} key={`aftercare-${activeEpisode.id}`} patientId={patientId} selectedEpisodeId={activeEpisode.id} embedded workspace={care} onStateChange={setEntryState} initialAppointmentId={requestedAppointment} onWorkspaceChanged={handleCareChanged} onRequestScheduling={() => void openAppointments()} />
              : careError ? <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">{careError} <button type="button" className="underline" onClick={() => setCareRetry((v) => v + 1)}>Újrapróbálás</button></p>
                : <p role="status" className="text-sm text-gray-500">Gondozási adatok betöltése…</p>}
          </div>}
        <div className="space-y-2">
          {appointmentSection}
          {activeEpisode?.status==='open' && !isDeceased && <WorkspaceSection title="Kontroll és visszarendelés" open={recallOpen} onToggle={() => setRecallOpen((v) => !v)}>
            <EpisodeRecallPanel readOnly={currentUser?.restrictedView} key={`recall-${activeEpisode.id}`} episodeId={activeEpisode.id} patientId={patientId} />
          </WorkspaceSection>}
          <WorkspaceSection title="Beteghez kapcsolódó feladatok" open={tasksOpen} onToggle={() => setTasksOpen((v) => !v)}>
            <PatientQuickTaskBlock patientId={patientId} />
          </WorkspaceSection>
          <WorkspaceSection title="Ellátási előzmények" open={historyOpen} onToggle={() => setHistoryOpen((v) => !v)}>
            <PatientCareTimeline key={refreshKey} patientId={patientId} onRefresh={handleStageChanged} canEditStageStart={userRole === 'admin'} />
          </WorkspaceSection>
        </div>
      </div>}
    </>
  );
  if (embedded) return <section aria-label="Fogpótlások és gondozás" className="min-w-0">{tools}</section>;

  return (
    <AppShell authenticatedUser={currentUser ?? undefined}
      title="Kezelés és gondozás"
      backTo={`/patients/${patientId}/view${activeEpisode ? '?episodeId=' + activeEpisode.id : ''}`}
      maxWidth="xl"
      actions={
        <Link
          href={`/treatment-plans?tplan_patient=${patientId}&tplan_status=all&tplan_view=merged`}
          aria-label="Várólista és idővonal"
          className="inline-flex shrink-0 items-center gap-2 px-2 py-2 sm:px-3 rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50"
        >
          <BarChart3 className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Várólista és idővonal</span>
        </Link>
      }
    >
      {/* Állandó beteg-fejléc — ugyanaz, mint a beteg profilon */}
      <PatientHeaderBar
        patient={patient}
        episodeId={activeEpisode?.id}
        currentStage={headerStage}
        canSeeNextStep={!!activeEpisode && !isDeceased}
        onEditDetails={async()=>{if(await canLeaveWork())router.push('/patients/'+patientId+'/view?tab=torzsadatok'+(activeEpisode?'&episodeId='+activeEpisode.id:'')+(requestedAppointment?'&appointmentId='+requestedAppointment:''));}}
        canAssignDoctor={canPlanDevices(currentUser)}
        onGoToScheduling={()=>openAppointments()}
      />

      <PatientTabsNav patientId={patientId} activeTab="stadiumok" episodeId={activeEpisode?.id} appointmentId={requestedAppointment} onNavigate={async href=>{if(await canLeaveWork())router.push(href);}}/>

      {tools}
    </AppShell>
  );
}
