import Link from 'next/link';
import { ArrowUpRight, Check } from 'lucide-react';
import { appointmentManagementHref, nextVisit, visitTime } from '@/lib/appointment-navigation';
import { patientPanelHref } from '@/lib/patient-navigation';
import type { ChartEpisode, PatientChart } from '@/lib/patient-chart/model';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import type { WorklistItemBackend as Phase } from '@/lib/worklist-types';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { phaseLabel, type Visit } from '../CareSchedule';

const short = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', month: 'short', day: '2-digit' });
const shortDay = (date?: string | null) => date && Number.isFinite(Date.parse(date)) ? short.format(new Date(date)) : '';

function when(item: Phase, visits: Visit[]) {
  if (item.stepStatus === 'skipped') return 'Kihagyva';
  if (item.stepStatus === 'completed') {
    const row = visits.find(v => v.episodeId === item.episodeId && v.appointmentStatus === 'completed' &&
      (v.id === item.currentAppointmentId || v.id === item.bookedAppointmentId));
    return shortDay(row?.startTime) || 'Kész';
  }
  if (item.bookedAppointmentId) {
    const visit = visits.find(v => v.episodeId === item.episodeId && v.id === item.bookedAppointmentId);
    if (visit?.approvalStatus === 'rejected') return 'Elutasítva';
    return shortDay(visit?.startTime || item.bookedAppointmentStartTime) || 'Foglalt';
  }
  if (item.overdueByDays > 0) return item.overdueByDays + ' napja lejárt';
  const date = shortDay(item.windowStart);
  const end = shortDay(item.windowEnd);
  if (!date) return 'Időpont nélkül';
  if (!end) return 'Kezdés · ' + date;
  return end === date ? 'Terv · ' + date : <span className="mr-window">Terv · {date} – {end}</span>;
}

interface Props {
  chart: PatientChart;
  episode?: ChartEpisode | null;
  items: Phase[];
  visits: Visit[] | null | undefined;
  deceased: boolean;
  status: 'loading' | 'error' | 'success';
  retry: () => void;
}

export function TreatmentCard({ chart, episode, visits, items, deceased, status, retry }: Props) {
  const { patientId } = chart;
  const open = chart.episodes.filter(e => e.status === 'open');
  const closed = deceased || (!!episode && episode.status !== 'open');
  const planner = treatmentPlannerHref(patientId, episode?.id);
  const target = closed ? patientPanelHref(patientId, 'episodes', { episodeId: episode?.id }) : planner;
  const phases = items.filter(p => p.episodeId === episode?.id && (p.workPhaseId || p.status !== 'blocked'))
    .sort((a, b) => (a.stepSeq ?? 0) - (b.stepSeq ?? 0));
  const suggested = phases.length === 1 && phases[0].stepCode === 'consult_1' &&
    !phases[0].workPhaseId && !phases[0].bookedAppointmentId && !phases[0].stepStatus;
  const kept = phases.filter(p => p.stepStatus !== 'skipped');
  const done = kept.filter(p => p.stepStatus === 'completed').length;
  const current = kept.find(p => p.stepStatus !== 'completed');
  const obstacle = episode && items.find(p => p.episodeId === episode.id && p.status === 'blocked');
  const now = Date.now();
  const next = !closed && nextVisit((visits || []).filter(v =>
    v.approvalStatus !== 'rejected' && (!episode || v.episodeId === episode.id)), now);
  const title = episode?.title || (open.length > 1 ? 'Aktív kezelések' : 'Kezelési terv');
  return <section className="mr-card mr-treatment" aria-label="Kezelési terv és következő vizit">
    <div className="mr-card-head">
      <h2>{title}</h2>
      {!suggested && kept.length > 0 && <span className="mr-count">{done} / {kept.length} kész</span>}
      <Link prefetch={false} href={target} className="mr-arrow" aria-label={closed ? 'Kezelés részletei' : 'Kezeléstervező'}>
        <ArrowUpRight size={20} />
      </Link>
    </div>
    <div className="mr-progress">
      {closed ? <p>{deceased ? 'Az ellátás lezárult.' : episode?.status === 'closed' ? 'A kiválasztott kezelés lezárult.' : 'A kiválasztott kezelés szünetel.'}</p> :
        !episode ? open.length ? open.map(e => <Link key={e.id} className="mr-action" prefetch={false}
          href={'/patients/' + patientId + '/view?episodeId=' + encodeURIComponent(e.id)}>
          {e.title} <ArrowUpRight size={16} />
        </Link>) : <>
          <p>Nincs nyitott epizód.</p>
          <Link className="mr-action" prefetch={false} href={patientPanelHref(patientId, 'episodes', {new: '1'})}>Új kezelés indítása <ArrowUpRight size={16} /></Link>
        </> : <RemoteDataState label="A kezelési terv" status={status} onRetry={retry}>
          {obstacle && <p className="mr-blocked">{obstacle.blockedReason || 'Az ütemezés akadályozott.'}</p>}
          {suggested || !phases.length ? <>
            <p>{suggested ? 'Javasolt első alkalom · ' + phaseLabel(phases[0]) : 'Nincs rögzített munkafázis.'}</p>
            <Link className="mr-action" prefetch={false} href={planner}>Kezelési terv megnyitása <ArrowUpRight size={16} /></Link>
          </> : <ol>
            {phases.map((p, index) => {
              const complete = p.stepStatus === 'completed';
              const active = current === p;
              return <li key={p.workPhaseId || index} className={complete ? 'mr-done' : active ? 'mr-current' : ''}>
                <Link prefetch={false} aria-current={active ? 'step' : undefined} href={treatmentPlannerHref(patientId, episode.id, p.workPhaseId)}>
                  <span className="mr-step" aria-hidden>{complete && <Check size={13} strokeWidth={4} />}</span>
                  <span>{complete && <span className="sr-only">Kész · </span>}{phaseLabel(p)}</span>
                  <small>{when(p, visits || [])}</small>
                </Link>
              </li>;
            })}
          </ol>}
        </RemoteDataState>}
    </div>
    {!closed && (next ? <Link href={appointmentManagementHref(next)} className="mr-next" prefetch={false}>
      <span><b>{visitTime(next).start < now ? 'Aktuális vizit' : 'Következő vizit'}</b>
        <span>{next.approvalStatus === 'approved' ? 'Visszaigazolva' : next.approvalStatus === 'pending' ? 'Válaszra vár' : 'Foglalt'}</span>
      </span>
      <strong><span>{shortDay(next.startTime)} · {visitTime(next).from}</span>{!!next.durationMinutes && <small>{next.durationMinutes} perc</small>}</strong>
    </Link> : <div className="mr-next">
      <span><b>Következő vizit</b>{episode && <Link prefetch={false} href={planner}>Időpontfoglalás ↗</Link>}</span>
      <p>{visits === null ? 'Az időpontok nem érhetők el.' : !visits ? 'Betöltés…' : episode ? 'Nincs foglalás ehhez az epizódhoz.' : 'Nincs közelgő időpont.'}</p>
    </div>)}
  </section>;
}
