'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowUpRight, CalendarDays, Check, ClipboardList, MapPin, Stethoscope } from 'lucide-react';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import type { Appointment } from '@/hooks/useAppointmentBooking';
import { getAppointmentTypeLabel } from '@/lib/appointment-constants';
import { appointmentManagementHref, clinicDay, visitTime } from '@/lib/appointment-navigation';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import type { WorklistItemBackend as Phase, WorklistMergedPhasePart } from '@/lib/worklist-types';

export type Visit = Appointment & { dentistName?: string | null; durationMinutes?: number | null; typeLabel?: string | null };
interface Props {
  patientId: string;
  episodeId?: string | null;
  episodeTitles?: Record<string, string>;
  items: Phase[];
  planStatus?: 'loading' | 'success' | 'error';
  deceased: boolean;
}

const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900';
const heading = 'flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100';
const link = 'inline-flex items-center gap-1 font-medium text-teal-700 hover:underline dark:text-teal-300';
const secondary = 'text-slate-600 dark:text-slate-300';
const warning = 'text-amber-800 dark:text-amber-300';
const date = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: 'short', day: 'numeric' });

// The listing is ordered oldest first. Even a long history must not hide a future booking.
async function appointments(patientId: string, signal: AbortSignal) {
  const result = new Map<string, Visit>();
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ patientId, page: String(page), limit: '100' });
    const res = await fetch('/api/appointments?' + query, { signal, credentials: 'include', cache: 'no-store' });
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (!Array.isArray(data?.appointments)) throw new Error();
    for (const row of data.appointments) {
      if (row.patientId === patientId && row.id && Number.isFinite(Date.parse(row.startTime))) result.set(row.id, row);
    }
    if (!data.appointments.length || !(data.pagination?.totalPages > page)) break;
    signal.throwIfAborted();
  }
  return Array.from(result.values()).sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
}

export function phaseLabel(item: Phase) {
  const parts: WorklistMergedPhasePart[] = item.mergedWorkPhaseParts?.length ? item.mergedWorkPhaseParts : [
    { label: item.stepLabel || item.nextStep, toothNumber: item.phaseToothNumber, jaw: item.phaseJaw },
  ];
  return parts.map(part => [
    part.label && part.label !== '-' ? part.label : 'Munkafázis',
    part.toothNumber && part.toothNumber + '. fog',
    part.jaw && (part.jaw === 'felso' ? 'felső állcsont' : 'alsó állcsont'),
  ].filter(Boolean).join(' · ')).join(' + ');
}

function appointmentStatus(row: Visit, now: number) {
  if (row.approvalStatus === 'rejected') return 'Elutasítva';
  if (row.appointmentStatus || row.isLate) return getAppointmentStatusDisplay(row.appointmentStatus, row.isLate).label;
  const { start, end } = visitTime(row);
  if (end <= now) return 'Eredmény nélkül';
  if (row.approvalStatus === 'pending') return 'Válaszra vár';
  if (start <= now) return 'Folyamatban';
  return row.approvalStatus === 'approved' ? 'Elfogadva' : 'Foglalt';
}

