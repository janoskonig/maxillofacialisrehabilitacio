'use client';

import { ArrowUpRight } from 'lucide-react';
import Link from 'next/link';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { useRemoteData } from '@/hooks/useRemoteData';
import { patientPanelHref } from '@/lib/patient-navigation';
import type { ChartEpisode, PatientChart } from '@/lib/patient-chart/model';
import { OHIP14_TIMEPOINTS, type OHIP14Timepoint } from '@/lib/types/ohip14';
import './outcomes.css';

type Device = {
  id: string;
  patient_id: string;
  label: string;
  delivery_date: string | null;
  mapping_review_required: boolean;
};
type DeviceEvent = {
  patient_id: string;
  prosthesis_id: string | null;
  kind: string;
  active: boolean;
  occurred_on: string;
};
type Devices = { prostheses: Device[]; events: DeviceEvent[] };
type Measurement = { totalScore: number | null; completedAt?: string };
type Summary = { episodeId: string | null } & Record<OHIP14Timepoint, Measurement | null>;

const month = new Intl.DateTimeFormat('hu-HU', { year: 'numeric', month: 'long', timeZone: 'Europe/Budapest' });
const shortDate = new Intl.DateTimeFormat('hu-HU', { year: '2-digit', month: '2-digit', day: '2-digit', timeZone: 'Europe/Budapest' });

function formatDate(value: string | null | undefined, format: Intl.DateTimeFormat) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'Nincs dátum';
  return format.format(new Date(value));
}

// Only recorded, non-superseded milestones determine the device's status.
// In particular, delivery alone does not establish that the patient wears it.
function deviceState(device: Device, events: DeviceEvent[]) {
  const dates = new Map(events.filter(e => e.active && e.patient_id === device.patient_id && e.prosthesis_id === device.id)
    .map(e => [e.kind, e.occurred_on]));
  if (device.mapping_review_required) return { text: 'Egyeztetendő', tone: 'review', day: device.delivery_date ?? dates.get('registered') };
  if (dates.has('retired')) return { text: 'Kivonva', tone: 'past', day: dates.get('retired') };
  if (dates.has('in_use')) return { text: 'Viseli', tone: 'wear', day: dates.get('in_use') };
  if (dates.has('delivered') || device.delivery_date) return { text: 'Átadva', tone: 'wear', day: dates.get('delivered') ?? device.delivery_date };
  if (dates.has('accepted')) return { text: 'Elfogadva', tone: 'current', day: dates.get('accepted') };
  if (dates.has('lab_completed')) return { text: 'Labor kész', tone: 'current', day: dates.get('lab_completed') };
  if (dates.has('goal_set')) return { text: 'Tervezve', tone: 'current', day: dates.get('goal_set') };
  return { text: 'Rögzítve', tone: 'past', day: dates.get('registered') };
}

function Prostheses({ patientId }: { patientId: string }) {
  const { data, status, retry } = useRemoteData<Devices>(`/api/patients/${patientId}/prosthesis-lifecycle`);
  const valid = Array.isArray(data?.prostheses) && Array.isArray(data?.events);
  const devices = valid ? data.prostheses.filter(p => p.patient_id === patientId) : [];
  const events = valid ? data.events : [];
  return (
    <RemoteDataState label="A fogpótlások" status={status === 'success' && !valid ? 'error' : status} onRetry={retry}>
      {devices.length ? (
        <ul className="mro-devices">
          {devices.map(p => {
            const state = deviceState(p, events);
            return (
              <li key={p.id}>
                <div>
                  <strong>{p.label}</strong>
                  <span>{formatDate(state.day, month)}</span>
                </div>
                <span className={`mro-pill mro-${state.tone}`}>{state.text}</span>
              </li>
            );
          })}
        </ul>
      ) : <p className="mro-empty">Nincs rögzített fogpótlás.</p>}
    </RemoteDataState>
  );
}

function series(summary: Summary) {
  return OHIP14_TIMEPOINTS.flatMap((timepoint, index) => {
    const value = summary[timepoint];
    if (!value || value.totalScore == null) return [];
    return [{ timepoint, index, score: value.totalScore, date: value.completedAt }];
  });
}

