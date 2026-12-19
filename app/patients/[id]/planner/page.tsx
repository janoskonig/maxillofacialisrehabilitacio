'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarDays, ChevronRight, Users } from 'lucide-react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { episodeOverviewHref } from '@/lib/episode-overview';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import type { Patient, PatientEpisode } from '@/lib/types';
import { useRemoteData } from '@/hooks/useRemoteData';
import { AppShell } from '@/components/layout/AppShell';
import { PatientHeaderBar } from '@/components/PatientHeaderBar';
import { PatientTabsNav } from '@/components/PatientTabsNav';
import { FlowAppointments } from '@/components/treatment-flow/FlowAppointments';
import { PatientEpisodePlan } from '@/components/visit-plan/PatientEpisodePlan';

type Props = {
  params: { id: string };
  searchParams: { episodeId?: string; appointmentId?: string; slotId?: string; appointments?: string; workPhaseId?: string; stepCode?: string; pool?: string };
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
          patient={patient} episodes={own} selected={selected} searchParams={searchParams} />
      </>}
  </AppShell>;
}

function ChartPlan({ patientId: id, patient, episodes, selected, searchParams }: {
  patientId: string; patient: Patient; episodes: PatientEpisode[]; selected?: PatientEpisode;
  searchParams: Props['searchParams'];
}) {
  const router = useRouter();
  const episode = selected?.status === 'open' && !patient.halalDatum ? selected : undefined;
  const open = episodes.filter(ep => ep.status === 'open');
  const workspace = episodeOverviewHref(id, selected?.id);
  const [history, setHistory] = useState(searchParams.appointments === '1');
  const [detail, setDetail] = useState<string | null>(null);
  return <>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      {episode && open.length > 1 ?
        <select aria-label="Aktív kezelés" value={episode.id} className="input-field max-w-full sm:max-w-sm"
          onChange={event => router.push(treatmentPlannerHref(id, event.target.value))}>
          {open.map(ep => <option key={ep.id} value={ep.id}>{ep.caseTitle || ep.chiefComplaint} · {new Date(ep.openedAt).toLocaleDateString('hu-HU')}</option>)}
        </select> : <h2 className="font-semibold">{selected?.caseTitle || selected?.chiefComplaint || 'Kezelési terv'}</h2>}
      <button type="button" className="tf-btn" onClick={() => { setDetail(null); setHistory(!history); }} aria-expanded={history} aria-controls="chart-appointments">
        <CalendarDays />{history ? 'Vissza a tervhez' : 'Összes időpont és előzmény'}
      </button>
    </div>
    <div id="chart-appointments" hidden={!history}>
      {history && <FlowAppointments patientId={id} episodes={episodes} episodeId={selected?.id ?? null} patientName={patient.nev} hidePlannerLink
        statusAppointmentId={detail} onStatusOpened={() => setDetail(null)}
        canPlan={!patient.halalDatum && (!!episode || (!searchParams.episodeId && !searchParams.appointmentId && !episodes.length))} />}
    </div>
    <div hidden={history}>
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
      </div> : <PatientEpisodePlan patientId={id} episode={episode} patient={patient}
        appointmentId={searchParams.appointmentId} slotId={searchParams.slotId}
        onManageAppointments={id => { setDetail(id ?? null); setHistory(true); }}
        workPhaseId={searchParams.workPhaseId}
        requestedStep={searchParams.stepCode && !searchParams.workPhaseId
          ? { code: searchParams.stepCode, pool: searchParams.pool }
          : undefined}
      />}
    </div>
  </>;
}
