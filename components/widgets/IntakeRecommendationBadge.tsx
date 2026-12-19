'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, CalendarClock, Check, RefreshCw, Search, Undo2 } from 'lucide-react';
import { IntakeSelectionDialog } from './IntakeSelectionDialog';
import { MAX_INTAKE_SELECTION, type IntakeCompletedRow, type IntakeQueueRow, type IntakeEstimate, type IntakeRecommendationResponse } from '@/lib/forecast-types';
import type { PatientScope } from '@/lib/patient-list-filters';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';

const dateFormat = new Intl.DateTimeFormat('hu-HU', {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
});

function dates(estimate: IntakeEstimate) {
  const { earliest, latest } = estimate;
  const first = dateFormat.format(new Date(earliest));
  if (earliest === latest) return first;
  const last = dateFormat.format(new Date(latest));
  return first + ' – ' + (earliest.slice(0, 4) === latest.slice(0, 4) ? last.replace(/^\d{4}\.\s*/, '') : last);
}

function waitLabel(estimate: IntakeEstimate | null) {
  if (!estimate) return 'Nem becsülhető';
  const { minDays, maxDays } = estimate;
  if (!maxDays) return 'Akár most';
  if (!minDays) return maxDays < 7 ? 'Egy héten belül' : `Kb. ${Math.ceil(maxDays / 7)} héten belül`;
  if (maxDays < 14) return `Kb. ${minDays === maxDays ? minDays : minDays + '–' + maxDays} nap múlva`;
  const min = Math.max(1, Math.round(minDays / 7));
  const max = Math.round(maxDays / 7);
  return `Kb. ${min === max ? min : min + '–' + max} hét múlva`;
}

