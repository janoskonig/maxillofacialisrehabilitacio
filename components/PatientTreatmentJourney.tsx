'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, Clock, GanttChart } from 'lucide-react';
import type { AftercareWorkspace } from '@/lib/aftercare/model';
import { withAftercareTimeline } from '@/lib/treatment-workspace';
import { initialStep, stepDate, TimelineCalendar, TimelineTrack, useTimelineViewport } from './TreatmentPlanGantt/ClinicTimeline';
import { STATUS_CONFIG } from './TreatmentPlanGantt/constants';
import { minTrackWidthPx } from './TreatmentPlanGantt/timeline-math';
import { useTimelineRange } from './TreatmentPlanGantt/useTimelineRange';
import type { TimelineEpisode, TimelineStep } from './TreatmentPlanGantt/types';
import './TreatmentPlanGantt/gantt.css';

const pools: Record<string, string> = { consult: 'Konzultáció', work: 'Kezelés', control: 'Kontroll' };

function stepKey(step: TimelineStep) {
  if (step.workPhaseId) return 'phase:' + step.workPhaseId;
  if (step.appointmentId) return 'appointment:' + step.appointmentId;
  return step.stepSeq + ':' + step.stepCode;
}

export function PatientTreatmentJourney({ episode, care, serverNow, onOpenStep }: {
  episode: TimelineEpisode;
  care: AftercareWorkspace | null;
  serverNow?: string | null;
  onOpenStep: (step: TimelineStep) => void;
}) {
  const journey = useMemo(() => withAftercareTimeline(episode, care), [episode, care]);
  const episodes = useMemo(() => [journey], [journey]);
  const axis = useTimelineRange('auto', episodes, serverNow ?? null);
  const width = minTrackWidthPx('auto', axis);
  const [picked, setPicked] = useState<string>();
  const selected = journey.steps.find(step => stepKey(step) === picked) ?? initialStep(journey, axis.nowMs);
  const { scroll, center } = useTimelineViewport(axis, width, selected);

  return <section className="tg" aria-label="A kezelés idővonala">
    <div className="tg-board tg-compact tg-mode-merged">
      <header className="tg-head">
        <h2><GanttChart size={18} aria-hidden />Betegút</h2>
        <Link className="tg-name" href={`/treatment-plans?tplan_patient=${encodeURIComponent(episode.patientId)}&tplan_status=all&tplan_view=merged`}>
          Teljes GANTT nézet <ArrowUpRight size={15} aria-hidden />
        </Link>
        <button type="button" className="tg-now" onClick={() => center(axis.todayPercent)}>
          <CalendarDays size={15} aria-hidden />Ma
        </button>
      </header>
      <div ref={scroll} className="tg-scroll" role="region" tabIndex={0} aria-label="Naptári sávok">
        <TimelineCalendar axis={axis} width={width}>
          <div className="tg-row">
            <TimelineTrack episode={journey} mode="merged" axis={axis} width={width} current={selected}
              onPick={step => setPicked(stepKey(step))} />
          </div>
        </TimelineCalendar>
      </div>
      {selected && <div className="tg-visit">
        <select aria-label="Kezelési lépés" value={stepKey(selected)} onChange={event => setPicked(event.target.value)}>
          {journey.steps.map((step, index) => <option key={stepKey(step)} value={stepKey(step)}>
            {index + 1}. {step.label}
          </option>)}
        </select>
        <div className="tg-info" aria-live="polite">
          <p><i className={'tg-dot tg-' + selected.status} /> {STATUS_CONFIG[selected.status].label}
            {' · ' + (pools[selected.pool] || selected.pool)}
            {selected.durationMinutes > 0 && ' · ' + selected.durationMinutes + ' perc'}</p>
          <p><Clock size={13} aria-hidden /> {stepDate(selected)}</p>
          {selected.appointmentConflict && <p className="tg-block" role="alert">
            Az alkalom foglalása másik vizit munkafázisához kapcsolódik. Ellenőrizd az időpontok előzményeit.
          </p>}
        </div>
        <button type="button" className="tg-primary" onClick={() => onOpenStep(selected)}>
          Alkalom megnyitása <ArrowUpRight size={15} aria-hidden />
        </button>
      </div>}
    </div>
  </section>;
}
