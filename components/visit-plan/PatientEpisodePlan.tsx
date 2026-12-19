'use client';

import { useCallback, useState } from 'react';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { patientPanelHref } from '@/lib/patient-navigation';
import type { Patient, PatientEpisode } from '@/lib/types';
import { FlowLoader } from './planner/flow/FlowWorkspace';
import { loadEpisodePlan } from './planner/flow/clinic';
import { loadFlowSnapshot } from './planner/flow/snapshot';
import { fetchPlannerSlots, fetchMorePlannerSlots } from './planner/live';

interface Props {
  canWrite: boolean;
  canEditScope: boolean;
  patientId: string;
  patient: Patient;
  episode: PatientEpisode;
  onManageAppointments?: (appointmentId?: string) => void;
  refreshTrigger?: number;
  appointmentId?: string;
  slotId?: string;
  /** The episode overview already fetches this clinical record. */
  record?: EpisodeTreatmentPlanRecord;
  workPhaseId?: string;
  requestedStep?: { code: string; pool?: string };
}

export function PatientEpisodePlan(props: Props) {
  const { patient, patientId, episode, refreshTrigger, workPhaseId, appointmentId, requestedStep, slotId } = props;
  if (episode.status !== 'open' || patient.halalDatum || (episode.patientId && episode.patientId !== patientId)) return null;
  return <PatientFlow key={JSON.stringify([patientId, episode.id, refreshTrigger, workPhaseId, appointmentId, requestedStep, slotId])} {...props} />;
}

function PatientFlow({ canWrite, canEditScope, patientId, patient, episode, workPhaseId, appointmentId, record, requestedStep, slotId, onManageAppointments }: Props) {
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
    const { visits, planRevisions, unassigned } = await loadEpisodePlan(patientId, id, signal);
    const matches = visits.filter(v => workPhaseId ? v.phase?.id === workPhaseId :
      appointmentId && !code ? v.appointmentId === appointmentId :
      code && v.item?.stepCode === code && (!pool || v.phase?.pool === pool));
    const detached = ignoreTarget ? [] : unassigned?.phases.filter(p => workPhaseId ? p.id === workPhaseId :
      appointmentId && !code ? p.appointmentId === appointmentId :
      code && p.code === code && (!pool || p.pool === pool)) ?? [];
    if (!ignoreTarget && (workPhaseId || code) && matches.length + detached.length !== 1) {
      if (!signal.aborted) setUnresolved(true);
      throw new Error('A kiválasztott munkafázis nem található egyértelműen.');
    }
    const selected = ignoreTarget || detached.length ? undefined : matches[0] ??
      (slotId && !appointmentId ? visits.find(v => v.status === 'open') : undefined);
    const linkedOpening = slotId && selected?.status === 'open' ? { slotId, visitId: selected.id } : undefined;
    const result = await loadFlowSnapshot({
      visits, treatment: caseTitle || chiefComplaint || 'Aktív kezelés', patientName: patient.nev || 'Beteg',
      provider: assignedProviderName, providerId: assignedProviderId,
      linkedOpening,
      loadSlots: fetchPlannerSlots, loadMoreSlots: fetchMorePlannerSlots,
    }, signal);
    return { ...result, visits, planRevisions, initialVisitId: selected?.id, slotId: linkedOpening?.slotId,
      unassigned: unassigned && { ...unassigned, selectedPhaseId: detached[0]?.id } };
  }, [patientId, id, patient.nev, caseTitle, chiefComplaint, assignedProviderId, assignedProviderName, code, pool, workPhaseId, appointmentId, slotId, ignoreTarget]);

  if (unresolved) return <div role="alert" className="tf-note">
    A kiválasztott munkafázis nem található egyértelműen a kezelés alkalmai között.{' '}
    <button className="underline" type="button" onClick={() => { setIgnoreTarget(true); setUnresolved(false); }}>Teljes terv megnyitása</button>
  </div>;
  return <>
    <FlowLoader load={load} devices={plan?.devices} canEditScope={canEditScope} targets={canWrite ? [{ patientId, episodeId: id }] : undefined}
      onManage={onManageAppointments} dentalStatus={{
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
      chartHref: patientPanelHref(patientId, 'exam', { episodeId: id, appointmentId, newReview: '1' }, 'adatfelulvizsgalat'),
    }} />
  </>;
}