function useIntake(scope: PatientScope, details: boolean, refreshKey = 0) {
  const [data, setData] = useState<IntakeRecommendationResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    setRefreshing(true);
    if (!details) setData(null);
    async function load() {
      try {
        const response = await fetch(`/api/recommendations/intake?scope=${scope}${details ? '&details=1' : ''}`, {
          signal, credentials: 'include', cache: 'no-store',
        });
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (typeof result?.waitingCount !== 'number' || !('estimate' in result)) throw new Error();
        if (!signal.aborted) setData(result);
      } catch {
        if (!signal.aborted) { setFailed(true); setData(null); }
      } finally {
        if (!signal.aborted) setRefreshing(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [scope, details, refreshKey, revision]);
  return { data, failed, refreshing, reload: () => setRevision(v => v + 1) };
}

function Retry({ reload }: { reload: () => void }) {
  return <div role="alert" className="text-sm text-gray-600 dark:text-gray-300">
    A várólista nem tölthető be. <button type="button" className="font-medium underline" onClick={reload}>Újrapróbálás</button>
  </div>;
}

export function IntakeRecommendationBadge({ scope, refreshKey }: { scope: PatientScope; refreshKey: number }) {
  const { data, failed, reload } = useIntake(scope, false, refreshKey);
  if (failed) return <Retry reload={reload} />;
  if (!data) return <div role="status" className="py-3 text-sm text-gray-500">Várakozási idő számítása…</div>;

  const personal = data.viewMode === 'PERSONAL';
  return (
    <Link href={personal ? '/treatment-plans?scope=mine' : '/treatment-plans?scope=all'}
      className="flex items-center gap-2 rounded-xl border border-teal-200 sm:gap-3 bg-teal-50 px-3 py-2.5 text-sm text-teal-950 hover:border-teal-500 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-100 sm:px-4">
      <CalendarClock className="hidden h-5 w-5 shrink-0 sm:block" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col items-baseline gap-x-3 sm:flex-row sm:flex-wrap">
        <span className="text-xs sm:text-sm">Új beteg kezelése{personal ? ' nálad' : <span className="hidden sm:inline"> a csapatnál</span>}</span>
        <strong>{waitLabel(data.estimate)}</strong>
        {data.estimate && <span className="hidden text-xs text-teal-800 dark:text-teal-200 lg:inline">{dates(data.estimate)}</span>}
      </span>
      <span className="shrink-0 text-xs font-medium sm:text-sm">Várólista · {data.waitingCount} fő</span>
      <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
    </Link>
  );
}

export function IntakeWaitingList({ readOnly = false }: { readOnly?: boolean }) {
  const [scope, setScope] = useState<PatientScope>(() =>
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('scope') === 'mine' ? 'mine' : 'all');
  const { data, failed, reload, refreshing } = useIntake(scope, true);
  if (failed) return <Retry reload={reload} />;
  if (!data) return <p role="status" className="text-sm">Várólista betöltése…</p>;

  const personal = data.viewMode === 'PERSONAL';
  return (
    <section className="space-y-3" aria-label="Kezdésre váró betegek">
      <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-gray-900 sm:p-5">
        <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1">
          <h2 className="col-span-2 text-sm font-medium text-gray-700 dark:text-gray-300 sm:col-span-1">
            {personal ? 'Mikor kezdheted el egy ma felvett beteg kezelését?' : 'Mikor kezdődhet egy ma felvett beteg kezelése?'}
          </h2>
          <div className="col-span-2 col-start-1 min-[370px]:col-span-1 sm:row-start-2">
            <p className="text-xl font-semibold text-medical-primary dark:text-teal-300 sm:text-2xl">{waitLabel(data.estimate)}</p>
            <p className="mt-0.5 text-xs sm:text-sm">{data.estimate ? dates(data.estimate) : 'Nincs elérhető kezelőorvos a számításhoz.'}</p>
          </div>
          {data.canUsePersonal && (
            <div role="group" aria-label="Új beteg kezelőorvosa" className="flex w-fit rounded-lg border border-gray-200 p-0.5 dark:border-gray-700 sm:col-start-2 sm:row-span-2 sm:row-start-1">
              {(['all', 'mine'] as const).map(value => (
                <button key={value} type="button" aria-pressed={scope === value} onClick={() => setScope(value)}
                  className={`min-h-10 rounded-md px-2 text-xs font-medium sm:px-3 sm:text-sm ${scope === value ? 'bg-medical-primary text-white' : 'text-gray-600 dark:text-gray-300'}`}>
                  {value === 'all' ? 'Csapat' : 'Saját'}
                </button>
              ))}
            </div>
          )}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-gray-100 pt-2 dark:border-gray-800 sm:mt-4 sm:grid-cols-4 sm:pt-4">
          {[
            ['Kezdésre vár', data.waitingCount], ['Időponttal', data.bookedCount],
            ['Kezelés alatt', data.activeCount], ['Akadály miatt vár', data.blockedCount],
          ].map(([label, count]) => (
            <div className="flex flex-row-reverse items-baseline justify-end gap-x-1.5 sm:flex-col-reverse" key={label}>
              <dt className="text-xs text-gray-600 dark:text-gray-400 max-sm:lowercase">{label}</dt>
              <dd className="shrink-0 text-sm font-semibold tabular-nums sm:text-lg">{count} fő</dd>
            </div>
          ))}
        </dl>
        {data.overdueCount > 0 && <p className="mt-3 text-sm text-amber-800 dark:text-amber-300">
          {data.overdueCount} kezelés túllépte a {data.maxWeeks} hetet. Ezekkel az utolsó lefoglalt munkafázisig számolunk, így a várakozás hosszabb lehet.
        </p>}
        <details className="mt-2 text-sm text-gray-600 dark:text-gray-300">
          <summary className="cursor-pointer font-medium text-medical-primary dark:text-teal-300">Hogyan számolunk?</summary>
          <div className="mt-2 max-w-3xl space-y-2">
            <p>A csapatban {data.doctorCount} orvossal számolunk. Egy orvos egyszerre {data.parallelPerDoctor} beteget kezel, egy kezelés várhatóan {data.minWeeks}–{data.maxWeeks} hétig tart. A folyamatban lévő kezelésekből levonjuk az eltelt időt. A már lefoglalt kezdéseket előre beszámítjuk.</p>
            <p>A közös sorba a gyorsfelvétellel regisztrált betegek is bekerülnek. Akadály esetén a beteg a feloldás után az eredeti helye szerint kerül vissza. Kijelölt orvosnál az ő kapacitása számít, egyébként az első felszabaduló hely. Emiatt a kezdés dátuma eltérhet a sorrendtől.</p>
            <p>Lezárt kezelés után az új jelentkezés napja számít. A létszámok és a sorrend mindig a teljes csapatra vonatkoznak. A becslés nem időpontfoglalás.</p>
          </div>
        </details>
      </div>
      {!data.rows ? <>
        <ListHeader refreshing={refreshing} onRefresh={reload} />
        <p className="text-sm">Ebben a nézetben csak az összesítés érhető el.</p>
      </> :
        <PatientRows readOnly={readOnly} rows={data.rows} completed={data.completedRows} reload={reload} refreshing={refreshing} />}
    </section>
  );
}

const markedDate = new Intl.DateTimeFormat('hu-HU', {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'Europe/Budapest',
});
type PatientRow = IntakeQueueRow | IntakeCompletedRow;

function ListHeader({ refreshing, onRefresh }: { refreshing: boolean; onRefresh: () => void }) {
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <h2 className="text-lg font-semibold">Közös várólista</h2>
    <button type="button" disabled={refreshing} onClick={onRefresh}
      className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-medical-primary dark:text-teal-300">
      <RefreshCw className={refreshing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden /> Frissítés
    </button>
  </div>;
}

function PatientRows({ rows, completed, reload, refreshing, readOnly }: {
  readOnly: boolean;
  rows: IntakeQueueRow[];
  completed?: IntakeCompletedRow[];
  reload: () => void;
  refreshing: boolean;
}) {
  const [restore, setRestore] = useState(false);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<PatientRow[]>([]);
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const all: PatientRow[] = restore ? completed ?? [] : rows;
  const term = search.trim().toLocaleLowerCase('hu');
  const visible = all.filter(p => p.patientName.toLocaleLowerCase('hu').includes(term));
  const checked = all.filter(p => selected.includes(p.patientId));
  const editable = !readOnly && completed !== undefined;
  const Icon = restore ? Undo2 : Check;
  const action = restore ? 'Visszaállítás' : 'Késznek jelölés';

  useEffect(() => { setSelected([]); }, [rows]);

  function reset() {
    setSelected([]);
    setNotice('');
    setConflict(false);
  }

  function saved(stale: boolean) {
    setConflict(stale);
    setNotice(stale ? 'A lista közben megváltozott. Nem mentettünk módosítást. Ellenőrizd a friss listát.' :
      restore ? `${confirm.length} beteg visszakerült a várólistára.` :
        `${confirm.length} beteg átkerült a Kész listára.`);
    setConfirm([]);
    setSelected([]);
    reload();
  }

  return <>
    <ListHeader refreshing={refreshing} onRefresh={() => { reset(); reload(); }} />
    <div className="flex flex-wrap items-center justify-between gap-2">
      {completed !== undefined && <div role="group" aria-label="Várólista állapota" className="inline-flex rounded-lg bg-gray-200/70 p-1 text-sm dark:bg-gray-800">
        {[false, true].map(done => <button key={String(done)} type="button" aria-pressed={restore === done}
          onClick={() => { if (restore !== done) { reset(); setRestore(done); } }}
          className={`min-h-10 rounded-md px-3 font-medium ${restore === done ? 'bg-white text-medical-primary shadow-sm dark:bg-gray-700 dark:text-teal-300' : 'text-gray-600 dark:text-gray-300'}`}>
          {done ? 'Kész' : 'Várakozók'} · {done ? completed.length : rows.length}
        </button>)}
      </div>}
      <label className="relative w-full sm:max-w-xs">
        <Search className="absolute left-3 top-3 h-4 w-4 text-gray-500" aria-hidden />
        <input type="search" className="form-input min-h-11 pl-10 text-base" aria-label="Keresés a várólistán" placeholder="Beteg neve"
          value={search} onChange={event => setSearch(event.target.value)} />
      </label>
    </div>
    <p className="text-xs text-gray-600 dark:text-gray-400 sm:text-sm">
      {restore ? 'Itt a várólistán késznek jelölt betegek láthatók. A dátum a jelölés napja.' :
        'A sorrendet a regisztráció ideje adja. A várható kezdés a kijelölt orvos szabad helyeitől is függ.'}
      {editable && all.length > 1 && ' Több beteget is kijelölhetsz.'}
    </p>
    {notice && <p role={conflict ? 'alert' : 'status'} className={`rounded-lg p-3 text-sm ${conflict
      ? 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100'
      : 'bg-teal-50 text-teal-900 dark:bg-teal-950 dark:text-teal-100'}`}>{notice}</p>}
    {!visible.length ? <p className="py-4 text-center text-sm text-gray-500">
      {term ? 'Nincs ilyen nevű beteg ezen a listán.' : restore ? 'Még senkit sem jelöltetek késznek.' : 'Jelenleg senki sem vár kezeléskezdésre.'}
    </p> :
      <ol aria-busy={refreshing} className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-200 bg-white dark:divide-gray-800 dark:border-gray-800 dark:bg-gray-900">
        {visible.map(row => {
          const picked = selected.includes(row.patientId);
          const waiting = 'rank' in row;
          return <li key={row.patientId} value={waiting ? row.rank : undefined}
            className={`flex items-center pr-2 text-sm ${picked ? 'bg-teal-50 dark:bg-teal-950' : ''}`}>
            {editable && <label className="flex min-h-11 w-10 shrink-0 cursor-pointer items-center justify-center sm:w-12">
              <input type="checkbox" className="h-5 w-5 accent-teal-700" checked={picked}
                disabled={refreshing || (!picked && selected.length >= MAX_INTAKE_SELECTION)}
                aria-label={`Kijelölés · ${row.patientName}`}
                onChange={() => {
                  setNotice('');
                  setSelected(prev => picked ? prev.filter(id => id !== row.patientId) : [...prev, row.patientId]);
                }} />
            </label>}
            <Link prefetch={false} href={`/patients/${row.patientId}/view`}
              className="grid min-w-0 flex-1 grid-cols-1 items-center gap-x-2 gap-y-1 px-1 py-3 hover:bg-gray-50 dark:hover:bg-gray-800 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto] sm:py-4">
              <span className="min-w-0 break-words">
                {waiting && <span className="mr-1.5 font-semibold tabular-nums text-gray-500">{row.rank}.</span>}
                <strong className="text-medical-primary dark:text-teal-300">{row.patientName}</strong>
                <span className="mt-0.5 block text-xs text-gray-600 dark:text-gray-400">
                  {row.waitingSince ? `${waiting ? 'Sorban áll' : 'Jelentkezett'} ${dateFormat.format(new Date(row.waitingSince))}${waiting ? ' óta' : ''}` : 'Ismeretlen felvételi dátum'}
                </span>
                <span className="block text-xs text-gray-600 dark:text-gray-400">{row.providerName ?? 'Nincs kijelölt orvos'}</span>
              </span>
              {waiting ? <span>
                <span className="sr-only">Becsült kezdés </span>
                <span className="font-medium">{waitLabel(row.estimate)}</span>
                {row.estimate && <span className="block text-xs text-gray-600 dark:text-gray-400">{dates(row.estimate)}</span>}
              </span> : <span className="text-sm font-medium text-teal-800 dark:text-teal-300">Kész · {markedDate.format(new Date(row.markedAt))}</span>}
              <ArrowRight className="hidden h-4 w-4 text-gray-400 sm:block" aria-hidden />
            </Link>
            <div className="ml-1 flex shrink-0 flex-col items-center gap-1 lg:flex-row-reverse lg:gap-3">
              {editable && <button type="button" disabled={refreshing || checked.length > 0}
                aria-label={`${action} · ${row.patientName}`} onClick={() => setConfirm([row])}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-teal-200 px-2 font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-40 dark:border-teal-800 dark:text-teal-300 dark:hover:bg-teal-950 sm:px-3">
                <Icon className="h-4 w-4" aria-hidden />{restore ? 'Vissza' : 'Kész'}
              </button>}
              {waiting && <Link prefetch={false} href={treatmentPlannerHref(row.patientId)} aria-label={`Tervező · ${row.patientName}`}
                className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg text-sm font-medium text-medical-primary hover:bg-teal-50 dark:text-teal-300 dark:hover:bg-teal-950">
                <CalendarClock className="h-4 w-4" aria-hidden /><span className="hidden sm:inline">Tervező</span>
              </Link>}
            </div>
          </li>;
        })}
      </ol>}
    {editable && checked.length > 0 && <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 flex flex-wrap items-center justify-between gap-1 rounded-xl border border-teal-400 bg-white p-2 text-sm shadow-lg dark:bg-gray-900 md:bottom-3">
      <span className="pl-1 font-medium" role="status">{checked.length} fő{checked.length === MAX_INTAKE_SELECTION && ' (maximum)'}</span>
      <div className="flex gap-1">
        <button type="button" className="min-h-11 px-2" onClick={reset}>Mégse</button>
        <button type="button" disabled={refreshing} className="inline-flex min-h-11 items-center gap-1 rounded-lg bg-medical-primary px-3 font-medium text-white"
          onClick={() => setConfirm(checked)}><Icon className="h-4 w-4" aria-hidden />{action}</button>
      </div>
    </div>}
    {editable && confirm.length > 0 && <div><IntakeSelectionDialog patients={confirm} restore={restore} onClose={() => setConfirm([])} onSaved={saved} /></div>}
  </>;
}
