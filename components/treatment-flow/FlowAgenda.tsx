import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import { appointmentChartHref, calendarVisitHref, visitLabel, visitTime } from '@/lib/appointment-navigation';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import type { TodaysAppointmentRow } from '@/lib/queries/todays-appointments';
import { treatmentPlannerHref, treatmentWorkspaceHref } from '@/lib/treatment-workspace';
import { FlowBrand } from './FlowNav';
import './agenda.css';

function plannerLink(row: TodaysAppointmentRow) {
  const path = treatmentPlannerHref(row.patientId, row.episodeId, row.workPhaseId);
  if (row.workPhaseId || !row.stepCode) return path;
  const query = new URLSearchParams({ stepCode: row.stepCode });
  if (row.pool) query.set('pool', row.pool);
  return path + (path.includes('?') ? '&' : '?') + query;
}

export function FlowAgenda({ appointments, clinical, now }: { appointments: TodaysAppointmentRow[]; clinical: boolean; now: number }) {
  return <div className="tf-agenda">
    <div className="tf-agenda-head"><FlowBrand /><span>Napi lista · csak olvasás</span></div>
    {!appointments.length && <p className="p-5" role="status">Nincsenek mai időpontok.</p>}
    <ol>
      {appointments.map(row => {
        const status = getAppointmentStatusDisplay(row.appointmentStatus, row.isLate);
        const exact = row.timePrecision !== 'day';
        const pendingPast = status.key === 'pending' && exact && Date.parse(row.startTime) < now;
        const { from, until } = visitTime(row);
        const location = [row.cim, row.teremszam && row.teremszam + '. terem'].filter(Boolean).join(' · ');
        const workspace = treatmentWorkspaceHref(row.patientId, row.episodeId);
        const details = workspace + (row.episodeId ? '&' : '?') + 'statusAppointmentId=' + encodeURIComponent(row.id) + '#gyors-foglalas';
        return <li key={row.id}>
          <div className="tf-agenda-time">{exact ? <Link prefetch={false} href={calendarVisitHref(row)}>
            <PreviousAppointmentTime previousStartTime={row.previousStartTime} startTime={row.startTime} compact />
            <time dateTime={row.startTime}>{from}</time>{until && ' – ' + until}
          </Link> : 'Pontos idő nélkül'}</div>
          <div className="tf-agenda-visit">
            <Link prefetch={false} href={appointmentChartHref(row)}>
              {row.patientName || 'Névtelen beteg'}
            </Link>
            <p>{[visitLabel(row), row.attemptNumber && row.attemptNumber > 1 && row.attemptNumber + '. próba']
              .filter(Boolean).join(' · ')}</p>
            {row.currentStageLabel && <p>{row.currentStageLabel}</p>}
          </div>
          <div className="tf-agenda-place">
            <strong>{row.dentistName || row.dentistEmail}</strong>
            {location && <p>{location}</p>}
          </div>
          <div className="tf-agenda-status">
            <Badge tone={pendingPast ? 'warning' : status.tone}>{pendingPast ? 'Eredmény nélkül' : status.label}</Badge>
            {clinical && <div>
              <Link prefetch={false} href={details}>Időpont részletei</Link>
              {row.canRebook && row.rebookNeeded && <Link prefetch={false} href={plannerLink(row)}>Újratervezés</Link>}
            </div>}
          </div>
          {row.completionNotes && <p className="tf-agenda-notes">{row.completionNotes}</p>}
        </li>;
      })}
    </ol>
  </div>;
}
