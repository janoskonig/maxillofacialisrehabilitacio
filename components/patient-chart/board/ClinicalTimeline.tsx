'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { clinicDay, visitLabel } from '@/lib/appointment-navigation';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { kinds } from '@/lib/episode-clinical/guide';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { PatientChart } from '@/lib/patient-chart/model';
import type { Appointment } from '@/hooks/useAppointmentBooking';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import './timeline.css';

type Visit = Appointment & { durationMinutes?: number | null; typeLabel?: string | null; dentistName?: string | null };
interface TimelineProps {
  chart: PatientChart;
  visits: Visit[];
  items: WorklistItemBackend[];
  reviews: EpisodeClinicalReview[];
  mode?: 'overview' | 'overflow';
}

type Band = { name: string; tone: string };
type Milestone = { band: Band; day: string; end?: string; title: string; detail?: string; pending?: boolean; planned?: boolean };

const dayFormat = new Intl.DateTimeFormat('hu-HU', {
  year: 'numeric', month: 'short', day: '2-digit', timeZone: 'UTC',
});

function asDay(value?: string | null) {
  if (!value) return '';
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? clinicDay(parsed) : '';
}

// Keep imprecise surgical dates as recorded, without inventing a month or day.
function label(day: string) {
  if (!day) return 'Dátum nélkül';
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))) return day;
  return dayFormat.format(new Date(day));
}

function visitDetail(visit: Visit, day: string, today: string) {
  if (visit.appointmentStatus) return getAppointmentStatusDisplay(visit.appointmentStatus, visit.isLate).label;
  if (visit.approvalStatus === 'rejected') return 'Elutasítva';
  if (day && day < today) return 'Nincs rögzített eredmény';
  if (visit.approvalStatus === 'approved') return 'Visszaigazolva';
  if (visit.approvalStatus === 'pending') return 'Visszajelzésre vár';
  return 'Lefoglalva';
}

const historyBand = { name: 'Kórelőzmény', tone: 'blue' };
const otherBand = { name: 'További vizitek', tone: 'violet' };
const sortKey = (day: string) => day.match(/^\d{4}(?:-\d{2}){0,2}/)?.[0] || '9999';

function milestones({ chart, visits, items, reviews }: TimelineProps, today: string) {
  const events: Milestone[] = [];
  const episodes = [...chart.episodes].sort((a, b) => a.openedOn.localeCompare(b.openedOn));
  const bands = new Map<string, Band>();
  episodes.forEach((episode, index) => {
    const active = episode.status === 'open';
    const name = String(index + 1).padStart(2, '0') + ' ' + (episode.title || 'Epizód');
    const band = { name: name + (active ? ' • Folyamatban' : ''), tone: active ? 'teal' : index % 2 ? 'violet' : 'blue' };
    bands.set(episode.id, band);
    events.push({ band, day: episode.openedOn, title: 'Új epizód', detail: episode.reason });
  });
  for (const { surgery } of chart.surgeries) {
    events.push({ band: historyBand, day: surgery.occurredOn || surgery.approximateDate,
      title: surgery.procedure || 'Műtét', detail: surgery.institution || surgery.indication });
  }
  for (const referral of chart.referrals) {
    if (referral.day) events.push({ band: historyBand, day: referral.day,
      title: 'Beutalás', detail: referral.doctor || referral.institution || referral.indication });
  }

  const patientVisits = visits.filter(v => v.patientId === chart.patientId);
  const patientItems = items.filter(i => i.patientId === chart.patientId);
  const visitIds = new Set(patientVisits.map(v => v.id));
  const guides = new Map(reviews.filter(r => r.patientId === chart.patientId).map(r => [r.id, r.content.guided]));
  const radiationIds = new Set<string>();
  for (const exam of chart.exams) {
    const guide = guides.get(exam.id);
    // Follow-up examinations can carry an unchanged copy of earlier radiotherapy.
    for (const row of guide?.rows.radiation || []) {
      if (radiationIds.has(row.id) || !(row.start || row.end || row.dose || row.area || row.unknown)) continue;
      radiationIds.add(row.id);
      events.push({ band: historyBand, day: row.start || row.end || '', end: row.end,
        title: !row.start && row.end ? 'Sugárkezelés vége' : 'Sugárkezelés',
        detail: [row.dose && row.dose + ' Gy', row.area].filter(Boolean).join(' · ') });
    }
    if (guide?.appointmentId && visitIds.has(guide.appointmentId)) continue;
    events.push({ band: bands.get(exam.episodeId) || otherBand, day: exam.effectiveOn,
      title: guide ? kinds[guide.kind] : 'Vizsgálat', detail: exam.diagnosis || exam.bno || undefined });
  }

  const scheduledPhases = new Set<string>();
  for (const visit of patientVisits) {
    const day = visit.occurredOn || asDay(visit.startTime);
    const phase = patientItems.find(i => i.bookedAppointmentId === visit.id || i.currentAppointmentId === visit.id
      || (visit.workPhaseId && visit.workPhaseId === i.workPhaseId));
    const pending = !visit.appointmentStatus && visit.approvalStatus !== 'rejected';
    if (pending && visit.workPhaseId) scheduledPhases.add(visit.workPhaseId);
    events.push({ band: bands.get(visit.episodeId || phase?.episodeId || '') || otherBand, day,
      title: visitLabel({ ...visit, stepLabel: visit.stepLabel || phase?.stepLabel }),
      detail: visitDetail(visit, day, today), pending });
  }

  for (const item of patientItems) {
    if (item.stepStatus === 'skipped' || item.stepStatus === 'completed') continue;
    const band = bands.get(item.episodeId) || otherBand;
    const title = item.stepLabel || item.nextStep;
    if (item.bookedAppointmentId) {
      if (item.bookedAppointmentStartTime && !visitIds.has(item.bookedAppointmentId)) {
        events.push({ band, day: asDay(item.bookedAppointmentStartTime), title, detail: 'Lefoglalva', pending: true });
        visitIds.add(item.bookedAppointmentId);
      }
      continue;
    }
    // A planning window is not a booking. Do not generate a visit from a default or blocked worklist row.
    if (!item.workPhaseId || scheduledPhases.has(item.workPhaseId) || item.status === 'blocked'
      || item.stepStatus !== 'pending' || !item.windowStart) continue;
    const day = asDay(item.windowStart);
    const end = asDay(item.windowEnd);
    if (!day) continue;
    const detail = day === end ? 'Javasolt időpont' : end ? 'Tervezett időszak' : 'Legkorábbi időpont';
    events.push({ band, day, end, title, detail, pending: true, planned: true });
  }
  return events.sort((a, b) => sortKey(a.day).localeCompare(sortKey(b.day)));
}

