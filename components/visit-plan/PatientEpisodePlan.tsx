'use client';

import { useRemoteData } from '@/hooks/useRemoteData';
import type { EpisodeTreatmentPlanRecord } from '@/lib/episode-treatment-plan';
import { episodeAnamnesisHref, newReviewHref } from '@/lib/episode-overview';
import type { Patient, PatientEpisode } from '@/lib/types';
import { EpisodePathwayEditor } from '../EpisodePathwayEditor';
import { EpisodeStepsManager } from '../EpisodeStepsManager';

interface Props {
  patientId: string;
  patient: Patient;
  episode: PatientEpisode;
  canEditSettings: boolean;
  onSettingsChanged: () => void;
  onManageAppointments: (appointmentId?: string) => void;
  onStepChanged?: () => void;
  refreshTrigger?: number;
  focused?: boolean;
  workPhaseId?: string;
  requestedStep?: { code: string; pool?: string };
  appointmentId?: string;
}

/** The patient chart and the standalone planner share the same permissions,
 * visit editor, validation, booking callbacks and episode-specific settings. */
export function PatientEpisodePlan({
  patientId, patient, episode, canEditSettings, onSettingsChanged, focused, ...rest
}: Props) {
  const active = episode.status === 'open' && !patient.halalDatum;
  const { data, status, retry } = useRemoteData<{plan: EpisodeTreatmentPlanRecord}>(
    active ? `/api/episodes/${episode.id}/treatment-plan` : null
  );
  if (!active) return null;
  const plan = data?.plan?.episodeId === episode.id && data.plan.patientId === patientId ? data.plan : undefined;
  // The endpoint returns the patient's actual states in clinical order, already
  // replayed. Never display the projected outcome or silently merge two exams.
  const latest = plan?.states?.at(-1);
  const legacy = !latest && !!plan;
  return <EpisodeStepsManager
    key={episode.id}
    planner
    presentation="workspace"
    patientId={patientId}
    patientName={patient.nev ?? undefined}
    clinicalTreatments={plan?.clinicalPlan?.treatments}
    dentalStatus={{
      patientId,
      ...(legacy && {
        meglevoFogak: patient.meglevoFogak,
        meglevoImplantatumok: patient.meglevoImplantatumok,
        nemIsmertPoziciokbanImplantatum: patient.nemIsmertPoziciokbanImplantatum,
        nemIsmertPoziciokbanImplantatumRészletek: patient.nemIsmertPoziciokbanImplantatumRészletek,
      }),
      layers: latest?.layers,
      recordedOn: latest?.occurred_on,
      loading: status === 'loading',
      retry: status !== 'loading' && (!plan || (latest && !latest.layers)) ? retry : undefined,
      chartHref: episode.status==='open' ? newReviewHref(patientId,episode.id) : episodeAnamnesisHref(patientId,episode.id),
    }}
    episodeId={episode.id}
    caseTitle={episode.caseTitle || episode.chiefComplaint}
    carePathwayId={episode.carePathwayId ?? null}
    carePathwayName={episode.carePathwayName}
    episodePathways={episode.episodePathways}
    assignedProviderId={episode.assignedProviderId}
    assignedProviderName={episode.assignedProviderName}
    showProvider={focused}
    canEditProvider={!!focused && canEditSettings}
    canEditPalette={canEditSettings}
    onProviderChanged={onSettingsChanged}
    settingsPanel={focused && canEditSettings ? (
      <EpisodePathwayEditor
        episodeId={episode.id}
        patientId={patientId}
        carePathwayId={episode.carePathwayId}
        carePathwayName={episode.carePathwayName}
        treatmentTypeId={episode.treatmentTypeId}
        onSaved={onSettingsChanged}
        compact
      />
    ) : undefined}
    {...rest}
  />;
}
