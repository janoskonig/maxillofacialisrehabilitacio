'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarDays, ChevronRight, Users, ClipboardList, CreditCard, CalendarClock } from 'lucide-react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { patientPanelHref } from '@/lib/patient-navigation';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import type { Patient, PatientEpisode } from '@/lib/types';
import { useRemoteData } from '@/hooks/useRemoteData';
import { AppShell } from '@/components/layout/AppShell';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { FlowAppointments } from '@/components/treatment-flow/FlowAppointments';
import { FlowClinicalPlan } from '@/components/treatment-flow/FlowClinicalPlan';
import { FlowRecallBooking } from '@/components/treatment-flow/FlowRecallBooking';
import { FlowDeviceForm, isFlowDeviceAction } from '@/components/treatment-flow/FlowDeviceForm';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { PatientEpisodePlan } from '@/components/visit-plan/PatientEpisodePlan';

type Props = {
  params: { id: string };
  searchParams: {
    section?: string; action?: string; prosthesisId?: string; repairCaseId?: string;
    recallTaskId?: string; statusAppointmentId?: string; episodeId?: string; appointmentId?: string; slotId?: string; appointments?: string; workPhaseId?: string; stepCode?: string; pool?: string };
};

export default function PatientPlannerPage({ params: { id }, searchParams }: Props) {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser>();
  useEffect(() => {
    let cancelled = false;
    getCurrentUser().then(user => {
      if (cancelled) return;
      if (!user) router.replace('/login');
      else if (!['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(user.role)) router.replace('/');
      else setUser(user);
    });
    return () => { cancelled = true; };
  }, [router]);

  const patientRequest = useRemoteData<{ patient: Patient }>(user ? `/api/patients/${encodeURIComponent(id)}` : null);
  const episodeRequest = useRemoteData<{ episodes: PatientEpisode[] }>(user ? `/api/patients/${encodeURIComponent(id)}/episodes` : null);
  const { appointmentId } = searchParams;
  const appointment = useRemoteData<{ appointments: { id: string; patientId: string; episodeId?: string | null }[] }>(
    user && appointmentId ? '/api/appointments?' + new URLSearchParams({ patientId: id, appointmentId }) : null
  );
  const visit = appointment.data?.appointments?.find(row => row.id === appointmentId && row.patientId === id &&
    row.episodeId && (!searchParams.episodeId || searchParams.episodeId === row.episodeId));
  const patient = patientRequest.data?.patient;
  const episodes = episodeRequest.data?.episodes;
  const retryEpisodes = episodeRequest.retry;
  useEffect(() => {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.patientId === id && detail.episodeId && !episodes?.some(ep => ep.id === detail.episodeId)) retryEpisodes();
    };
    window.addEventListener('treatment-flow:changed', refresh);
    return () => window.removeEventListener('treatment-flow:changed', refresh);
  }, [episodes, id, retryEpisodes]);
  const pending = patientRequest.status === 'loading' || episodeRequest.status === 'loading' || (appointmentId && appointment.status === 'loading');
  const own = Array.isArray(episodes) ? episodes.filter(ep => ep.patientId === id) : [];
  const open = own.filter(ep => ep.status === 'open');
  // Keep stale links distinct from a request for the only open treatment.
  const selected = appointmentId ? own.find(ep => ep.id === visit?.episodeId)
    : searchParams.episodeId ? own.find(ep => ep.id === searchParams.episodeId)
    : open.length === 1 ? open[0] : undefined;
  const context = new URLSearchParams();
  if (selected) context.set('episodeId', selected.id);
  if (selected && appointmentId) context.set('appointmentId', appointmentId);
  const chart = '/patients/' + encodeURIComponent(id) + '/view' + (context.size ? '?' + context : '');

  if (!user) return null;
  return <AppShell authenticatedUser={user} title="Treatment Flow" backTo={chart} maxWidth="full"
    actions={<Link href="/treatment-plans" className="btn-secondary inline-flex items-center gap-2" aria-label="Kezelési tervek">
      <Users size={16} /><span className="hidden sm:inline">Kezelési tervek</span>
    </Link>}>
    {pending ? <p role="status" className="py-12 text-center text-sm">Kezelési terv betöltése…</p>
      : !patient || patient.id !== id || !Array.isArray(episodes) || appointment.status === 'error' ? <div className="card space-y-3" role="alert">
        <p>A beteg vagy a kezelés adatai nem tölthetők be.</p>
        <button type="button" className="btn-secondary" onClick={() => { patientRequest.retry(); episodeRequest.retry(); appointment.retry(); }}>Újrapróbálás</button>
      </div>
      : <>
        <PatientHeaderBar patient={patient} episodeId={selected?.id} currentStage={null} canSeeNextStep={false} />
        <PatientTabsNav patientId={id} episodeId={selected?.id} appointmentId={selected && appointmentId} activeTab="planner" />
        <ChartPlan key={JSON.stringify([id, searchParams, selected?.id])} patientId={id}
          user={user} patient={patient} episodes={own} selected={selected} searchParams={searchParams} />
      </>}
  </AppShell>;
}