function Visits({ rows, items, deceased, episodeTitles }: Pick<Props, 'items' | 'deceased' | 'episodeTitles'> & { rows: Visit[] }) {
  const now = Date.now();
  const upcoming = deceased ? [] : rows.filter(row => !row.appointmentStatus && row.approvalStatus !== 'rejected'
    && row.timePrecision !== 'day' && visitTime(row).end > now);
  const recent = rows.filter(row => !upcoming.includes(row) && Date.parse(row.startTime) <= now).reverse();
  const attended = recent.find(row => row.appointmentStatus === 'completed' || row.appointmentStatus === 'unsuccessful');

  function entry(row: Visit, label: string, highlight = false) {
    const phase = items.find(item => item.episodeId === row.episodeId &&
      (item.bookedAppointmentId === row.id || item.currentAppointmentId === row.id ||
        (row.workPhaseId && row.workPhaseId === item.workPhaseId)));
    const details = [phase ? phaseLabel(phase) : row.stepLabel, row.typeLabel, getAppointmentTypeLabel(row.appointmentType)];
    const title = Array.from(new Set(details.filter(Boolean))).join(' · ') || 'Vizit';
    const provider = row.dentistName || row.dentistEmail;
    const place = [row.cim, row.teremszam && row.teremszam + '. terem'].filter(Boolean).join(' · ');
    const status = appointmentStatus(row, now);
    return <article key={row.id} className={highlight
      ? 'rounded-lg bg-teal-50 p-3 dark:bg-teal-950/50'
      : 'border-t border-slate-100 pt-3 dark:border-slate-800'}>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h4 className={secondary}>{label}</h4>
        <span className={status === 'Válaszra vár' || status === 'Eredmény nélkül' ? warning : 'font-medium'}>{status}</span>
      </div>
      <p className="mt-1 text-sm font-semibold tabular-nums">
        <AppointmentDateTime appointment={row} />
        {row.timePrecision !== 'day' && !!row.durationMinutes && <span className="font-normal"> · {row.durationMinutes} perc</span>}
      </p>
      <p className="mt-0.5 font-medium">{title}</p>
      {(!row.episodeId || episodeTitles?.[row.episodeId]) &&
        <p className={secondary}>{row.episodeId ? episodeTitles?.[row.episodeId] : 'Kezeléstől független időpont'}</p>}
      {provider && <p className="mt-1 flex items-start gap-1.5"><Stethoscope size={14} className="mt-0.5 shrink-0" aria-hidden />{provider}</p>}
      {place && <p className="flex items-start gap-1.5"><MapPin size={14} className="mt-0.5 shrink-0" aria-hidden />{place}</p>}
      {row.attemptFailedReason && <p className={'mt-1 whitespace-pre-wrap ' + warning}>{row.attemptFailedReason}</p>}
      {row.completionNotes && <p className="mt-2 whitespace-pre-wrap border-l-2 border-teal-400 pl-2">{row.completionNotes}</p>}
      {!deceased && highlight && <Link className={'mt-2 ' + link} prefetch={false} href={appointmentManagementHref(row)}>
        Időpont kezelése <ArrowUpRight size={14} aria-hidden />
      </Link>}
    </article>;
  }

  return <div className="mt-3 space-y-3">
    {!deceased && !upcoming.length && <p className={secondary}>Nincs közelgő időpont.</p>}
    {upcoming.map((row, i) => entry(row, i ? 'További időpont' :
      Date.parse(row.startTime) <= now ? 'Aktuális időpont' : 'Következő időpont', i === 0))}
    {recent[0] && recent[0] !== attended && entry(recent[0], 'Legutóbbi időpont')}
    {attended && entry(attended, 'Legutóbbi vizit')}
    {recent.slice(1).filter(row => row !== attended).map(row => entry(row, 'Korábbi időpont'))}
    {!recent.length && <p className={secondary}>Nincs korábbi időpont.</p>}
  </div>;
}

function windowLabel(item: Phase) {
  const start = Date.parse(item.windowStart || '');
  const end = Date.parse(item.windowEnd || '');
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 'Nincs kijelölt időszak';
  const from = date.format(start);
  const to = date.format(end);
  return 'Tervezett időszak · ' + (from === to ? from : from + ' – ' + to);
}