function OhipGraph({ points, label }: { points: ReturnType<typeof series>; label: string }) {
  const x = (index: number) => `${100 * (index + 0.5) / points.length}%`;
  const y = (score: number) => 92 - 72 * score / 56;
  return (
    <div className="mro-plot">
      <svg width="100%" height="100" role="img"
        aria-label={`${label}, OHIP-14. ${points.map(p => `${p.timepoint}, ${formatDate(p.date, shortDate)}, ${p.score} pont`).join('. ')}`}>
        {[56, 40, 20, 0].map(tick => (
          <g key={tick}>
            <line x1="0" x2="100%" y1={y(tick)} y2={y(tick)} stroke="#e0e9e9" />
            <text className="mro-tick" x="-6" y={y(tick) + 4} textAnchor="end">{tick}</text>
          </g>
        ))}
        {points.map(({ score, timepoint, index }, i) => {
          const previous = points[i - 1];
          return (
            <g key={timepoint} fill="currentColor">
              {points.length === 1 && <line x1="50%" x2="50%" y1={y(score)} y2={y(0)} stroke="currentColor" strokeWidth="24" opacity=".12" />}
              {previous && previous.index + 1 === index && (
                <line x1={x(i - 1)} x2={x(i)} y1={y(previous.score)} y2={y(score)} stroke="currentColor" strokeWidth="2.5" />
              )}
              <circle cx={x(i)} cy={y(score)} r="5" />
              <text className="mro-score" x={x(i)} y={y(score) - 10} textAnchor="middle">{score}</text>
            </g>
          );
        })}
      </svg>
      <div className="mro-points">
        {points.map(p => (
          <div key={p.timepoint}>
            <strong>{p.timepoint}</strong>
            <span>{formatDate(p.date, shortDate).replace(/ /g, '')}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function EpisodeScores({ patientId, episode, number, current }: {
  patientId: string;
  episode: ChartEpisode | null;
  number: number;
  current: boolean;
}) {
  const id = episode?.id ?? null;
  const query = id ? `?episodeId=${encodeURIComponent(id)}` : '';
  const { data, status, retry } = useRemoteData<{ summary: Summary }>(`/api/patients/${patientId}/ohip14/summary${query}`);
  const summary = data?.summary?.episodeId === id ? data.summary : null;
  const points = summary ? series(summary) : [];
  const label = episode ? `${String(number).padStart(2, '0')} ${episode.title}` : 'Epizód nélkül';
  if (summary && !points.length) return null;
  return (
    <div className={`mro-group${current ? ' mro-active' : ''}`} style={{ flexGrow: points.length || 1, flexBasis: 25 + points.length * 52 }}>
      <Link prefetch={false} href={patientPanelHref(patientId, 'exam', { episodeId: id }, 'section-ohip14')}>{label}</Link>
      <RemoteDataState label="Az OHIP-14 eredmények" status={status === 'success' && !summary ? 'error' : status} onRetry={retry}>
        <OhipGraph label={label} points={points} />
      </RemoteDataState>
    </div>
  );
}

export function Outcomes({ chart, episodeId }: { chart: PatientChart; episodeId?: string | null }) {
  const { patientId, episodes } = chart;
  const selected = episodes.find(e => e.id === episodeId)?.id;

  const chronological = episodes.length ? [...episodes].sort((a, b) => a.openedOn.localeCompare(b.openedOn)) : [null];
  return (
    <>
      <section className="mr-card">
        <div className="mr-card-head">
          <h2>Fogpótlások</h2>
          <Link className="mr-arrow" prefetch={false} href={patientPanelHref(patientId,'care',{episodeId:selected,view:'prostheses'},'fogpotlasok')} aria-label="Fogpótlások megnyitása"><ArrowUpRight size={20} /></Link>
        </div>
        <Prostheses patientId={patientId} />
      </section>
      <section className="mr-card">
        <div className="mr-card-head">
          <h2>OHIP-14 · Életminőség</h2>
          <Link className="mr-arrow" prefetch={false} href={patientPanelHref(patientId, 'exam', { episodeId: selected }, 'section-ohip14')} aria-label="OHIP-14 megnyitása"><ArrowUpRight size={20} /></Link>
        </div>
        <div className="mro-groups">
          {chronological.map((episode, i) => (
            <EpisodeScores key={episode?.id ?? 'legacy'} patientId={patientId} episode={episode} number={i + 1}
              current={selected ? selected === episode?.id : episode?.status === 'open'} />
          ))}
          <p className="mro-empty">Nincs rögzített OHIP-14 pontszám.</p>
        </div>
      </section>
    </>
  );
}