function ChartPlan({ patientId: id, patient, user, episodes, selected, searchParams }: {
  user: AuthUser;
  patientId: string; patient: Patient; episodes: PatientEpisode[]; selected?: PatientEpisode;
  searchParams: Props['searchParams'];
}) {
  const router = useRouter();
  const episode = selected?.status === 'open' && !patient.halalDatum ? selected : undefined;
  const open = episodes.filter(ep => ep.status === 'open');
  const workspace = patientPanelHref(id, 'episodes', {
    episodeId: selected?.id, appointmentId: selected && searchParams.appointmentId,
  });
  const { action, section, recallTaskId, statusAppointmentId } = searchParams;
  const historyEntry = searchParams.appointments === '1' || !!statusAppointmentId || !!recallTaskId;
  const [history, setHistory] = useState(historyEntry);
  const [detail, setDetail] = useState<string | null>(statusAppointmentId || null);
  const canWrite = !user.restrictedView && !patient.halalDatum;
  const clinicalAccess = canWrite && ['admin', 'fogpótlástanász'].includes(user.role);
  const planner = treatmentPlannerHref(id, selected?.id) +
    (selected && searchParams.appointmentId ? '&appointmentId=' + encodeURIComponent(searchParams.appointmentId) : '');
  const showClinical = !historyEntry && (section === 'clinical' || section === 'financing') && selected && !user.restrictedView;
  const deviceAction = isFlowDeviceAction(action) && clinicalAccess &&
    (episode || ((action === 'repair' || action === 'remake') && !open.length && !searchParams.episodeId && !searchParams.appointmentId));
  const leave = (href: string) => {
    void canNavigateAway().then(ok => { if (ok) router.push(href); });
  };
  if (deviceAction && isFlowDeviceAction(action)) {
    return <FlowDeviceForm patientId={id} episodeId={episode?.id} action={action} searchParams={searchParams}
      onClose={() => router.replace(episode ? planner + '&section=clinical' : workspace)} />;
  }
  const standaloneHistory = statusAppointmentId && !searchParams.episodeId && !searchParams.appointmentId;
  const historyUrl = planner + (selected ? '&' : '?') + 'appointments=1';
  return <>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      {episode && open.length > 1 ?
        <select aria-label="Aktív kezelés" value={episode.id} className="input-field max-w-full sm:max-w-sm"
          onChange={event => leave(treatmentPlannerHref(id, event.target.value) + (showClinical ? '&section=' + section : history ? '&appointments=1' : ''))}>
          {open.map(ep => <option key={ep.id} value={ep.id}>{ep.caseTitle || ep.chiefComplaint} · {new Date(ep.openedAt).toLocaleDateString('hu-HU')}</option>)}
        </select> : <h2 className="font-semibold">{selected?.caseTitle || selected?.chiefComplaint || 'Kezelési terv'}</h2>}
      <div className="tf-patient-nav flex flex-wrap gap-2" role="group" aria-label="Treatment Flow nézetek">
        {selected && !user.restrictedView && <>
          <Link prefetch={false} aria-current={!showClinical && !history ? 'page' : undefined}
            className="tf-btn aria-[current=page]:bg-teal-100" href={planner} aria-label="Alkalmak és ütemezés"
            onClick={() => { if (!historyEntry) setHistory(false); }}>
            <CalendarClock /><span className="hidden sm:inline">Alkalmak és ütemezés</span><span className="sm:hidden">Ütemezés</span>
          </Link>
          <Link prefetch={false} aria-current={showClinical && section==='clinical' ? 'page' : undefined}
            className="tf-btn aria-[current=page]:bg-teal-100" href={planner + '&section=clinical'}>
            <ClipboardList />Klinikai terv
          </Link>
          <Link prefetch={false} aria-current={showClinical && section==='financing' ? 'page' : undefined}
            className="tf-btn aria-[current=page]:bg-teal-100" href={planner + '&section=financing'} aria-label="Árajánlat és finanszírozás">
            <CreditCard /><span className="hidden sm:inline">Árajánlat és finanszírozás</span><span className="sm:hidden">Finanszírozás</span>
          </Link>
        </>}
        <button type="button" className="tf-btn" onClick={() => {
          if (showClinical) return leave(historyUrl);
          if (history && historyEntry) return leave(planner);
          setDetail(null); setHistory(!history);
        }} aria-expanded={history} aria-controls="chart-appointments" aria-label={history ? 'Vissza a tervhez' : 'Összes időpont és előzmény'}>
          <CalendarDays />{history ? 'Vissza a tervhez' : <>
            <span className="hidden sm:inline">Összes időpont és előzmény</span><span className="sm:hidden">Időpontok</span>
          </>}
        </button>
      </div>
    </div>
    {action && <p role="alert">Ez a művelet a kiválasztott kezelésben nem érhető el.</p>}
    {showClinical && (section === 'clinical' || section === 'financing') && selected &&
      <FlowClinicalPlan patientId={id} episodeId={selected.id} section={section} canEdit={!!episode && clinicalAccess} />}
    {recallTaskId && episode && canWrite && <FlowRecallBooking patientId={id} episode={episode}
      patientName={patient.nev} recallTaskId={recallTaskId} onClose={() => router.replace(historyUrl)} />}
    <div id="chart-appointments" hidden={!history}>
      {!showClinical && history && <FlowAppointments patientId={id} episodes={episodes} episodeId={standaloneHistory ? null : selected?.id ?? null} patientName={patient.nev} hidePlannerLink
        statusAppointmentId={detail} onStatusOpened={() => setDetail(null)}
        canPlan={canWrite && (!!episode || !!standaloneHistory || (!searchParams.episodeId && !searchParams.appointmentId && !episodes.length))} />}
    </div>
    {/* Retain a local draft when toggling history, but skip planner requests on direct booking links. */}
    {!showClinical && !historyEntry && <div hidden={history}>
      {!episode ? <div className="card space-y-3">
        {patient.halalDatum ? <p>Az ellátás lezárult.</p> : <>
          {searchParams.appointmentId && !selected ? <p role="alert">Az időpont nem található ennél a betegnél vagy másik kezeléshez tartozik.</p>
            : searchParams.episodeId && <p role="alert">A hivatkozott kezelés nem elérhető vagy már nem aktív.</p>}
          {!open.length ? <Link className="btn-primary" href={workspace}>Kezelések megnyitása</Link>
            : <><p>Melyik kezelést szeretnéd megnyitni?</p>
              {open.map(ep => <Link className="btn-secondary flex w-fit items-center gap-2" href={treatmentPlannerHref(id, ep.id)} key={ep.id}>
                {ep.caseTitle || ep.chiefComplaint} · {new Date(ep.openedAt).toLocaleDateString('hu-HU')}<ChevronRight size={16} />
              </Link>)}</>}
        </>}
      </div> : <PatientEpisodePlan canWrite={canWrite} canEditScope={clinicalAccess} patientId={id} episode={episode} patient={patient}
        appointmentId={searchParams.appointmentId} slotId={searchParams.slotId}
        onManageAppointments={id => { setDetail(id ?? null); setHistory(true); }}
        workPhaseId={searchParams.workPhaseId}
        requestedStep={searchParams.stepCode && !searchParams.workPhaseId
          ? { code: searchParams.stepCode, pool: searchParams.pool }
          : undefined}
      />}
    </div>}
  </>;
}
