import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, GanttChart, AlertCircle, Clock, ListChecks } from 'lucide-react';
import { buildWorklistUrl } from '@/lib/build-worklist-url';
import { clinicDateKey, clinicTime, formatAbsDateTime } from '@/lib/datetime';
import { blockLabel } from '@/lib/episode-block-taxonomy';
import { appointmentManagementHref } from '@/lib/appointment-navigation';
import { treatmentPlannerHref, treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import { appointmentInstant } from '../visit-plan/planner/outcome';
import { DAY_MS, STATUS_CONFIG } from './constants';
import { computeNextTodo } from './episode-utils';
import { stageDisplay } from './stage-display';
import { StageLegend } from './StageLegend';
import { minTrackWidthPx } from './timeline-math';
import type { useTimelineRange } from './useTimelineRange';
import type { TimelineEpisode, TimelineMeta, TimelineStep, TimelineViewMode, ZoomPreset } from './types';

type Axis = ReturnType<typeof useTimelineRange>;
type Props = {
  episodes: TimelineEpisode[];
  meta: TimelineMeta | null;
  axis: Axis;
  zoom: ZoomPreset;
  onZoom: (value: ZoomPreset) => void;
  viewMode: TimelineViewMode;
  onView: (mode: TimelineViewMode) => void;
  picked: TimelineEpisode[];
  onToggle?: (episode: TimelineEpisode) => void;
  attention: number;
};

const ROW = 72;
const HEADER = 50;
const modes = [['merged', 'Egyesített'], ['steps', 'Lépések'], ['stage', 'Stádium']] as const;
const shortDate = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: 'short', day: 'numeric' });

export function stepDate(step: TimelineStep) {
  if (step.appointmentStart) return formatAbsDateTime(step.appointmentStart);
  const start = step.windowStart && fullDate.format(new Date(step.windowStart));
  const end = step.windowEnd && fullDate.format(new Date(step.windowEnd));
  if (start && end && start !== end) return start + ' – ' + end;
  return start || end || 'Nincs megadott dátum';
}

function timestamp(step: TimelineStep) {
  return Date.parse(step.appointmentStart || step.windowStart || step.windowEnd || '');
}

function ticksFor(axis: Axis, width: number) {
  const days = axis.rangeMs / DAY_MS;
  const stride = days <= 16 ? 1 : 7 * Math.ceil(days * 64 / width / 7);
  const from = new Date(clinicDateKey(new Date(axis.t0)));
  if (stride > 1) from.setUTCDate(from.getUTCDate() + (8 - from.getUTCDay()) % 7);
  const ticks = [];
  for (let t = from.getTime(); t <= axis.t1 + DAY_MS; t += stride * DAY_MS) {
    // At daylight saving transitions adjacent clinic midnights can be 23 or 25 hours apart.
    const d = new Date(t);
    const midnight = appointmentInstant(d.toISOString().slice(0, 10), '00:00');
    if (!midnight) continue;
    const left = axis.toPercent(Date.parse(midnight));
    if (left < 0 || left >= 100) continue;
    ticks.push({ left, label: stride === 1 ? String(d.getUTCDate()) + '.' : shortDate.format(d),
      year: d.getUTCFullYear(), weekend: stride === 1 && [0, 6].includes(d.getUTCDay()) });
  }
  return ticks;
}

export function initialStep(episode: TimelineEpisode, nowMs: number) {
  return computeNextTodo(episode, nowMs)?.step ?? episode.steps.find(s => s.status !== 'completed') ?? episode.steps[0];
}

export function useTimelineViewport(axis: Axis, width: number, step?: TimelineStep) {
  const scroll = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const target = useRef(axis.todayPercent);
  const center = useCallback((pct: number) => {
    target.current = pct;
    const box = scroll.current;
    const labelWidth = header.current?.offsetWidth ?? 0;
    if (box) box.scrollLeft = Math.max(0, (box.scrollWidth - labelWidth) * pct / 100 - (box.clientWidth - labelWidth) / 2);
  }, []);
  const pos = step ? axis.toPercent(timestamp(step)) : NaN;
  const outside = pos < 0 || pos > 100;
  useEffect(() => {
    center(!outside && Number.isFinite(pos) ? pos : axis.todayPercent);
  }, [center, step, outside, pos, axis.todayPercent, width]);
  useEffect(() => {
    const box = scroll.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let previousWidth = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth !== previousWidth && box.clientWidth) center(target.current);
      previousWidth = box.clientWidth;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [center]);
  return { scroll, header, center, outside };
}

