'use client';

import { useCallback, useState } from 'react';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { newReviewHref } from '@/lib/episode-overview';
import type { Patient, PatientEpisode } from '@/lib/types';
import { FlowLoader } from './planner/flow/FlowWorkspace';
import { loadEpisodeVisits } from './planner/flow/clinic';
import { loadFlowSnapshot } from './planner/flow/snapshot';
import { fetchPlannerSlots, fetchMorePlannerSlots } from './planner/live';

interface Props {
  patientId: string;
  patient: Patient;
  episode: PatientEpisode;
  onManageAppointments?: (appointmentId?: string) => void;
  refreshTrigger?: number;
  appointmentId?: string;
  /** The episode overview already fetches this clinical record. */
  record?: EpisodeTreatmentPlanRecord;
  workPhaseId?: string;
  requestedStep?: { code: string; pool?: string };
}

export function PatientEpisodePlan(props: Props) {
  const { patient, patientId, episode, refreshTrigger, workPhaseId, appointmentId, requestedStep } = props;
  if (episode.status !== 'open' || patient.halalDatum || (episode.patientId && episode.patientId !== patientId)) return null;
  return <PatientFlow key={JSON.stringify([patientId, episode.id, refreshTrigger, workPhaseId, appointmentId, requestedStep])} {...props} />;
}

/** This entry point intentionally has no booking, plan mutation or notification hooks. */
function PatientFlow({ patientId, patient, episode, workPhaseId, appointmentId, record, requestedStep, onManageAppointments }: Props) {
  const [unresolved, setUnresolved] = useState(false);
  const [ignoreTarget, setIgnoreTarget] = useState(false);
  const { id, caseTitle, chiefComplaint, assignedProviderId, assignedProviderName } = episode;
  const { data, status, retry } = useRemoteData<{ plan: EpisodeTreatmentPlanRecord }>(
    record ? null : `/api/episodes/${encodeURIComponent(id)}/treatment-plan`
  );
  const candidate = record ?? data?.plan;
  const plan = candidate?.episodeId === id && candidate.patientId === patientId ? candidate : undefined;
  // Only the latest documented state belongs on the chart. The projected outcome
  // and legacy tooth markings must never be merged into that examination.
  const latest = plan?.states?.at(-1);
  const loading = !record && status === 'loading';
  const code = requestedStep?.code, pool = requestedStep?.pool;
  const load = useCallback(async (signal: AbortSignal) => {
    const visits = await loadEpisodeVisits(patientId, id, signal);
    const matches = visits.filter(v => workPhaseId ? v.phase?.id === workPhaseId :
      appointmentId && !code ? v.appointmentId === appointmentId :
      code && v.item?.stepCode === code && (!pool || v.phase?.pool === pool));
    if (!ignoreTarget && (workPhaseId || code) && matches.length !== 1) {
      if (!signal.aborted) setUnresolved(true);
      throw new Error('A kiválasztott munkafázis nem található egyértelműen.');
    }
    const result = await loadFlowSnapshot({
      visits, treatment: caseTitle || chiefComplaint || 'Aktív kezelés', patientName: patient.nev || 'Beteg',
      provider: assignedProviderName, providerId: assignedProviderId,
      loadSlots: fetchPlannerSlots, loadMoreSlots: fetchMorePlannerSlots,
    }, signal);
    return { ...result, visits, initialVisitId: ignoreTarget ? undefined : matches[0]?.id };
  }, [patientId, id, patient.nev, caseTitle, chiefComplaint, assignedProviderId, assignedProviderName, code, pool, workPhaseId, appointmentId, ignoreTarget]);

  if (unresolved) return <div role="alert" className="tf-note">
    A kiválasztott munkafázis nem található egyértelműen a kezelés alkalmai között.{' '}
    <button className="underline" type="button" onClick={() => { setIgnoreTarget(true); setUnresolved(false); }}>Teljes terv megnyitása</button>
  </div>;
  return <>
    <FlowLoader load={load} dentalStatus={{
      patientId,
      ...(!latest && plan && {
        meglevoFogak: patient.meglevoFogak,
        meglevoImplantatumok: patient.meglevoImplantatumok,
        nemIsmertPoziciokbanImplantatum: patient.nemIsmertPoziciokbanImplantatum,
        nemIsmertPoziciokbanImplantatumRészletek: patient.nemIsmertPoziciokbanImplantatumRészletek,
      }),
      layers: latest?.layers,
      recordedOn: latest?.occurred_on,
      loading,
      retry: !loading && (!plan || (latest && !latest.layers)) ? retry : undefined,
      chartHref: newReviewHref(patientId, id),
    }} />
    {onManageAppointments && <button type="button" className="tf-btn mt-2" onClick={() => onManageAppointments()}>Időpontok előzményei</button>}
  </>;
}
