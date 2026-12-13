'use client';

import { formatVisitGap } from '@/lib/visit-plan-constants';
import { useEffect, useRef, type ReactNode } from 'react';
import { CalendarDays, CheckCircle2, ChevronDown, Pencil } from 'lucide-react';
import {
  formatShortDateTime, phaseScopeText, summarizeVisitStatusV2,
  visitDateInfoV2, visitDisplayLabel, visitHasOpenAppointment, visitTotalMinutes, visitGapDays, visitTimeConflict,
  type EpisodeStep, type StepProjectionInfo, type VisitGroup,
} from './visit-plan-types';

interface Props {
  groups: VisitGroup[];
  unassignedCount: number;
  unattachedCount: number;
  projectionByPhaseId: Map<string, StepProjectionInfo>;
  getStepLabel: (step: EpisodeStep) => string;
  renderBooking: (group: VisitGroup) => ReactNode;
  onEdit: (id?:string) => void;
  appointmentId?: string;
  /** null means the requested phase is stale, ambiguous or unassigned. */
  rebookVisitId?: string | null;
  onManageAppointments?: (appointmentId?: string) => void;
}

/** The everyday view uses the same visits and booking actions as the plan editor. */
export function PlanVisitOverview({
  groups, unassignedCount, unattachedCount, projectionByPhaseId,
  getStepLabel, renderBooking, onEdit, onManageAppointments, appointmentId, rebookVisitId,
}: Props) {
  const remaining = groups.filter((g) => !['teljesult', 'kihagyva'].includes(summarizeVisitStatusV2(g.visit, g.primaries).key));
  const finished = groups.filter((g) => !remaining.includes(g));

  const target = remaining.find(g => g.visit.id === rebookVisitId &&
    !visitHasOpenAppointment(g.visit) && g.primaries.every(p => p.status !== 'scheduled'));
  const targetRow = useRef<HTMLLIElement>(null);
  const warningRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (rebookVisitId === undefined) return;
    (targetRow.current ?? warningRef.current)?.scrollIntoView?.({ block: 'center' });
  }, [rebookVisitId]);

  const renderRow = (group: VisitGroup, next = false) => {
    const { visit, phases, primaries } = group;
    const status = summarizeVisitStatusV2(visit, primaries);
    const booked = visitHasOpenAppointment(visit);
    const date = visitDateInfoV2(visit, primaries, projectionByPhaseId);
    const minutes = visitTotalMinutes(visit, phases);
    const selected = group === target || (!!appointmentId && appointmentId === visit.appointmentId);
    const warning = visitTimeConflict(visit,phases);
    const gap = groups.indexOf(group)>0 ? '+ '+formatVisitGap(visitGapDays(visit)) : null;
    const scopes = Array.from(new Set(phases.map(phaseScopeText).filter(Boolean)));
    const activePhases = phases.filter((p) => p.status !== 'skipped');
    // Canceled or missed appointments must never look like a secured slot.
    const dateText = booked && visit.appointmentStart
      ? formatShortDateTime(visit.appointmentStart)
      : date?.kind === 'window' ? `Tervezett: ${date.text}`
        : date?.kind === 'done' ? date.text : null;
    return (
      <li key={visit.id} ref={group === target ? targetRow : undefined} id={visit.appointmentId?'appointment-'+visit.appointmentId:undefined} aria-current={selected?'true':undefined}
        className={`flex flex-wrap items-center gap-3 px-4 py-4 ${selected?'ring-inset ring-2 ring-teal-700':''} ${next?'bg-teal-50/60 dark:bg-teal-950/20':''}`}>
        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm ${next ? 'bg-medical-primary text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-500'}`}>
          {status.key === 'teljesult' ? <CheckCircle2 className="h-4 w-4" /> : groups.indexOf(group) + 1}
        </div>
        <div className="min-w-0 basis-[calc(100%-3rem)] flex-grow md:basis-1/4">
          {next && <p className="mb-1 text-sm font-semibold uppercase tracking-wide text-medical-primary">Következő alkalom</p>}
          <button type="button" className="min-h-11 w-full break-words text-left font-semibold hover:underline" onClick={()=>onEdit(visit.id)}>
            {visitDisplayLabel(visit, activePhases, getStepLabel)}
          </button>
          {(activePhases.length>2||visit.label&&activePhases.some(p=>getStepLabel(p)!==visit.label))&&<p className="text-sm">{activePhases.map(getStepLabel).join(', ')}</p>}
          {selected&&<p className="text-sm font-semibold text-teal-800 dark:text-teal-200">{group === target ? 'Újrafoglalás erre az alkalomra' : 'Kiválasztott időpont'}</p>}
          {visit.appointmentStatus&&['cancelled','cancelled_by_doctor','cancelled_by_patient','no_show','unsuccessful'].includes(visit.appointmentStatus)&&
            <p className="text-sm text-amber-800 dark:text-amber-200">{visit.appointmentStatus.startsWith('cancelled')?'Lemondva':visit.appointmentStatus==='no_show'?'Nem jelent meg':'Sikertelen'}{visit.appointmentStart&&' · '+formatShortDateTime(visit.appointmentStart)}</p>}
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            {[minutes != null ? `${minutes} perc` : null, ...scopes, status.key === 'teljesult' || status.key === 'kihagyva' ? status.label : null].filter(Boolean).join(' · ')}
          </p>
        </div>
        <div className="min-w-0 grow text-sm md:text-right">
          {!booked&&remaining.includes(group)&&gap&&<p className="font-semibold">{gap} az előző alkalom után</p>}
          {dateText && <p className={booked ? 'font-medium text-blue-800 dark:text-blue-200' : 'text-gray-500 dark:text-gray-400'}>{dateText}</p>}
          {remaining.includes(group) && <p className={`text-sm ${booked ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}`}>{booked ? 'Időpont lefoglalva' : 'Nincs lefoglalt időpont'}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 md:justify-end md:min-w-[100px]">
          {(!visit.appointmentStatus || group === target) && renderBooking(group)}
          {booked && onManageAppointments && <button type="button" onClick={() => onManageAppointments(visit.appointmentId ?? undefined)} className="text-sm font-medium text-medical-primary hover:underline">Státusz</button>}
          {!visit.appointmentStatus&&phases.length === 0 && <button type="button" onClick={()=>onEdit(visit.id)} className="text-sm font-medium text-medical-primary hover:underline">Kezelések megadása</button>}
        </div>
        {warning&&<p role="alert" className="w-full rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{warning}</p>}
      </li>
    );
  };

  return (
    <div data-testid="plan-visit-overview" className="[&_button]:min-h-11 [&_summary]:min-h-11">
      {rebookVisitId !== undefined && !target &&
        <p role="status" ref={warningRef} className="m-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          A munkafázis nem azonosítható egyértelműen vagy már nem vár foglalásra. Új időpont előtt ellenőrizd a kezelési alkalmakat.
        </p>}
      {remaining.length > 0 ? (
        <>
          <ol className="divide-y divide-gray-100 dark:divide-gray-800">{remaining.slice(0, 4).map((g, i) => renderRow(g, i === 0))}</ol>
          {remaining.length > 4 && <details open={remaining.slice(4).some(g=>g===target || (!!appointmentId && g.visit.appointmentId===appointmentId))} className="border-t border-gray-100 dark:border-gray-800">
            <summary className="cursor-pointer px-4 py-3 text-sm text-medical-primary">További tervezett alkalmak ({remaining.length - 4})</summary>
            <ol className="divide-y divide-gray-100 dark:divide-gray-800">{remaining.slice(4).map((g) => renderRow(g))}</ol>
          </details>}
        </>
      ) : (
        <div className="px-4 py-7 text-center">
          <CalendarDays className="mx-auto mb-2 h-6 w-6 text-gray-400" />
          <p className="text-sm text-gray-600 dark:text-gray-400">{groups.length ? 'Nincs hátralévő tervezett alkalom.' : 'Még nincsenek összeállítva az elkészítési munkafázisok.'}</p>
          <button type="button" onClick={()=>onEdit()} className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-medical-primary hover:underline"><Pencil className="h-3.5 w-3.5" />{groups.length ? 'Munkafázisok kiegészítése' : 'Munkafázisok összeállítása'}</button>
        </div>
      )}
      {(unassignedCount > 0 || unattachedCount > 0) && <div className="mx-4 my-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
        {unassignedCount > 0 && <p>{unassignedCount} kezelés még nincs alkalomhoz rendelve.</p>}
        {unattachedCount > 0 && <p>{unattachedCount} időpont még nincs a tervhez rendelve.</p>}
        <button type="button" onClick={()=>onEdit()} className="mt-1 font-medium underline">Hozzárendelés a tervben</button>
      </div>}
      {finished.length > 0 && <details open={!!appointmentId&&finished.some(g=>g.visit.appointmentId===appointmentId)} className="group border-t border-gray-100 dark:border-gray-800">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm text-gray-500 dark:text-gray-400 [&::-webkit-details-marker]:hidden"><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />Lezárt alkalmak ({finished.length})</summary>
        <ol className="divide-y divide-gray-100 dark:divide-gray-800">{finished.map((g) => renderRow(g))}</ol>
      </details>}
    </div>
  );
}