export function TimelineCalendar({ axis, width, header, children }: {
  axis: Axis; width: number; header?: Ref<HTMLDivElement>; children: ReactNode;
}) {
  const ticks = useMemo(() => ticksFor(axis, width), [axis, width]);
  return <div className="tg-calendar" style={{ minWidth: 'calc(var(--tg-col) + ' + width + 'px)' }}>
    <div className="tg-row tg-axis" style={{ height: HEADER }}>
      {header && <div className="tg-label" ref={header}>Beteg · kezelés</div>}
      <div className="tg-track">
        {ticks.map(tick => <span className="tg-tick" key={tick.left} style={{ left: tick.left + '%' }}>
          <small>{tick.year}</small>{tick.label}</span>)}
        <span className="tg-today" style={{ left: axis.todayPercent + '%' }}>Ma</span>
      </div>
    </div>
    <div className="tg-lines" style={{ top: HEADER }} aria-hidden>
      {ticks.map(tick => <i key={tick.left} className={tick.weekend ? 'tg-weekend' : ''}
        style={{ left: tick.left + '%', width: tick.weekend ? 100 * DAY_MS / axis.rangeMs + '%' : 0 }} />)}
      <i className="tg-today-line" style={{ left: axis.todayPercent + '%' }} />
    </div>
    {children}
  </div>;
}

export function TimelineTrack({ episode, axis, width, mode, current, onPick, onPickEpisode }: {
  episode: TimelineEpisode; axis: Axis; width: number; mode: TimelineViewMode;
  current?: TimelineStep; onPick: (step: TimelineStep) => void; onPickEpisode?: () => void;
}) {
  const dated = episode.steps.map((step, index) => ({ index, step, date: timestamp(step) }))
    .filter(x => Number.isFinite(x.date)).sort((a, b) => a.date - b.date);
  const positions = dated.map(x => axis.toPercent(x.date));
  const left = Math.max(0, positions[0]);
  const right = Math.min(100, positions[positions.length - 1]);
  const lanes = [-Infinity, -Infinity, -Infinity];
  const showStages = mode !== 'steps';
  return <div className="tg-track">
    {onPickEpisode && <button type="button" className="tg-track-target" tabIndex={-1}
      aria-label={episode.patientName + ' idővonala'} onClick={onPickEpisode} />}
    {showStages && episode.stageIntervals?.map((stage, i) => {
      const start = Math.max(0, axis.toPercent(Date.parse(stage.start)));
      const end = Math.min(100, axis.toPercent(Date.parse(stage.end)));
      if (!(end > start)) return null;
      const style = stageDisplay(stage.stageCode);
      const label = stage.label || style.label;
      const band = { className: 'tg-band ' + style.band + ' ' + style.text,
        style: { left: start + '%', width: end - start + '%' }, title: label };
      return onPickEpisode ? <button type="button" key={i} {...band} onClick={onPickEpisode}>{label}</button>
        : <span key={i} {...band}>{label}</span>;
    })}
    {mode !== 'stage' && <>
      {right > left && <span className="tg-span" style={{ left: left + '%', width: right - left + '%' }} />}
      {dated.map(({ index, step, date }) => {
        const pos = axis.toPercent(date);
        const end = !step.appointmentStart && step.windowEnd ? axis.toPercent(Date.parse(step.windowEnd)) : pos;
        if (pos > 100 || end < 0) return null;
        const x = Math.max(0, pos);
        const length = Math.max(0, Math.min(end, 100) - x);
        const lane = lanes.findIndex(edge => edge + 16 <= x * width / 100);
        const row = lane < 0 ? 0 : lane;
        lanes[row] = (x + length) * width / 100;
        const label = [step.label, STATUS_CONFIG[step.status].label, stepDate(step)].join(' · ');
        return <button type="button" key={index} aria-label={label} title={label}
          aria-pressed={current === step} onClick={() => onPick(step)}
          className={'tg-marker tg-' + step.status + (length > 0 ? ' tg-window' : '')}
          style={{ left: x + '%', width: length ? length + '%' : undefined, top: (showStages ? 43 : 35) + [0, 15, -15][row] }}>
          {length * width > 7500 && <span>{step.label}</span>}
        </button>;
      })}
      {!dated.length && <span className="tg-undated">{episode.steps.length ? 'Dátum nélkül' : 'Nincs lépés'}</span>}
    </>}
  </div>;
}

