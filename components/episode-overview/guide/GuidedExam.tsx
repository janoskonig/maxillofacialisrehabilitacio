'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { HabitSummary } from '@/components/patient-portal/HabitSummary';
import { Check, ChevronRight, ClipboardCheck, Search } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { budapestToday } from '@/lib/aftercare/model';
import { formInput, primaryButton, secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';
import { CLINICAL_TEXT_FIELDS, CLINICAL_BOOLEAN_FIELDS } from '@/lib/episode-clinical/model';
import {
  documented,
  kinds,
  labels,
  issues,
  warnings,
  type Guide,
  type Review,
} from '@/lib/episode-clinical/guide';
import {
  normalizeGuide,
  initialPacket,
  copyEqual,
  hasValue,
  drugRow,
  type Packet,
  type Workspace,
  type Command,
} from '@/lib/episode-clinical/guide-data';
import { chartEditPacket, correction, hasChartFields, importChartFields } from '@/lib/episode-clinical/chart-edit';
import { EpisodeBasicsFields } from '../EpisodeBasicsFields';
import { LegacyDentalChart } from '../LegacyDentalChart';
import { allergySummary, normalizeHistory } from '@/lib/episode-clinical/history';
import { HistoryFields } from './HistoryFields';
import { DentalStep } from './DentalStep';
import { Transfer, Findings, EventHistory } from './ReviewData';
import { PlanStep } from './PlanStep';

type Props = {
  chartEdit?: boolean;
  initial: Workspace;
  url: string;
  patientId: string;
  canEdit: boolean;
  selectedId: string;
  renderReview: (r: Review) => ReactNode;
  onSaved: () => void;
  onStateChange: (s: { dirty: boolean; saving: boolean }) => void;
};
const steps = ['Alapadatok', 'Anamnézis', 'Fogazati státusz', 'Kezelési terv', 'Ellenőrzés'];
const lookup = {
  reason: 'Kezelés indoka',
  ...labels,
  irradiation: 'Sugárkezelés, sugárdózis (Gy)',
  tnm: 'TNM-besorolás',
  surgeries: 'Műtétek és rekonstrukció',
  teeth: 'Fogábra, foghelyek és implantátumok',
  plan: 'Közös kezelési terv',
  interventions: 'Beavatkozások',
};
const section = (k: string) =>
  k.startsWith('tooth') || k === 'teeth' ? 2 : ['plan', 'interventions'].includes(k) ? 3 : 1;
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
function context(w: Workspace) {
  if (w.guidedContext.draft) return w.guidedContext.draft.payload;
  const next = initialPacket(w);
  const requested =
    typeof window !== 'undefined' && new URLSearchParams(location.search).get('appointmentId');
  const matching = w.guidedContext.appointments.find((a) => a.id === requested);
  if (matching) {
    next.guide.appointmentId = matching.id;
    next.day = matching.day;
    if (w.current && matching.day < w.current.effectiveOn) next.guide.plan = '';
  }
  return next;
}
function stamp(w: Workspace) {
  const d = w.guidedContext.draft;
  return { id: d?.id ?? crypto.randomUUID(), version: d?.version ?? 0, at: d?.recordedAt ?? '' };
}
export function GuidedExam({
  chartEdit = false,
  initial,
  url,
  patientId,
  selectedId,
  canEdit,
  renderReview,
  onSaved,
  onStateChange,
}: Props) {
  const { showToast, confirm } = useToast();
  const [w, setWorkspace] = useState(initial),
    [p, setPacket] = useState(() => chartEdit && canEdit ? chartEditPacket(initial) : context(initial)),
    [selected, setSelected] = useState(selectedId);
  const [base, setBase] = useState(p),
    [meta, setMeta] = useState(() => stamp(initial));
  const [editing, setEditing] = useState(
    () =>
      canEdit &&
      typeof window !== 'undefined' &&
      (chartEdit || !initial.current ||
        (!new URLSearchParams(location.search).has('clinicalReviewId') &&
          (!!initial.guidedContext.draft || new URLSearchParams(location.search).get('newReview') === '1'))),
  );
  const [jump, setJump] = useState(0);
  const [comparison, setComparison] = useState<Workspace | null>(null);
  const [error, setError] = useState(''),
    [conflict, setConflict] = useState(false),
    [busy, setBusy] = useState(''),
    [focus, setFocus] = useState(''),
    [query, setQuery] = useState('');
  const [finalId, setFinalId] = useState(''),
    [accept, setAccept] = useState(false);
  const pending = useRef<Command | null>(null),
    inFlight = useRef(false),
    positions = useRef<number[]>([]);
  const g = p.guide,
    step = p.step,
    ctx = w.guidedContext,
    eid = w.episode.id;
  const writable = canEdit && w.episode.status === 'open' && !finalId;
  const dirty = p !== base && !finalId;
  useEffect(() => {
    if (!chartEdit || !editing) return;
    let frame = 0;
    const syncSection = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const top = Math.min(window.innerHeight / 3, 210);
        const index = steps.reduce((active, _, i) => {
          const heading = document.getElementById('chart-part-' + i);
          return heading && heading.getBoundingClientRect().top <= top ? i : active;
        }, 0);
        setJump(index);
      });
    };
    syncSection();
    window.addEventListener('scroll', syncSection, { passive: true });
    return () => {
      window.removeEventListener('scroll', syncSection);
      cancelAnimationFrame(frame);
    };
  }, [chartEdit, editing]);
  const current = w.history.find((r) => r.id === selected) ?? w.current;
  const prior = ctx.reviews.filter((r) => r.effectiveOn <= p.day && r.content.guided?.examId !== g.examId);
  const draftAllergy = editing ? allergySummary(g) : '';
  const previous = !w.current?.content.guided && (w.current?.content ?? ctx.legacy).anamnesis;
  const problems = issues(g, prior),
    recommended = warnings(g);
  if (!p.source.trim() || p.source.length > 1000)
    problems.push({ step: 0, key: 'source', label: 'Adatfelvétel forrása' });
  if (!p.day || p.day > budapestToday())
    problems.push({ step: 0, key: 'day', label: 'A vizit tényleges napja' });
  if (!g.reason && !w.episode.reason && !problems.some((x) => x.key === 'reason'))
    problems.push({ step: 1, key: 'reason', label: 'Kezelés indoka' });
  if (p.planVersion !== ctx.planVersion)
    problems.push({ step: 3, key: 'plan', label: 'A kezelési terv időközben változott' });
  const replace = useCallback(
    (data: Workspace, selectId?: string) => {
      const next = data.guidedContext.draft?.payload ?? initialPacket(data);
      setComparison(null);
      setWorkspace(data);
      setPacket(next);
      setBase(next);
      setMeta(stamp(data));
      setError('');
      setConflict(false);
      setFinalId('');
      setAccept(false);
      setEditing(!selectId && canEdit && data.episode.status === 'open' && !!data.guidedContext.draft);
      setSelected(selectId || data.current?.id || '');
      pending.current = null;
      positions.current = [];
    },
    [canEdit],
  );
  const refresh = useCallback(
    async (id?: string) => {
      const response = await fetch(url, { cache: 'no-store' }),
        data = await response.json();
      if (!response.ok || !data.guidedContext)
        throw new Error(data.error || 'A friss lelet nem tölthető be.');
      replace(data, id);
    },
    [url, replace],
  );
  const save = useCallback(
    async (action: Command['action']) => {
      if (inFlight.current || conflict || !writable) return;
      inFlight.current = true;
      setBusy(action);
      setError('');
      const priorRequest = pending.current;
      const command: Command =
        priorRequest?.payload === p && priorRequest.action === action
          ? priorRequest
          : { action, version: meta.version, id: meta.id, payload: p, requestKey: crypto.randomUUID() };
      pending.current = command;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        });
        const ack = await res.json();
        if (!res.ok) {
          if (res.status === 409) {
            setConflict(true);
            try {
              const state = await fetch(url, { cache: 'no-store' });
              if (state.ok) setComparison(await state.json());
            } catch {
              /* The local draft remains available. */
            }
          }
          throw new Error(ack.error || 'A mentés sikertelen.');
        }
        pending.current = null;
        setMeta({ id: ack.id, version: ack.version, at: ack.recordedAt });
        setBase(p);
        if (action === 'final') {
          setFinalId(ack.reviewId);
          setEditing(false);
          showToast('A vizsgálat véglegesítve.', 'success');
          try {
            await refresh(ack.reviewId);
          } catch {
            setError('A lelet elkészült. A megjelenítéshez frissítsd az adatokat.');
          }
          onSaved();
        }
      } catch (e) {
        setError((e as Error).message || 'A mentés nem sikerült.');
      } finally {
        inFlight.current = false;
        setBusy('');
      }
    },
    [writable, conflict, p, meta, url, onSaved, showToast, refresh],
  );
  useEffect(() => {
    onStateChange({ dirty, saving: !!busy });
  }, [dirty, busy, onStateChange]);
  useEffect(() => {
    if (!editing || busy || error || !dirty || !writable || conflict) return;
    const timer = setTimeout(() => void save('draft'), 1250);
    return () => clearTimeout(timer);
  }, [editing, busy, error, dirty, conflict, writable, save]);
  function change(next: Packet) {
    if (!writable || busy === 'final') return;
    const guide = normalizeHistory(next.guide);
    for (const [k, c] of Object.entries(guide.copies)) {
      const src = prior.find((r) => r.id === c.source)?.content.guided;
      if (!hasValue(guide, k)) c.decision = 'skipped';
      else if (src && !copyEqual(guide, src, k) && c.decision !== 'skipped') c.decision = 'changed';
    }
    setPacket({ ...next, guide });
    setAccept(false);
    if (!conflict) setError('');
  }
  const update = (guide: Guide) => change({ ...p, guide });
  function go(index: number, key = '') {
    positions.current[step] = window.scrollY;
    const target = key.startsWith('tooth') ? 'teeth' : (drugRow(key)?.key ?? key);
    setFocus(target);
    setQuery('');
    if (chartEdit) {
      setJump(index);
      requestAnimationFrame(() => {
        const el = (target && document.getElementById('guide-' + target)) ||
          document.getElementById('chart-part-' + index);
        el?.scrollIntoView?.({ block: 'start' });
        if (target) el?.querySelector<HTMLElement>('input,button,textarea')?.focus({ preventScroll: true });
      });
      return;
    }
    if (step !== index) {
      const next = { ...p, step: index };
      if (!dirty && !meta.version && !inFlight.current) {
        setBase(next);
        setPacket(next);
      } else change(next);
    }
    requestAnimationFrame(() => {
      const el = target && document.getElementById('guide-' + target);
      if (el) {
        el.scrollIntoView?.({ block: 'center' });
        el.querySelector<HTMLElement>('input,button,textarea')?.focus({ preventScroll: true });
      } else if (!target && positions.current[index] != null) window.scrollTo(0, positions.current[index]);
      else document.getElementById('adatfelulvizsgalat')?.scrollIntoView?.({ block: 'start' });
    });
  }
  function startBlankExam() {
    if (!writable || busy || dirty || meta.version || conflict) return;
    const next = initialPacket(w);
    next.guide.reason = w.episode.reason || '';
    setPacket(next);
    setBase(next);
    setAccept(false);
    setJump(0);
    setFocus('');
    setQuery('');
    setError('');
    pending.current = null;
    setEditing(true);
  }
  function correct(r: Review) {
    const c = r.content;
    if (!c.guided || meta.version || dirty) return;
    change(correction(w, r));
    setEditing(true);
  }
  const history = (
    <div className="space-y-3">
      {w.history.length > 0 && (
        <label className="block text-sm">
          Megőrzött leletek
          <select
            className={formInput + ' mt-1'}
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            {w.history.map((r) => (
              <option key={r.id} value={r.id}>
                {r.effectiveOn} · {r.content.guided ? kinds[r.content.guided.kind] : 'Korábbi lelet'} ·{' '}
                {r.version}. változat{ctx.reviews.some((x) => x.id === r.id) ? '' : ' · javítás előtti'}
              </option>
            ))}
          </select>
        </label>
      )}
      {current && (
        <>
          {current.content.guided && <Findings g={current.content.guided} />}
          {renderReview(current)}
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {!dirty && !busy && (
              <Link
                className="underline"
                href={
                  '/patients/' +
                  patientId +
                  '/view?tab=adminisztracio&episodeId=' +
                  eid +
                  '&clinicalReviewId=' +
                  current.id
                }
              >
                Dokumentumok a kiválasztott lelettel
              </Link>
            )}
            {writable &&
              !editing &&
              !dirty &&
              !meta.version &&
              current.content.guided &&
              ctx.reviews.some((x) => x.id === current.id) && (
                <button type="button" className={secondaryButton} onClick={() => correct(current)}>
                  Lelet javítása új változatban
                </button>
              )}
          </div>
        </>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium">
          Korábbi, epizódhoz nem rendelt kartonadatok
        </summary>
        <div className="space-y-2 py-3 text-sm">
          <p>Az eredeti kartonról, ellenőrzésre. A vizsgálat napja nem igazolt.</p>
          {CLINICAL_TEXT_FIELDS.map(
            ([k, label]) =>
              ctx.legacy.anamnesis[k] && (
                <p key={k}>
                  {label} · {ctx.legacy.anamnesis[k]}
                </p>
              ),
          )}
          {CLINICAL_BOOLEAN_FIELDS.map(
            ([k, label]) =>
              ctx.legacy.anamnesis[k] != null && (
                <p key={k}>
                  {label} · {ctx.legacy.anamnesis[k] ? 'Igen' : 'Nem'}
                </p>
              ),
          )}
          <LegacyDentalChart dental={ctx.legacy.dental} />
        </div>
      </details>
    </div>
  );
  return (
    <section
      id="adatfelulvizsgalat"
      aria-label={chartEdit ? 'Vizsgálat szerkesztése' : 'Vezetett betegvizsgálat'}
      className="min-w-0 scroll-mt-24 space-y-4 rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 shadow-sm sm:p-5 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <ClipboardCheck className="text-teal-700" size={20} />
            {editing ? kinds[g.kind] : 'Vizsgálati leletek'} {g.supersedesReviewId && editing && ' · javítás'}
          </h3>
          <p className="mt-1 text-xs text-slate-500">
            {ctx.patientBasics.nev} · {w.episode.caseTitle || 'Epizód'} {!chartEdit && eid.slice(0, 8)} ·{' '}
            {w.episode.status === 'open' ? 'aktív' : w.episode.status === 'closed' ? 'lezárt' : 'szünetel'}
            {editing ? ' · ' + p.day : ''}
          </p>
        </div>
        {writable && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {editing && (
              <>
                <span role="status" className="text-xs text-slate-500">
                  {busy
                    ? 'Mentés…'
                    : dirty
                      ? 'Mentésre vár'
                      : meta.at
                        ? 'Mentve · ' + new Date(meta.at).toLocaleTimeString('hu-HU')
                        : chartEdit && g.supersedesReviewId ? 'Mentett lelet szerkesztése' : 'Új vizsgálat'}
                </span>
                {chartEdit && g.supersedesReviewId && !meta.version && !dirty && (
                  <button type="button" className={secondaryButton} disabled={!!busy || conflict} onClick={startBlankExam}>
                    Új vizsgálat
                  </button>
                )}
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={!!busy || conflict || (!dirty && (chartEdit || meta.version > 0))}
                  onClick={() => void save('draft')}
                >
                  Piszkozat mentése
                </button>
              </>
            )}
            <button
              type="button"
              className={secondaryButton}
              disabled={!!busy || !!dirty}
              onClick={() => {
                if (chartEdit && !editing && !meta.version) {
                  startBlankExam();
                  return;
                }
                setEditing(!editing);
              }}
            >
              {editing ? 'Leletek' : meta.version ? 'Kitöltés folytatása' : 'Új vizsgálat'}
            </button>
          </div>
        )}
      </header>
      {draftAllergy && (
        <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
          <strong>Allergia a piszkozatban</strong> · {draftAllergy}
        </div>
      )}
      {!!ctx.portalHabits?.length && (
        <details open={chartEdit || undefined} className="rounded-lg border border-teal-300 p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            Betegportál · a beteg saját válaszai ebben az epizódban ({ctx.portalHabits.length})
          </summary>
          <p className="my-2">
            Ellenőrzésre váró betegközlés. A leletbe csak az orvos által rögzített adatok kerülnek.
          </p>
          {ctx.portalHabits.map((h, i) => (
            <details key={h.id} open={i === 0} className="border-t py-2">
              <summary className="cursor-pointer">
                {new Date(h.submittedAt).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest' })} ·{' '}
                {h.version}. változat
              </summary>
              <HabitSummary answers={h.answers} />
            </details>
          ))}
        </details>
      )}
      {error && (
        <div
          role="alert"
          className="space-y-2 rounded-xl bg-rose-50 p-3 text-sm text-rose-900 [overflow-wrap:anywhere]"
        >
          <p>{error}</p>
          {conflict && comparison && (
            <div className="grid gap-3 md:grid-cols-2">
              <details>
                <summary className="cursor-pointer">Saját, mentetlen adatok</summary>
                <Findings g={g} />
              </details>
              <details>
                <summary className="cursor-pointer">Mentett változat</summary>
                <p>{comparison.guidedContext.plan}</p>
                {comparison.guidedContext.draft ? (
                  <Findings g={comparison.guidedContext.draft.payload.guide} />
                ) : (
                  comparison.current?.content.guided && <Findings g={comparison.current.content.guided} />
                )}
              </details>
            </div>
          )}
          {comparison &&
            comparison.guidedContext.planVersion !== p.planVersion &&
            comparison.guidedContext.draft?.id === meta.id &&
            comparison.guidedContext.draft?.version === meta.version && (
              <button
                type="button"
                className="mr-3 underline"
                onClick={() => {
                  setWorkspace(comparison);
                  setConflict(false);
                  setError('');
                  go(3);
                }}
              >
                Tervek egyeztetése a helyi adatok megtartásával
              </button>
            )}
          {(conflict || finalId) && (
            <button
              type="button"
              className="underline"
              disabled={!!busy}
              onClick={async () => {
                if (
                  dirty &&
                  !(await confirm(
                    'Az újratöltés elveti a helyi, még nem mentett változtatásokat. Folytatod?',
                  ))
                )
                  return;
                try {
                  await refresh(finalId || undefined);
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              Szerveroldali adatok újratöltése
            </button>
          )}
        </div>
      )}
      {!writable || !editing ? (
        <>
          {!current && <p className="text-sm">Ebben az epizódban még nincs véglegesített lelet.</p>}
          {!writable && ctx.draft && (
            <details className="rounded-xl border border-amber-300 p-3 text-sm">
              <summary className="cursor-pointer font-medium">
                Mentett piszkozat · {ctx.draft.payload.day} · {ctx.draft.version}. változat
              </summary>
              <p className="my-3">
                Félbehagyott vizsgálat. A piszkozat csak olvasható, és nem számít véglegesített leletnek.
              </p>
              <Findings g={ctx.draft.payload.guide} />
              {ctx.draft.payload.note && <p className="mt-3 whitespace-pre-wrap">{ctx.draft.payload.note}</p>}
            </details>
          )}
          {history}
        </>
      ) : (
        <>
          {chartEdit && !g.supersedesReviewId && !meta.version && !dirty && hasChartFields(w) &&
            <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800">
              <button type="button" className={secondaryButton} onClick={() => change(importChartFields(w, p))}>
                Korábbi kartonadatok átvétele
              </button>
              <p className="mt-1">Az átvett adatokat mentés előtt ellenőrizd. Az eredeti lelet megmarad.</p>
            </div>}
          {chartEdit && previous && (previous.dohanyzasSzam || previous.alkoholfogyasztas ||
            previous.radioterapiaDozis || previous.radioterapiaDatumIntervallum) &&
            <div className="space-y-1 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
              <strong>Korábbi bejegyzések</strong>
              <p>A szabadszöveges értékeket ellenőrzés után a megfelelő mezőkben rögzítheted.</p>
              {previous.dohanyzasSzam && <p>Dohányzás · {previous.dohanyzasSzam}</p>}
              {previous.alkoholfogyasztas && <p>Alkoholfogyasztás · {previous.alkoholfogyasztas}</p>}
              {(previous.radioterapiaDozis || previous.radioterapiaDatumIntervallum) &&
                <p>Sugárkezelés · {[previous.radioterapiaDozis, previous.radioterapiaDatumIntervallum].filter(Boolean).join(' · ')}</p>}
            </div>}
          {!chartEdit && <details>
            <summary className="cursor-pointer text-sm text-slate-600 dark:text-slate-300">
              Korábbi leletek és kartonadatok
            </summary>
            <div className="mt-3">{history}</div>
          </details>}
          <fieldset
            disabled={busy === 'final'}
            className={'grid min-w-0 gap-4 ' + (chartEdit ? 'xl:grid-cols-[220px_minmax(0,1fr)]' : 'xl:grid-cols-[195px_minmax(0,1fr)]')}
          >
            <nav aria-label="Vizsgálat lépései" className={'min-w-0 space-y-2 ' + (chartEdit ? 'xl:sticky xl:top-36 xl:self-start' : '')}>
              <div className="relative">
                <Search className="absolute left-2 top-3 text-slate-400" size={16} />
                <input
                  aria-label="Mező keresése"
                  placeholder="Mező keresése"
                  className="form-input !pl-8"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && (
                  <div className="absolute z-20 max-h-60 w-full overflow-y-auto rounded-lg border bg-white p-1 text-slate-800 shadow-lg">
                    {Object.entries(lookup)
                      .filter(([, v]) => fold(v).includes(fold(query)))
                      .map(([k, v]) => (
                        <button
                          type="button"
                          key={k}
                          className="block w-full rounded-lg p-2 text-left text-sm hover:bg-teal-50"
                          onClick={() => go(section(k), k)}
                        >
                          {v}
                        </button>
                      ))}
                    <button type="button" className="p-2 text-xs underline" onClick={() => setQuery('')}>
                      Bezárás
                    </button>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-1 xl:flex-col">
                {steps.map((s, i) => {
                  const count = problems.filter((x) => x.step === i).length;
                  return (
                    <button
                      type="button"
                      key={s}
                      onClick={() => go(i)}
                      aria-current={i === (chartEdit ? jump : step) ? 'step' : undefined}
                      className={
                        'flex items-center gap-2 rounded-lg px-2 py-2 text-left text-sm ' +
                        ((chartEdit ? jump : step) === i
                          ? 'bg-teal-700 font-semibold text-white'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800')
                      }
                    >
                      <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full border text-xs">
                        {!count && !chartEdit && i < step ? <Check size={12} /> : i + 1}
                      </span>
                      {s}
                      {i === 2 && <small className="shrink-0 whitespace-nowrap">{documented(g, prior).length}/32</small>}
                    </button>
                  );
                })}
                {chartEdit && <button type="button" className="rounded-lg px-2 py-2 text-left text-sm hover:bg-teal-50 hover:text-teal-900"
                  onClick={() => document.getElementById('section-ohip14')?.scrollIntoView({block:'start'})}>OHIP-14</button>}
              </div>
            </nav>
            <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
              <h4 id="chart-part-0" className="scroll-mt-40 text-lg font-semibold">{chartEdit ? 'Vizit adatai' : steps[step]}</h4>
              {!chartEdit && step < 2 && <EventHistory reviews={prior} />}
              {!chartEdit && step > 0 && step < 4 && <Transfer p={p} reviews={prior} onChange={change} />}
              {(chartEdit || step === 0) && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {(Object.keys(kinds) as Guide['kind'][]).map((k) => (
                      <button
                        type="button"
                        disabled={!!g.supersedesReviewId}
                        key={k}
                        className={
                          'rounded-lg border px-3 py-2 text-sm ' +
                          (g.kind === k ? 'border-teal-600 bg-teal-50 text-teal-900' : '')
                        }
                        aria-pressed={g.kind === k}
                        onClick={() =>
                          update({
                            ...g,
                            kind: k,
                            baselineReviewId:
                              k === 'control' ? (prior.find((r) => r.episodeId === eid)?.id ?? null) : null,
                            unchanged: false,
                          })
                        }
                      >
                        {kinds[k]}
                      </button>
                    ))}
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label id="guide-day" className="block text-sm">
                      Vizit napja
                      <input
                        className={formInput + ' mt-1'}
                        disabled={!!g.supersedesReviewId}
                        type="date"
                        max={budapestToday()}
                        value={p.day}
                        onChange={(e) =>
                          change({
                            ...p,
                            day: e.target.value,
                            guide: {
                              ...g,
                              plan:
                                w.current && e.target.value < w.current.effectiveOn && g.plan === ctx.plan
                                  ? ''
                                  : g.plan,
                              appointmentId: null,
                              baselineReviewId: null,
                              unchanged: false,
                            },
                          })
                        }
                      />
                    </label>
                    {(!chartEdit || !base.source.trim()) && <label id="guide-source" className="block text-sm">
                      Adatfelvétel forrása
                      <input
                        className={formInput + ' mt-1'}
                        value={p.source}
                        maxLength={1000}
                        onChange={(e) => change({ ...p, source: e.target.value })}
                      />
                    </label>}
                    {!!ctx.appointments.length && (
                      <label className="text-sm">
                        Kapcsolódó időpont
                        <select
                          className={formInput}
                          disabled={!!g.supersedesReviewId}
                          value={g.appointmentId ?? ''}
                          onChange={(e) => update({ ...g, appointmentId: e.target.value || null })}
                        >
                          <option value="">Időpont nélkül</option>
                          {ctx.appointments
                            .filter((x) => x.day === p.day)
                            .map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.day} · {x.id.slice(0, 8)}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    {g.kind === 'control' && (
                      <label className="text-sm">
                        Összehasonlítás alapja
                        <select
                          className={formInput}
                          value={g.baselineReviewId ?? ''}
                          onChange={(e) =>
                            update({ ...g, baselineReviewId: e.target.value || null, unchanged: false })
                          }
                        >
                          <option value="">Válassz leletet</option>
                          {prior.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.effectiveOn} · {r.content.reason} · {r.version}. változat
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <details className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
                    <summary className="cursor-pointer rounded font-semibold focus-visible:ring-2 focus-visible:ring-teal-600">
                      {chartEdit ? 'A vizitkor rögzített személyes adatok' : 'Személyes alapadatok'}
                      <span className="ml-2 text-sm font-normal text-slate-600 dark:text-slate-300">
                        {[p.basics.nev, p.basics.szuletesiDatum].filter(Boolean).join(' · ')}
                      </span>
                    </summary>
                    <div className="mt-4 space-y-3">
                      <EpisodeBasicsFields
                        autoCompleteInstitution={false}
                        value={p.basics}
                        effectiveOn={p.day}
                        onChange={(basics) => change({ ...p, basics })}
                      />
                      <p className="text-xs text-slate-500">
                        A fenti adatok ehhez a vizithez tartoznak. A közös elérhetőségek a törzsadatoknál
                        szerkeszthetők.
                      </p>
                    </div>
                  </details>
                </>
              )}
              {chartEdit && <h4 id="chart-part-1" className="scroll-mt-40 border-t pt-5 text-lg font-bold">Anamnézis</h4>}
              {chartEdit && <Transfer p={{...p, step: 1}} reviews={prior} onChange={change} />}
              {(chartEdit || step === 1) && <HistoryFields g={g} update={update} reviews={prior} portalHabits={ctx.portalHabits}
                chartEdit={chartEdit} ancillary={p.ancillary} onAncillary={ancillary => change({...p, ancillary})} focus={focus} />}
              {chartEdit && <h4 id="chart-part-2" className="scroll-mt-40 border-t pt-5 text-lg font-bold">Betegvizsgálat és fogazati státusz</h4>}
              {chartEdit && <Transfer p={{...p, step: 2}} reviews={prior} onChange={change} />}
              {(chartEdit || step === 2) && <DentalStep chartEdit={chartEdit} patientId={patientId} p={p} reviews={prior} onChange={change} />}
              {(chartEdit || step === 3) && (
                <>
                  {chartEdit && <h4 id="chart-part-3" className="scroll-mt-40 border-t pt-5 text-lg font-bold">Kezelési terv a leletben</h4>}
                  {chartEdit && <Transfer p={{...p, step: 3}} reviews={prior} onChange={change} />}
                  {p.planVersion !== ctx.planVersion && (
                    <div className="rounded-xl bg-amber-50 p-3 text-amber-950">
                      <p>Az epizód terve megváltozott. A legutóbbi változat</p>
                      <p className="my-2 whitespace-pre-wrap">{ctx.plan}</p>
                      <button
                        type="button"
                        className="underline"
                        onClick={() =>
                          change({ ...p, planVersion: ctx.planVersion, guide: { ...g, plan: ctx.plan } })
                        }
                      >
                        Friss szöveg használata
                      </button>
                      <button
                        type="button"
                        className="ml-3 underline"
                        onClick={() => change({ ...p, planVersion: ctx.planVersion })}
                      >
                        Átnéztem, a sajátomat tartom meg
                      </button>
                    </div>
                  )}
                  {w.current && p.day < w.current.effectiveOn && (
                    <p className="text-sm">
                      Visszamenőleg bevitt vizsgálat. A korabeli terv a lelethez kerül, az epizód aktuális
                      terve megmarad.
                    </p>
                  )}
                  <PlanStep g={g} ctx={ctx} update={update} />
                </>
              )}
              {(chartEdit || step === 4) && (
                <>
                  {chartEdit && <h4 id="chart-part-4" className="scroll-mt-40 border-t pt-5 text-lg font-bold">Ellenőrzés és mentés</h4>}
                  <div
                    className={
                      'rounded-xl p-3 ' +
                      (problems.length ? 'bg-amber-50 text-amber-950' : 'bg-emerald-50 text-emerald-950')
                    }
                  >
                    <strong>
                      {problems.length ? 'Véglegesítés előtt még szükséges' : 'A kötelező adatok teljesek'}
                    </strong>
                    {problems.map((x, i) => (
                      <button
                        type="button"
                        key={i}
                        className="mt-2 block text-left text-sm underline"
                        onClick={() => go(x.step, x.key)}
                      >
                        {x.label}
                      </button>
                    ))}
                  </div>
                  {!!recommended.length && (
                    <div className="text-sm">
                      <strong>Ajánlott vagy bizonytalan adatok</strong>
                      <p>{recommended.join(' · ')}</p>
                    </div>
                  )}
                  {!ctx.hasOP && (
                    <p className="text-sm">
                      Panorámafelvétel feltöltése ajánlott. A lelet enélkül is véglegesíthető.
                    </p>
                  )}
                  <p className="font-semibold">{g.reason || w.episode.reason}</p>
                  {!chartEdit && <Findings g={normalizeGuide(g)} />}
                  <label className="block text-sm">
                    Megjegyzés a lelethez
                    <textarea
                      className={formInput + ' mt-1'}
                      value={p.note}
                      onChange={(e) => change({ ...p, note: e.target.value })}
                    />
                  </label>
                  <label className="flex gap-2 text-sm">
                    <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />A
                    vizsgálat adatait és a hivatkozott előzményeket ellenőriztem.
                  </label>
                </>
              )}
              {chartEdit ? <footer className="sticky bottom-16 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-md md:bottom-3 dark:border-slate-700 dark:bg-slate-900">
                <div role="status" className="text-sm">
                  {busy ? 'Mentés…' : error ? <button type="button" className="text-red-700 underline" onClick={() =>
                    document.getElementById('adatfelulvizsgalat')?.scrollIntoView({block: 'start'})}>Sikertelen mentés</button> :
                    dirty ? 'Mentetlen módosítás' : meta.at ? 'Piszkozat mentve' : 'Nincs módosítás'}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={secondaryButton} disabled={!dirty || !!busy || conflict}
                    onClick={() => void save('draft')}>Mentés piszkozatként</button>
                  <button type="button" className={primaryButton}
                    disabled={!!busy || conflict || (!!g.supersedesReviewId && !meta.version && !dirty && accept)}
                    onClick={() => problems.length || !accept ? go(4) : void save('final')}>
                    {problems.length || !accept ? 'Ellenőrzés' : 'Vizsgálat véglegesítése'}
                  </button>
                </div>
              </footer> : <footer className="flex flex-wrap justify-between gap-2 border-t pt-4">
                <button
                  type="button"
                  className={secondaryButton}
                  disabled={step === 0}
                  onClick={() => go(step - 1)}
                >
                  Vissza
                </button>
                {step < 4 ? (
                  <button type="button" className={primaryButton} onClick={() => go(step + 1)}>
                    Tovább <ChevronRight size={16} />
                  </button>
                ) : (
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={!!busy || conflict || !accept || !!problems.length}
                    onClick={() => void save('final')}
                  >
                    Vizsgálat véglegesítése
                  </button>
                )}
              </footer>}
            </div>
          </fieldset>
        </>
      )}
    </section>
  );
}
