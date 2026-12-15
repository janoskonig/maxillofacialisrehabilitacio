'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ChevronRight, Users } from 'lucide-react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { episodeOverviewHref } from '@/lib/episode-overview';
import { treatmentPlannerHref, treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import type { Patient, PatientEpisode } from '@/lib/types';
import { useRemoteData } from '@/hooks/useRemoteData';
import { ThemeToggle } from '@/components/ThemeToggle';
import { PatientEpisodePlan } from '@/components/visit-plan/PatientEpisodePlan';
import { PlannerFrame } from '@/components/visit-plan/planner/PlannerFrame';

type Props = {
  params: { id: string };
  searchParams: { episodeId?: string; workPhaseId?: string; stepCode?: string; pool?: string };
};

export default function PatientPlannerPage({ params: { id }, searchParams }: Props) {
  const router = useRouter();
  const [role, setRole] = useState<AuthUser['role']>();
  useEffect(() => {
    let cancelled = false;
    getCurrentUser().then(user => {
      if (cancelled) return;
      if (!user) router.replace('/login');
      else if (!['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(user.role)) router.replace('/');
      else setRole(user.role);
    });
    return () => { cancelled = true; };
  }, [router]);

  const patientRequest = useRemoteData<{ patient: Patient }>(role ? `/api/patients/${encodeURIComponent(id)}` : null);
  const episodeRequest = useRemoteData<{ episodes: PatientEpisode[] }>(role ? `/api/patients/${encodeURIComponent(id)}/episodes` : null);
  const patient = patientRequest.data?.patient;
  const episodes = episodeRequest.data?.episodes;
  const pending = patientRequest.status === 'loading' || episodeRequest.status === 'loading';
  const open = Array.isArray(episodes) ? episodes.filter(ep => ep.status === 'open' && ep.patientId === id) : [];
  // A stale link must never lead to a booking for a different treatment.
  const episode = searchParams.episodeId ? open.find(ep => ep.id === searchParams.episodeId)
    : open.length === 1 ? open[0] : undefined;
  const workspace = treatmentWorkspaceHref(id, episode?.id);
  const noTreatment = !episode && !open.length;

  return <PlannerFrame actions={<>
    <div className="ml-auto flex min-w-0 items-center gap-2">
      {episode && open.length > 1 && <select aria-label="Aktív kezelés" value={episode.id}
        className="vp-episode-select" onChange={event => router.push(treatmentPlannerHref(id, event.target.value))}>
        {open.map(ep => <option key={ep.id} value={ep.id}>{ep.caseTitle || ep.chiefComplaint} · {new Date(ep.openedAt).toLocaleDateString('hu-HU')}</option>)}
      </select>}
      <Link href="/treatment-plans" className="vp-icon" title="Kezelési tervek" aria-label="Kezelési tervek"><Users /></Link>
      <Link href={episodeOverviewHref(id, episode?.id)} className="vp-secondary" aria-label="Vissza a betegkartonra">
        <ArrowLeft size={16} /><span className="hidden sm:inline">Betegkarton</span>
      </Link>
      <ThemeToggle variant="icon" />
    </div>
  </>}>
    {pending ? <p role="status" className="py-12 text-center text-sm">Kezelési terv betöltése…</p>
      : !patient || patient.id !== id || !Array.isArray(episodes) ? <div className="vp-empty" role="alert">
        <p>A beteg vagy a kezelés adatai nem tölthetők be.</p>
        <button type="button" className="vp-secondary" onClick={() => { patientRequest.retry(); episodeRequest.retry(); }}>Újrapróbálás</button>
      </div>
      : !episode || patient.halalDatum ? <div className="vp-empty">
        <h2 className="text-xl font-semibold">{patient.nev}</h2>
        {patient.halalDatum ? <p>Az ellátás lezárult.</p> : <>
          {searchParams.episodeId && <p role="alert">A hivatkozott kezelés nem elérhető vagy már nem aktív.</p>}
          {noTreatment ? <Link className="vp-primary" href={episodeOverviewHref(id)}>Kezelések megnyitása</Link>
            : <><p>Melyik kezelést szeretnéd megtervezni?</p>
              {open.map(ep => <Link className="vp-secondary" href={treatmentPlannerHref(id, ep.id)} key={ep.id}>
                {ep.caseTitle || ep.chiefComplaint} · {new Date(ep.openedAt).toLocaleDateString('hu-HU')}<ChevronRight size={16} />
              </Link>)}</>}
        </>}
      </div> : <PatientEpisodePlan
        key={JSON.stringify([episode.id, searchParams.workPhaseId, searchParams.stepCode, searchParams.pool])}
        focused
        episode={episode}
        patientId={id}
        patient={patient}
        workPhaseId={searchParams.workPhaseId}
        requestedStep={searchParams.stepCode && !searchParams.workPhaseId
          ? { code: searchParams.stepCode, pool: searchParams.pool }
          : undefined}
        canEditSettings={role === 'admin' || role === 'fogpótlástanász'}
        onSettingsChanged={episodeRequest.retry}
        onManageAppointments={appointmentId => router.push(
          workspace + (appointmentId ? '&statusAppointmentId=' + encodeURIComponent(appointmentId) : '') + '#gyors-foglalas'
        )}
      />}
  </PlannerFrame>;
}