function Details({ episode, step, onPick, outside, showAll }: {
  episode: TimelineEpisode; step?: TimelineStep; onPick: (s: TimelineStep) => void; outside: boolean; showAll: () => void;
}) {
  const { patientId, episodeId } = episode;
  const care = step?.stepCode.startsWith('care:');
  const href = step && !care && (step.workPhaseId || step.status === 'planned')
    ? buildWorklistUrl(patientId, episodeId, step.stepCode, step.pool, step.workPhaseId)
    : treatmentPlannerHref(patientId, episodeId);
  const stage = episode.currentStageLabel || stageDisplay(episode.currentStageCode).label;
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = list.current;
    const button = box?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (!box || !button) return;
    if (button.offsetTop < box.scrollTop || button.offsetTop + button.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = button.offsetTop;
    }
  }, [step, episodeId]);
  return <aside className="tg-details" aria-label="Kiválasztott kezelés">
    <div className="tg-info">
      <Link className="tg-name" href={treatmentWorkspaceHref(patientId, episodeId)}>
        {episode.patientName}<ArrowUpRight size={16} aria-hidden />
      </Link>
      <p>{episode.carePathwayName || episode.treatmentTypeLabel || episode.reason}</p>
      <p>{episode.assignedProviderName || 'Nincs kijelölt orvos'}</p>
      {stage !== '—' && <p className="tg-stage">{stage}</p>}
      {episode.etaHeuristic && <p>Becsült befejezés · {fullDate.format(new Date(episode.etaHeuristic))}</p>}
      {!!episode.obstacles?.length && <Link className="tg-block" href={treatmentWorkspaceHref(patientId, episodeId) + '#akadalyok'}>
        <AlertCircle size={14} />{episode.obstacles.map(b => blockLabel(b.key)).join(', ')}
      </Link>}
    </div>
    <div className="tg-info tg-focus" aria-live="polite">
      {step && <>
        <strong>{step.label}</strong>
        <p><i className={'tg-dot tg-' + step.status} /> {STATUS_CONFIG[step.status].label}
          {step.durationMinutes > 0 && ' · ' + step.durationMinutes + ' perc'}</p>
        <p><Clock size={13} aria-hidden /> {stepDate(step)}</p>
        {step.appointmentConflict && <p className="tg-block" role="alert">
          Az alkalom foglalása másik vizit munkafázisához kapcsolódik. Ellenőrizd az időpontok előzményeit.
        </p>}
        {step.appointmentId && !step.appointmentConflict && !episode.patientDeceased && episode.status === 'open' &&
          <Link className="tg-primary" prefetch={false} href={appointmentManagementHref({ id: step.appointmentId, patientId, episodeId })}>
            Időpont kezelése <ArrowUpRight size={15} />
          </Link>}
        {outside && <button type="button" onClick={showAll}>Mutasd a teljes idővonalon</button>}
      </>}
      {care ? <Link className="tg-primary" href={treatmentWorkspaceHref(patientId, episodeId, step?.appointmentId)}>
        Gondozás megnyitása <ArrowUpRight size={15} />
      </Link> : episode.status === 'open' && !episode.patientDeceased && <Link className="tg-primary" href={href}>
        Megnyitás a tervezőben <ArrowUpRight size={15} />
      </Link>}
    </div>
    <h3><ListChecks size={16} aria-hidden /> Kezelési lépések · {episode.steps.length}</h3>
    <div className="tg-step-list" ref={list}>
      {episode.steps.map((s, i) => <button type="button" key={i} aria-pressed={s === step} onClick={() => onPick(s)}>
        <i className={'tg-dot tg-' + s.status} />
        <span>{s.label}<small>{STATUS_CONFIG[s.status].label} · {stepDate(s)}</small></span>
      </button>)}
      {!episode.steps.length && <p>Még nincs kezelési lépés.</p>}
    </div>
  </aside>;
}

