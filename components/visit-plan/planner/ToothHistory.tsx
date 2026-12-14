import { useState } from 'react';
import { ArrowRight, History } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import type { ToothEvent } from '@/lib/tooth-history/model';
import { time } from './model';

const labels = { status: 'Státusz', visit: 'Időpont', treatment: 'Kezelés', plan: 'Terv', device: 'Fogpótlás' };
const date = new Intl.DateTimeFormat('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: 'short', day: 'numeric' });
type HistoryResponse = { patientId: string; events: ToothEvent[]; missing?: string[] };

export function useToothHistory(patientId?: string, sample?: ToothEvent[]) {
  const request = useRemoteData<HistoryResponse>(patientId ? '/api/patients/' + encodeURIComponent(patientId) + '/tooth-history' : null);
  const data = patientId && request.data?.patientId === patientId && Array.isArray(request.data.events) ? request.data : null;
  const loading = !!patientId && request.status === 'loading';
  const missing = data?.missing ?? [];
  return {
    events: patientId ? data?.events ?? [] : sample ?? [], loading,
    error: !loading && patientId && !data ? 'Az előzmények nem tölthetők be.' :
      missing.length ? 'Hiányzó adatok · ' + missing.join(', ') : undefined,
    retry: request.retry,
  };
}

export function ToothHistory({ fdi, events, loading, error, retry }: ReturnType<typeof useToothHistory> & { fdi: number }) {
  const [filter, setFilter] = useState('');
  const items = events.filter(e => e.teeth.includes(fdi));
  const visible = filter && items.some(e => e.kind === filter) ? items.filter(e => e.kind === filter) : items;
  const kinds = new Set(items.map(e => e.kind));
  return <section className="vp-history" aria-label={fdi + '. fog előzményei'}>
    <div className="vp-history-head">
      <h3><History />Előzmények {items.length > 0 && <span>{items.length}</span>}</h3>
      {kinds.size > 1 && <select aria-label="Események szűrése" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">Összes esemény</option>
        {Array.from(kinds).map(kind => <option key={kind} value={kind}>{labels[kind]}</option>)}
      </select>}
    </div>
    {loading && <p role="status">Előzmények betöltése…</p>}
    {error && <p role="alert">{error} <button type="button" className="vp-gap" onClick={retry}>Újrapróbálás</button></p>}
    {!loading && !error && !items.length && <p>Ehhez a foghoz még nincs dátumozott esemény.</p>}
    {visible.length > 0 && <ol key={filter} tabIndex={0} aria-label="Legfrissebb események elöl">
      {visible.map(e => <li key={e.id} data-kind={e.kind}>
        <time dateTime={e.at || e.day}>{date.format(new Date(e.day))}{e.at && <span> {time(e.at)}</span>}</time>
        <div>
          <strong>{e.title}</strong>
          {e.replaced && <em>Korábbi, javított bejegyzés</em>}
          {e.after && <p className="vp-history-change">{e.before && <>{e.before}<ArrowRight aria-label="utána" /></>}<b>{e.after}</b></p>}
          {e.detail && <p>{e.detail}</p>}
          {e.note && <p>{e.note}</p>}
          {e.source && <small>{e.source}</small>}
        </div>
      </li>)}
    </ol>}
  </section>;
}
