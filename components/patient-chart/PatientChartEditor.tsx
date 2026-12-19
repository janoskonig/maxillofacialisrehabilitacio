'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { History } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PatientForm } from '@/components/PatientForm';
import { KezeloorvosDelegationWidget } from '@/components/KezeloorvosDelegationWidget';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { useRemoteData } from '@/hooks/useRemoteData';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { patientPanelHref } from '@/lib/patient-navigation';
import type { BeforeLeave } from '@/components/layout/AppShell';
import type { AuthUser } from '@/lib/auth';
import type { Patient, PatientEpisode } from '@/lib/types';

const PatientHistory = dynamic(() => import('@/components/PatientHistory').then(m => m.PatientHistory), {
  loading: () => <p role="status">Előzmények betöltése…</p>,
});

type Props = {
  patientId: string;
  patient: Patient;
  user: AuthUser;
  episodeId: string | null;
  documents: boolean;
  onPatientChange: (patient: Patient) => void;
  onCompletenessChange: () => void;
  beforeLeaveRef: React.MutableRefObject<BeforeLeave | null>;
};

function episodeName(ep: PatientEpisode) {
  const day = new Date(ep.openedAt);
  return [ep.caseTitle || ep.chiefComplaint || 'Kezelés',
    Number.isFinite(day.getTime()) && day.toLocaleDateString('hu-HU',{timeZone:'Europe/Budapest'}),
    ep.status === 'open' ? 'Aktív' : ep.status === 'closed' ? 'Lezárt' : 'Szünetel'].filter(Boolean).join(' · ');
}

/** The chart owns navigation, patient identity and the guard for leaving these forms. */
export function PatientChartEditor({ patient, patientId, user, episodeId, documents, onPatientChange,
  onCompletenessChange, beforeLeaveRef }: Props) {
  const router = useRouter();
  const [historyOpen, setHistoryOpen] = useState(false);
  const search = useSearchParams();
  const authorized = patientId === patient.id && !user.restrictedView &&
    ['admin','fogpótlástanász','beutalo_orvos'].includes(user.role);
  const query = useRemoteData<{ episodes: PatientEpisode[] }>(
    authorized && documents ? '/api/patients/' + encodeURIComponent(patientId) + '/episodes' : null,
  );
  if (!authorized) return null;
  const episodes = (query.data?.episodes || []).filter(ep => ep.patientId === patientId);
  const open = episodes.filter(ep => ep.status === 'open');
  const current = episodeId ? episodes.find(ep => ep.id === episodeId) : open.length === 1 ? open[0] : undefined;
  const selection = documents ? current?.id ?? episodeId : episodeId;
  const needsSelection = documents && !current && (!!episodeId || open.length > 1);
  const changeEpisode = async (id: string) => {
    if (await canNavigateAway()) router.push(patientPanelHref(patientId, 'documents', {episodeId: id}));
  };
  return <div className="space-y-4">
    {documents ? <RemoteDataState status={query.status} label="Az epizódok" onRetry={query.retry}>
      {episodes.length > 0 && <label className="block text-xs font-medium sm:max-w-md">
        Kezelési epizód
        <select value={current?.id || ''} className="form-input mt-1 min-h-11 w-full text-sm" onChange={e => void changeEpisode(e.target.value)}>
          {!current && <option value="" disabled>{open.length ? 'Válassz kezelést' : 'Nincs aktív epizód'}</option>}
          {episodes.map(ep => <option key={ep.id} value={ep.id}>{episodeName(ep)}</option>)}
        </select>
      </label>}
    </RemoteDataState> : <div className="card">
      <KezeloorvosDelegationWidget patientId={patientId} canAssign={user.role === 'admin' || user.role === 'fogpótlástanász'}/>
    </div>}
    {documents && query.status !== 'success' ? null : needsSelection ? <p role="alert" className="card">
      {episodeId ? 'Ez a kezelés nem található a beteg kartonján.' : 'Válassz epizódot a dokumentumokhoz.'}
    </p> :
      <PatientForm key={documents ? 'docs-' + selection : 'profile'} patient={patient} episodeId={selection}
        beforeLeaveRef={beforeLeaveRef} onCompletenessChange={onCompletenessChange}
        onSave={onPatientChange} onPatientRefreshed={onPatientChange}
        onCancel={() => router.push(patientPanelHref(patientId, 'overview', {episodeId: selection}))}
        showOnlySections={documents ? ['adminisztracio'] : ['alapadatok','szemelyes','beutalo']}
        clinicalReviewId={documents ? search.get('clinicalReviewId') : null}
        highlightDocumentId={documents ? search.get('documentId') : null} />}
    {!documents && <>
      <button type="button" className="btn-secondary inline-flex min-h-11 items-center gap-2"
        aria-expanded={historyOpen} aria-controls="profile-history" onClick={() => setHistoryOpen(open => !open)}>
        <History size={16} /> {historyOpen ? 'Életút bezárása' : 'Életút'}
      </button>
      <div id="profile-history">{historyOpen && <PatientHistory patientId={patientId}/>}</div>
    </>}
  </div>;
}