export function ClinicTimeline({ episodes, meta, axis, viewMode, onView, picked, onToggle, zoom, onZoom, attention }: Props) {
  const [focus, setFocus] = useState<{ id: string; step?: TimelineStep }>();
  const current = episodes.find(e => e.episodeId === focus?.id) ?? episodes[0];
  const selected = focus?.id === current.episodeId && focus.step && current.steps.includes(focus.step)
    ? focus.step : initialStep(current, axis.nowMs);
  const width = minTrackWidthPx(zoom, axis);
  const { scroll, header, center, outside } = useTimelineViewport(axis, width, selected);
  const virtual = episodes.length > 30;
  const rows = useVirtualizer({
    count: episodes.length, enabled: virtual, getScrollElement: () => scroll.current,
    estimateSize: () => ROW, overscan: 6, scrollMargin: HEADER,
  });
  function row(ep: TimelineEpisode) {
    const active = ep === current;
    const pickedPatient = picked.find(p => p.patientId === ep.patientId);
    const checked = pickedPatient?.episodeId === ep.episodeId;
    const restricted = ep.patientDeceased ? 'Az ellátás lezárult.' : ep.status !== 'open' ? 'Lezárt kezelés'
      : !checked && pickedPatient ? 'Ehhez a beteghez már kijelöltél egy kezelést.'
      : !checked && picked.length >= 5 ? 'Legfeljebb 5 beteg jelölhető ki.' : undefined;
    const treatment = ep.treatmentTypeLabel || ep.carePathwayName || ep.currentStageLabel || ep.reason;
    const steps = ep.steps.filter(s => !s.stepCode.startsWith('care:'));
    const done = steps.filter(s => s.status === 'completed').length;
    return <div key={ep.episodeId} className={'tg-row' + (active ? ' tg-active' : '')} style={{ height: ROW }}>
      <div className="tg-label">
        {onToggle && <input type="checkbox" checked={checked} disabled={!!restricted}
          aria-label={'Kijelölés · ' + ep.patientName + ' · ' + treatment} title={restricted || 'Kezelési terv kijelölése'}
          onChange={() => onToggle(ep)} />}
        <button type="button" aria-pressed={active} onClick={() => setFocus({ id: ep.episodeId })}>
          <strong>{!!ep.obstacles?.length && <AlertCircle size={13} />} {ep.patientName}</strong>
          <small>{treatment}</small>
          {steps.length > 0 && <span className="tg-progress"><span><i style={{ width: done / steps.length * 100 + '%' }} /></span>
            {done}/{steps.length}</span>}
        </button>
      </div>
      <TimelineTrack episode={ep} width={width} axis={axis} mode={viewMode}
        current={active ? selected : undefined} onPickEpisode={() => setFocus({ id: ep.episodeId })}
        onPick={step => setFocus({ id: ep.episodeId, step })} />
    </div>;
  }

  return <section className={'tg-board tg-mode-' + viewMode} aria-label="Kezelési tervek idővonala">
    <header className="tg-head">
      <h2><GanttChart size={19} aria-hidden />{episodes.length} kezelés</h2>
      <span>{attention} figyelmet igényel</span>
      <div className="tg-switch" role="group" aria-label="Idővonal nézetmód">
        {modes.map(([v, label]) => <button type="button" key={v} onClick={() => onView(v)} aria-pressed={viewMode === v}>{label}</button>)}
      </div>
      <button type="button" className="tg-now" onClick={() => center(axis.todayPercent)}>
        <CalendarDays size={15} aria-hidden />Ma
      </button>
    </header>
    <div className="tg-layout">
      <div ref={scroll} className="tg-scroll" role="region" tabIndex={0} aria-label="Naptári sávok">
        <TimelineCalendar axis={axis} width={width} header={header}>
          {virtual ? <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
            {rows.getVirtualItems().map(vi => <div key={vi.key} className="tg-virtual" style={{ top: vi.start - HEADER }}>
              {row(episodes[vi.index])}
            </div>)}
          </div> : episodes.map(row)}
        </TimelineCalendar>
      </div>
      <Details episode={current} step={selected} outside={outside} showAll={() => onZoom('auto')}
        onPick={step => setFocus({ id: current.episodeId, step })} />
    </div>
    <footer className="tg-key">
      {viewMode !== 'stage' && <div>
        {(['completed', 'booked', 'planned'] as const).map(s =>
          <span key={s}><i className={'tg-dot tg-' + s} />{STATUS_CONFIG[s].label}</span>)}
      </div>}
      {viewMode !== 'steps' && <StageLegend entries={meta?.stageLegend} />}
      {meta?.fetchedAt && <span>Frissítve · {clinicTime(meta.fetchedAt)}</span>}
    </footer>
  </section>;
}