function Plan({ phases, visits }: { phases: Phase[]; visits: Visit[] }) {
  // The backend supplies a suggested first consultation even without a saved plan.
  const suggested = phases.length === 1 && phases[0].stepCode === 'consult_1' &&
    !phases[0].workPhaseId && !phases[0].bookedAppointmentId && !phases[0].stepStatus;
  if (suggested) return <p className={'mt-2 ' + secondary}>
    Nincs rögzített munkafázis. Javasolt első alkalom · {phaseLabel(phases[0])}
  </p>;
  const blocked = phases.find(item => item.status === 'blocked');
  const steps = phases.filter(item => item.status !== 'blocked' || item.workPhaseId);
  const kept = steps.filter(item => item.stepStatus !== 'skipped');
  const done = kept.filter(item => item.stepStatus === 'completed').length;
  const scheduled = kept.filter(item => item.stepStatus !== 'completed' && item.bookedAppointmentId).length;
  const waiting = kept.length - done - scheduled;
  const actual = steps.map(item => visits.find(row => row.episodeId === item.episodeId &&
    (row.id === item.bookedAppointmentId || row.id === item.currentAppointmentId)));
  const dates = steps.map((item, i) => {
    const row = actual[i];
    if (item.stepStatus === 'completed') return row?.appointmentStatus === 'completed' ? row.startTime : null;
    return item.stepStatus !== 'skipped' && item.bookedAppointmentId ? row?.startTime || item.bookedAppointmentStartTime : null;
  });

  return <>
    {blocked && <p className={'mt-2 rounded-lg bg-amber-50 p-2 dark:bg-amber-950/40 ' + warning}>
      {blocked.blockedReason || 'Az ütemezés akadályozott.'}
    </p>}
    {kept.length > 0 && <div className="my-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <strong>{done} / {kept.length} munkafázis kész</strong>
        <span className={secondary}>{scheduled} foglalt · {waiting} időpont nélkül</span>
      </div>
      <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700" aria-hidden>
        <div className="bg-teal-600" style={{ width: done / kept.length * 100 + '%' }} />
        <div className="bg-sky-400" style={{ width: scheduled / kept.length * 100 + '%' }} />
      </div>
    </div>}
    <ol className="divide-y divide-slate-100 dark:divide-slate-800">
      {steps.map((item, i) => {
        const completed = item.stepStatus === 'completed';
        const skipped = item.stepStatus === 'skipped';
        const booked = !completed && !skipped && !!item.bookedAppointmentId;
        const reserved = actual[i]?.durationMinutes;
        const overdue = !completed && !skipped && !booked && item.overdueByDays > 0;
        const status = completed ? 'Kész' : skipped ? 'Kihagyva' : booked ? 'Foglalt' : overdue ? item.overdueByDays + ' napja lejárt' : 'Időpont nélkül';
        const start = dates[i];
        const previous = dates[i - 1];
        const gap = previous && start && Number.isFinite(Date.parse(previous)) && Number.isFinite(Date.parse(start))
          ? (Date.parse(clinicDay(new Date(start))) - Date.parse(clinicDay(new Date(previous)))) / 86400000 : null;
        return <li key={item.workPhaseId || i} className="flex items-start gap-2 py-2.5 last:pb-0">
          <span className={'mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full text-xs font-medium ' +
            (completed ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300')}>
            {completed ? <Check size={14} aria-hidden /> : i + 1}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <strong className="font-medium">{phaseLabel(item)}</strong>
              <span className={overdue ? warning : booked ? 'text-sky-700 dark:text-sky-300' : secondary}>{status}</span>
            </div>
            <p className={'mt-0.5 ' + secondary}>
              {start ? <AppointmentDateTime appointment={actual[i] || { startTime: start }} />
                : !completed && !skipped && !booked ? windowLabel(item) : null}
              {item.durationMinutes > 0 && <span>{start || (!completed && !skipped && !booked) ? ' · ' : ''}Tervezett idő · {item.durationMinutes} perc</span>}
              {gap !== null && gap > 0 && <span> · {gap} nappal az előző után</span>}
              {booked && !!reserved && reserved < item.durationMinutes &&
                <span className={'block font-medium ' + warning}>A foglalt idősáv rövidebb · {reserved} perc</span>}
            </p>
          </div>
        </li>;
      })}
    </ol>
  </>;
}

export function CareSchedule(props: Props) {
  if (!props.patientId) return null;
  return <Schedule key={props.patientId} {...props} />;
}

export function usePatientAppointments(patientId: string) {
  const [rows, setRows] = useState<Visit[] | null>();
  const [revision, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = (event: Event) => {
      if ((event as CustomEvent).detail?.patientId === patientId) retry(n => n + 1);
    };
    window.addEventListener('treatment-flow:changed', refresh);
    setRows(undefined);
    appointments(patientId, controller.signal).then(result => {
      if (!controller.signal.aborted) setRows(result);
    }).catch(() => { if (!controller.signal.aborted) setRows(null); });
    return () => {
      controller.abort();
      window.removeEventListener('treatment-flow:changed', refresh);
    };
  }, [patientId, revision]);

  return { rows, retry: () => retry(n => n + 1) };
}

function Schedule(props: Props) {
  const appointments = usePatientAppointments(props.patientId);
  return <ScheduleDetails {...props} {...appointments} />;
}

export function ScheduleDetails({ patientId, items, episodeId, episodeTitles, deceased, planStatus = 'success', rows, retry }:
  Props & ReturnType<typeof usePatientAppointments>) {
  const own = items.filter(item => item.patientId === patientId && item.episodeId)
    .sort((a, b) => (a.episodeOrder ?? 0) - (b.episodeOrder ?? 0) || (a.stepSeq ?? 0) - (b.stepSeq ?? 0));
  const plans = new Map<string, Phase[]>();
  for (const item of own) {
    if (!plans.has(item.episodeId)) plans.set(item.episodeId, []);
    plans.get(item.episodeId)!.push(item);
  }
  const groups = Array.from(plans).sort(([a], [b]) => Number(b === episodeId) - Number(a === episodeId));
  const closed = deceased || !!rows?.some(row => row.patientDeceased);

  return <div className="grid min-w-0 gap-4 text-[13px] leading-5 text-slate-800 [overflow-wrap:anywhere] lg:grid-cols-2 dark:text-slate-100">
    <section aria-label="Időpontok és vizitek" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={heading}><CalendarDays size={17} className="text-teal-600 dark:text-teal-400" aria-hidden />Időpontok és vizitek</h3>
        {!closed && <Link className={link} prefetch={false} href={treatmentPlannerHref(patientId) + '?appointments=1'}>
          Összes időpont <ArrowUpRight size={14} aria-hidden />
        </Link>}
      </div>
      {rows === undefined ? <p className="mt-3" role="status">Időpontok betöltése…</p> :
        rows === null ? <p className="mt-3" role="alert">Az időpontok nem tölthetők be.{' '}
          <button type="button" className={link} onClick={retry}>Időpontok újratöltése</button></p> :
        <Visits rows={rows} deceased={closed} items={own} episodeTitles={episodeTitles} />}
    </section>
    <section aria-label="Kezelési terv" className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={heading}><ClipboardList size={17} className="text-teal-600 dark:text-teal-400" aria-hidden />Kezelési terv</h3>
        {!closed && <Link className={link} prefetch={false} href={treatmentPlannerHref(patientId, episodeId)}>
          Tervező megnyitása <ArrowUpRight size={14} aria-hidden />
        </Link>}
      </div>
      {closed ? <p className={'mt-3 ' + secondary}>Lezárt ellátás · nincs további ütemezés.</p> :
        planStatus === 'loading' ? <p role="status" className="mt-3">Terv betöltése…</p> :
        planStatus === 'error' ? <p role="alert" className="mt-3">A kezelési terv nem tölthető be.</p> :
        !groups.length ? <p className={'mt-3 ' + secondary}>Nincs ütemezhető kezelési terv.</p> :
        groups.map(([id, phases], index) => <div key={id} className="mt-3 border-slate-200 [&+div]:border-t [&+div]:pt-3 dark:border-slate-700">
          {(groups.length > 1 || (episodeId && episodeId !== id)) &&
            <h4 className="font-semibold">{episodeTitles?.[id] || phases[0].treatmentTypeLabel || (index + 1) + '. kezelés'}</h4>}
          <Plan phases={phases} visits={rows || []} />
        </div>)}
    </section>
  </div>;
}
