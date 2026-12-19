'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ClipboardList, Wrench, RotateCcw, Target } from 'lucide-react';
import { EpisodeTreatmentPlanEditor } from '@/components/EpisodeTreatmentPlanEditor';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { useRemoteData } from '@/hooks/useRemoteData';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { episodeDevices } from '@/lib/episode-overview';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';

export function FlowClinicalPlan({ patientId, episodeId, section, canEdit }: {
  patientId: string;
  episodeId: string;
  section: 'clinical' | 'financing';
  canEdit: boolean;
}) {
  const router = useRouter();
  const url = treatmentPlannerHref(patientId, episodeId);
  const [state, setState] = useState({ dirty: false, saving: false });
  useUnsavedNavigation(state);
  const clinical = useRemoteData<ClinicalWorkspace>('/api/patients/' + encodeURIComponent(patientId) + '/prosthesis-lifecycle');
  const data = clinical.data;
  if (!data) return <RemoteDataState status={clinical.status} label="A kezelés" onRetry={clinical.retry}>{null}</RemoteDataState>;
  if (!data.episodes.some(e => e.id === episodeId)) return <p role="alert">Ez a kezelés nem tartozik a beteghez.</p>;
  const devices = episodeDevices(data, episodeId);
  const repairs = data.repairs.filter(r => r.episode_id === episodeId);
  const repair = repairs.length === 1 && devices.every(p => p.episode_id !== episodeId) ? repairs[0] : undefined;

  return <div className="mx-auto max-w-6xl space-y-4">
    {section === 'clinical' && (canEdit || !devices.length) && <div className="flex flex-wrap items-center justify-between gap-3">
      {!devices.length && <p className="text-sm text-slate-600 dark:text-slate-300">Még nincs kapcsolt fogpótlás.</p>}
      {canEdit && <div className="flex flex-wrap gap-2">
        <Link prefetch={false} href={url + '&action=register'} className="tf-btn"><ClipboardList />Fogpótlás felvétele</Link>
        {devices.some(p => p.origin === 'local' && p.episode_id === episodeId) && !!data.states?.length &&
          <Link prefetch={false} href={url + '&action=set_goal'} className="tf-btn"><Target />Kiindulási státusz társítása</Link>}
        {data.prostheses.some(p => p.delivery_date) && <>
          <Link prefetch={false} href={url + '&action=remake'} className="tf-btn"><RotateCcw />Újrakészítés</Link>
          <Link prefetch={false} href={url + '&action=repair'} className="tf-btn"><Wrench />Javítás indítása</Link></>}
      </div>}
    </div>}
    <EpisodeTreatmentPlanEditor key={episodeId + section} episodeId={episodeId} unified
      flowSection={section} canEdit={canEdit} repair={repair}
      onStateChange={setState} onClose={() => router.replace(url)} />
  </div>;
}