// The overview prioritises episode openings, operations and the next booking.
// The full chronology stays expanded further down the chart for longer histories.
function highlights(events: Milestone[], today: string) {
  const important = new Set<Milestone>();
  const add = (e?: Milestone) => { if (e && important.size < 8) important.add(e); };
  add(events.find(e => e.pending && !e.planned && e.day >= today));
  add(events.find(e => e.planned && e.day >= today));
  const recent = [...events].reverse();
  recent.filter(e => e.title === 'Új epizód' || e.band === historyBand).forEach(add);
  const days = new Set(Array.from(important, e => e.day));
  for (const e of recent) {
    if (!days.has(e.day) && !e.planned) { add(e); days.add(e.day); }
  }
  recent.forEach(add);
  return events.filter(e => important.has(e));
}

function rangeLabel(start: string, end?: string) {
  if (!end || start === end) return label(start);
  const exact = /^\d{4}-\d{2}-\d{2}$/;
  if (!exact.test(start) || !exact.test(end)) return label(start) + ' – ' + label(end);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const from = (sameYear ? start : start.slice(2)).replace(/-/g, '.');
  const to = end.slice(sameYear ? 5 : 2).replace(/-/g, '.');
  return from + '. – ' + to + '.';
}

function TimelineRow({ row }: { row: Milestone[] }) {
  // Repeat a band after a line break or an overlapping episode, preserving chronological order.
  const groups: { band: Band; span: number }[] = [];
  for (const { band } of row) {
    const previous = groups[groups.length - 1];
    if (previous?.band === band) previous.span++;
    else groups.push({ band, span: 1 });
  }
  return (
    <div className="mrtl-row" style={{ gridTemplateColumns: 'repeat(' + row.length + ', minmax(0, 1fr))' }}>
      {groups.map(({ band, span }, index) => (
        <div key={index} className={'mrtl-band mrtl-' + band.tone} style={{ gridColumn: 'span ' + span }}>
          {band.name}
        </div>
      ))}
      {row.map(({ band, day, end, title, detail, pending }, index) => (
        <div key={index} className={'mrtl-event mrtl-' + band.tone + (pending ? ' mrtl-pending' : '')}>
          <div className="mrtl-date">
            <span className="sr-only">{band.name} </span>
            {rangeLabel(day, end)}
          </div>
          <strong>{title}</strong>
          {detail && <div className="mrtl-detail">{detail}</div>}
        </div>
      ))}
    </div>
  );
}

export function ClinicalTimeline({ chart, visits, items, reviews, mode }: TimelineProps) {
  const today = clinicDay(new Date());
  const history = useMemo(() => milestones({ chart, visits, items, reviews }, today), [chart, visits, items, reviews, today]);
  const hidden = mode === 'overflow' && history.length <= 8;
  const ref = useRef<HTMLElement>(null);
  const [columns, setColumns] = useState(8);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      setColumns(Math.min(8, Math.max(1, Math.floor((entry.contentRect.width + 8) / 146))));
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [hidden]);
  if (hidden) return null;
  const compact = mode === 'overview' && history.length > 8;
  const events = compact ? highlights(history, today) : history;
  const heading = mode === 'overflow' ? 'Teljes eseménysor' : 'Klinikai idővonal';
  const years = events.flatMap(e => [e.day, e.end]).map(d => d?.match(/^\d{4}/)?.[0]).filter(Boolean).sort();
  const range = Array.from(new Set([years[0], years[years.length - 1]])).join(' – ');
  const rows = [];
  const perRow = Math.ceil(events.length / Math.max(1, Math.ceil(events.length / columns)));
  for (let i = 0; i < events.length; i += perRow) rows.push(events.slice(i, i + perRow));
  return (
    <section ref={ref} className="mr-card mrtl-panel" aria-label={heading}>
      <div className="mr-card-head">
        <h2>{heading}</h2>
        {events.length > 0 && <span>{range && range + ' / '}{compact ? 'Kiemelt mérföldkövek · ' + history.length + ' esemény részletesen lejjebb' : 'Mérföldkövek az események sorrendjében'}</span>}
      </div>
      {rows.map((row, i) => <TimelineRow key={i} row={row} />)}
      {!events.length && <div className="mrtl-detail">Még nincs rögzített klinikai esemény.</div>}
    </section>
  );
}
