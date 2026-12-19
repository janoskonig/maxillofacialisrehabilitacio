'use client';

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
  CalendarClock, CalendarDays, FolderOpen, LayoutDashboard, ListChecks, MessageCircle,
  Pencil, Stethoscope, User, HeartPulse,
} from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { PatientForm } from '@/components/PatientForm';
import { PatientEpisodeForm } from '@/components/PatientEpisodeForm';
import { PatientDemographics } from '@/components/PatientDemographics';
import { KezeloorvosDelegationWidget } from '@/components/KezeloorvosDelegationWidget';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { useRemoteData } from '@/hooks/useRemoteData';
import { canNavigateAway, useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { episodeOverviewHref } from '@/lib/episode-overview';
import { treatmentPlannerHref, treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import type { AuthUser } from '@/lib/auth';
import type { Patient, PatientEpisode } from '@/lib/types';

const loading = () => <p role="status">Betöltés…</p>;
const PatientCommunicationTab = dynamic(() => import('@/components/PatientCommunicationTab').then(m => m.PatientCommunicationTab), { loading });
const EpisodeClinicalReviewPanel = dynamic(() => import('@/components/episode-overview/EpisodeClinicalReviewPanel').then(m => m.EpisodeClinicalReviewPanel), { loading });
const OHIP14Section = dynamic(() => import('@/components/OHIP14Section').then(m => m.OHIP14Section), { loading });

type Props = {
  patientId: string;
  patient: Patient;
  user: AuthUser;
  episodeId: string | null;
  onPatientChange: (patient: Patient) => void;
};

function chartUrl(patientId: string, episodeId?: string | null, tab?: string) {
  const params = new URLSearchParams();
  if (tab) { params.set('edit', '1'); params.set('tab', tab); }
  if (episodeId) params.set('episodeId', episodeId);
  return '/patients/' + encodeURIComponent(patientId) + '/view' + (params.size ? '?' + params : '');
}

function episodeName(ep: PatientEpisode) {
  const day = new Date(ep.openedAt);
  return [ep.caseTitle || ep.chiefComplaint || 'Kezelés',
    Number.isFinite(day.getTime()) && day.toLocaleDateString('hu-HU',{timeZone:'Europe/Budapest'}),
    ep.status === 'open' ? 'Aktív' : ep.status === 'closed' ? 'Lezárt' : 'Szünetel'].filter(Boolean).join(' · ');
}

function ClinicalEditor({ patientId, episode, hasOpen, deceased, onCreated }: {
  patientId: string; episode?: PatientEpisode; hasOpen: boolean; deceased: boolean; onCreated: (id: string) => void;
}) {
  const [clinical, setClinical] = useState({ dirty: false, saving: false });
  const [creating, setCreating] = useState({ dirty: false, saving: false });
  const [ohipDirty, setOhipDirty] = useState(false);
  const writable = !!episode && episode.status === 'open' && !deceased;
  useUnsavedNavigation({
    dirty: clinical.dirty || ohipDirty || creating.dirty,
    saving: clinical.saving || creating.saving,
    message: ohipDirty ? 'Az OHIP-14 válaszai még nincsenek mentve. Elveted a mentetlen módosításokat?' :
      'A legutóbbi módosítások még nincsenek mentve. Elveted őket?',
  });

  return <div className="min-w-0 space-y-5">
    {deceased && <p className="card">Az ellátás lezárult.</p>}
    {!deceased && !writable && <section className="card space-y-3">
      <p>{episode ? 'A kiválasztott epizód nem aktív.' : 'Vizsgálat rögzítéséhez nyiss epizódot.'}</p>
      {hasOpen ? <p>Új lelethez válassz aktív kezelést a lap tetején.</p> :
        <PatientEpisodeForm patientId={patientId} embedded={!episode} onEpisodeCreated={ep => onCreated(ep.id)}
          onStateChange={setCreating} />}
    </section>}
    {episode && <>
      <EpisodeClinicalReviewPanel chartEdit patientId={patientId} episodeId={episode.id} states={[]}
        canEdit={writable} onSaved={() => { /* The panel reloads the finalized review. */ }}
        onStateChange={setClinical} />
      <section id="section-ohip14" className="card scroll-mt-24">
        <OHIP14Section patientId={patientId} episodeId={episode.id} isViewOnly={!writable} onDirtyChange={setOhipDirty} />
      </section>
    </>}
  </div>;
}

export function PatientChartEditor({ patient, patientId, user, episodeId, onPatientChange }: Props) {
  const router = useRouter();
  const search = useSearchParams();
  const tab = search.get('tab') || 'torzsadatok';
  const clinical = tab === 'anamnezis';
  const documents = tab === 'adminisztracio';
  const authorized = patientId === patient.id && !user.restrictedView &&
    ['admin','fogpótlástanász','beutalo_orvos'].includes(user.role);
  const query = useRemoteData<{ episodes: PatientEpisode[] }>(authorized ? '/api/patients/' + encodeURIComponent(patientId) + '/episodes' : null);
  if (!authorized) return null;
  const episodes = (query.data?.episodes || []).filter(ep => ep.patientId === patientId);
  const open = episodes.filter(ep => ep.status === 'open');
  const current = episodeId ? episodes.find(ep => ep.id === episodeId) : open.length === 1 ? open[0] : undefined;
  const selection = current?.id ?? episodeId;
  const overview = chartUrl(patientId, selection);
  const planner = treatmentPlannerHref(patientId, selection);
  const care = treatmentWorkspaceHref(patientId, selection);
  const needsSelection = !current && (!!episodeId || open.length > 1);
  const tabs = [
    { label: 'Áttekintés', icon: LayoutDashboard, href: overview },
    { label: 'Terv és időpontok', icon: CalendarClock, href: planner },
    { label: 'Törzsadatok', icon: User, id: 'torzsadatok' },
    { label: 'Anamnézis és vizsgálat', icon: Stethoscope, id: 'anamnezis' },
    { label: 'Kezelés menete', icon: ListChecks, href: episodeOverviewHref(patientId, selection) },
    { label: 'Fogpótlások és gondozás', icon: HeartPulse, href: care + (selection ? '&' : '?') + 'view=prostheses#fogpotlasok' },
    { label: 'Kommunikáció', icon: MessageCircle, id: 'kommunikacio' },
    { label: 'Dokumentumok és adminisztráció', icon: FolderOpen, id: 'adminisztracio' },
  ];
  const changeEpisode = async (value: string) => {
    if (await canNavigateAway()) router.push(chartUrl(patientId, value, tab));
  };
  return <AppShell title="Betegkarton · Szerkesztés" authenticatedUser={user} backTo={overview} maxWidth="full"
    actions={<>
      <Link prefetch={false} href={overview} className="btn-secondary inline-flex items-center gap-2">
        <LayoutDashboard size={16}/> Vissza a kartonhoz
      </Link>
      {!patient.halalDatum && <Link prefetch={false} href={planner} className="btn-primary inline-flex items-center gap-2" aria-label="Kezeléstervező">
        <CalendarDays size={16}/><span className="hidden sm:inline">Kezeléstervező</span>
      </Link>}
    </>}>
    <div className="mx-auto min-w-0 max-w-[1480px] space-y-4 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-bold sm:text-2xl">{patient.nev || 'Névtelen beteg'}</h1>
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-3 py-1 text-xs font-semibold text-teal-900">
              <Pencil size={13} aria-hidden/>Szerkesztési mód
            </span>
          </div>
          <PatientDemographics patient={patient} className="mt-1 flex flex-wrap gap-3 text-sm text-slate-600 dark:text-slate-300" />
        </div>
        <div className="min-w-0 max-w-full sm:max-w-md">
          <RemoteDataState status={query.status} label="Az epizódok" onRetry={query.retry}>
            {episodes.length > 0 ? <label className="block text-xs font-medium">
              Kezelési epizód
              <select value={current?.id || ''} className="form-input mt-1 min-h-11 w-full text-sm" onChange={e => void changeEpisode(e.target.value)}>
                {!current && <option value="" disabled>{open.length ? 'Válassz kezelést' : 'Nincs aktív epizód'}</option>}
                {episodes.map(ep => <option key={ep.id} value={ep.id}>{episodeName(ep)}</option>)}
              </select>
            </label> : <span className="text-sm">Nincs megnyitott epizód.</span>}
          </RemoteDataState>
        </div>
      </header>
      <nav aria-label="Betegkarton szerkesztése" className="flex flex-wrap gap-x-2 border-b border-slate-300 text-sm dark:border-slate-700">
        {tabs.map(({label, icon: Icon, href, id}) => <Link key={label} prefetch={false}
          className={'flex min-h-11 items-center gap-1.5 border-b-2 px-1 py-2 font-medium hover:text-teal-700 ' +
            (tab === id ? 'border-teal-700 text-teal-800 dark:text-teal-300' : 'border-transparent')}
          aria-current={tab === id ? 'page' : undefined} href={href || chartUrl(patientId, selection, id)}>
          <Icon size={16} aria-hidden />{label}
        </Link>)}
      </nav>
      {tab === 'kommunikacio' ? <PatientCommunicationTab patientId={patientId} patientName={patient.nev || null}
        patientEmail={patient.email || null} userRole={user.role} /> :
        (clinical || documents) && query.status !== 'success' ? null :
        (clinical || documents) && needsSelection ? <p role="alert" className="card">
          {episodeId ? 'Ez a kezelés nem található a beteg kartonján.' : 'Válassz epizódot a szerkesztéshez.'}
        </p> :
        clinical ? <ClinicalEditor key={current?.id || 'new'} patientId={patientId} episode={current} hasOpen={open.length > 0} deceased={!!patient.halalDatum}
          onCreated={id => { query.retry(); router.replace(chartUrl(patientId, id, 'anamnezis')); }} /> :
        <>
          {!documents && <div className="card">
            <KezeloorvosDelegationWidget patientId={patientId} canAssign={user.role === 'admin' || user.role === 'fogpótlástanász'}/>
          </div>}
          <PatientForm key={documents ? 'docs-' + selection : 'profile'} patient={patient} episodeId={current?.id}
            onSave={onPatientChange} onPatientRefreshed={onPatientChange} onCancel={() => router.push(overview)}
            showOnlySections={documents ? ['adminisztracio'] : ['alapadatok','szemelyes','beutalo']}
            highlightDocumentId={documents ? search.get('documentId') : null} />
        </>}
    </div>
  </AppShell>;
}
