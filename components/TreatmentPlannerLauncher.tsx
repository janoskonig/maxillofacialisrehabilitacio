'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CalendarDays, ChevronRight, Search, X } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { episodeOverviewHref } from '@/lib/episode-overview';
import type { PatientEpisode } from '@/lib/types';

export type PatientMatch = {
  id: string;
  nev: string | null;
  szuletesiDatum?: string | null;
  kezeleoorvos?: string | null;
  halalDatum?: string | null;
};

const rowStyle = 'flex min-h-12 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500 dark:hover:bg-blue-950/40';
const actionStyle = 'text-sm font-medium text-medical-primary hover:underline dark:text-blue-300';
const date = (iso: string) => new Date(iso).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest' });

type SelectPatient = (patient: PatientMatch, episode?: PatientEpisode) => void;

function ActiveTreatments({ patient, onBook, requireEpisode }: { patient: PatientMatch; onBook?: SelectPatient; requireEpisode?: boolean }) {
  const { data, status, retry } = useRemoteData<{ episodes: PatientEpisode[] }>(
    patient.halalDatum ? null : `/api/patients/${patient.id}/episodes`
  );
  if (patient.halalDatum) return <p>Az ellátás lezárult.</p>;
  if (status === 'loading') return <p>Aktív kezelések betöltése…</p>;
  if (status === 'error' || !Array.isArray(data?.episodes)) return <p>A kezelések nem tölthetők be. <button type="button" className={actionStyle} onClick={retry}>Újra</button></p>;
  const episodes = data.episodes.filter(ep => ep.patientId === patient.id && ep.status === 'open');
  if (onBook && (episodes.length || !requireEpisode)) return <div className="space-y-2" aria-label="Kezelés kiválasztása">
    {episodes.map(ep => <button key={ep.id} type="button" className={rowStyle} onClick={() => onBook(patient, ep)}>
      <span className="text-left">
        <strong className="block">{ep.caseTitle || ep.chiefComplaint || ep.carePathwayName || 'Aktív kezelés'}</strong>
        <span className="text-xs">{[ep.assignedProviderName, ep.openedAt && date(ep.openedAt)].filter(Boolean).join(' · ')}</span>
      </span>
      <ArrowRight className="h-4 w-4" aria-hidden />
    </button>)}
    {!requireEpisode && <button type="button" className={rowStyle} onClick={() => onBook(patient)}>
      Kezeléstől független időpont <ArrowRight className="h-4 w-4" aria-hidden />
    </button>}
  </div>;
  if (!episodes.length) return <p className="flex flex-wrap justify-between gap-2">
    Nincs aktív kezelés.
    <Link prefetch={false} href={episodeOverviewHref(patient.id) + '?new=1'} className={actionStyle}>Kezelés indítása a kartonon</Link>
  </p>;

  return <ul aria-label="Aktív kezelések" className="divide-y divide-gray-100 dark:divide-gray-800">
    {episodes.map(ep => <li key={ep.id}>
      <Link prefetch={false} href={treatmentPlannerHref(patient.id, ep.id)} className={rowStyle}>
        <span>
          <strong className="block font-medium text-gray-900 dark:text-gray-100">{ep.caseTitle || ep.chiefComplaint || ep.carePathwayName || 'Aktív kezelés'}</strong>
          <span className="text-xs">{[ep.assignedProviderName, ep.openedAt && date(ep.openedAt)].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 font-medium text-medical-primary dark:text-blue-300">
          Tervező<ArrowRight className="h-4 w-4" aria-hidden />
        </span>
      </Link>
    </li>)}
  </ul>;
}

export function TreatmentPlannerLauncher({ onBook, requireEpisode }: { onBook?: SelectPatient; requireEpisode?: boolean } = {}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [patient, setPatient] = useState<PatientMatch | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const term = query.trim();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term), 250);
    return () => clearTimeout(timer);
  }, [term]);

  const params = new URLSearchParams({ q: term, limit: '8', sort: 'nev', direction: 'asc' });
  const { data, status, retry } = useRemoteData<{ patients: PatientMatch[]; total: number }>(
    term.length >= 2 && term === debounced ? `/api/patients?${params}` : null
  );
  const clear = () => {
    if (patient) setPatient(null);
    else setQuery('');
    input.current?.focus();
  };

  return <section aria-label={onBook ? 'Beteg kiválasztása' : 'Kezeléstervező'}
    className="rounded-xl border border-blue-100 bg-white p-4 text-sm text-gray-600 shadow-sm dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300"
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); clear(); } }}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        <span className="rounded-lg bg-blue-50 p-2 text-medical-primary dark:bg-blue-950 dark:text-blue-300"><CalendarDays className="h-5 w-5" aria-hidden /></span>
        <div>
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">{onBook ? 'Beteg kiválasztása' : 'Kezeléstervező'}</h2>
          <p className="text-xs">{patient
            ? [patient.szuletesiDatum && date(patient.szuletesiDatum), patient.kezeleoorvos].filter(Boolean).join(' · ') || patient.nev
            : onBook ? 'Keress név vagy TAJ-szám szerint.' : 'Kezelési terv és időpontok egy helyen'}</p>
        </div>
      </div>
      <div className="relative flex items-center sm:w-1/2 sm:max-w-md">
        <Search className="pointer-events-none absolute left-3 h-4 w-4 text-gray-500" aria-hidden />
        <input ref={input} type="search" autoComplete="off" placeholder="Név vagy TAJ-szám" aria-label={onBook ? 'Beteg keresése a foglaláshoz' : 'Beteg keresése a tervezőhöz'}
          className="w-full rounded-lg border border-gray-300 bg-transparent py-2.5 pl-9 pr-10 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/25 dark:border-gray-700 [&::-webkit-search-cancel-button]:hidden"
          value={patient ? patient.nev || 'Névtelen beteg' : query}
          onChange={e => { setPatient(null); setQuery(e.target.value); }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'Enter') results.current?.querySelector<HTMLElement>('button, a')?.focus();
          }} />
        {(query || patient) && <button type="button" onClick={clear} className="absolute right-0 p-3 hover:text-medical-primary"
          aria-label={patient ? 'Vissza a találatokhoz' : 'Keresés törlése'}><X className="h-4 w-4" /></button>}
      </div>
    </div>
    {(term || patient) && <div ref={results} aria-live="polite" className="mt-3 border-t border-gray-100 pt-3 dark:border-gray-800">
      {patient ? <ActiveTreatments patient={patient} onBook={onBook} requireEpisode={requireEpisode} />
        : term.length < 2 ? <p>Írj be legalább két karaktert.</p>
        : status === 'loading' ? <p>Keresés…</p>
        : status === 'error' ? <p>A keresés sikertelen. <button type="button" className={actionStyle} onClick={retry}>Újra</button></p>
        : !data?.patients.length ? <p>Nincs találat.</p>
        : <>
          <ul aria-label="Találatok" className="max-h-60 divide-y divide-gray-100 overflow-y-auto dark:divide-gray-800">
            {data.patients.map(match => <li key={match.id}>
              <button type="button" className={rowStyle} onClick={() => { setPatient(match); input.current?.focus(); }}>
                <span className="flex flex-wrap items-baseline gap-x-3">
                  <strong className="font-medium text-gray-900 dark:text-gray-100">{match.nev || 'Névtelen beteg'}</strong>
                  <span className="text-xs">{[match.szuletesiDatum && date(match.szuletesiDatum), match.kezeleoorvos].filter(Boolean).join(' · ')}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
              </button>
            </li>)}
          </ul>
          {data.total > data.patients.length && <p className="mt-2 text-xs">{data.total} találatból az első {data.patients.length} látható. Pontosítsd a keresést.</p>}
        </>}
    </div>}
  </section>;
}
