'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { addDays, format, isValid, parseISO } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarPlus, Pencil, Plus, Trash2, CalendarDays, ChevronLeft, ChevronRight, Clock, ListTree, MapPin, RefreshCw, Stethoscope } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { clinicToday, type CalendarSlot } from '@/lib/calendar-view';
import { clinicTime, clinicDateKey } from '@/lib/datetime';
import type { SlotRanking } from '@/lib/treatment-flow/slot-ranking';
import type { AuthUser } from '@/lib/auth';
import { NotificationNotice, type NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { CalendarBooking } from './CalendarBooking';
import { OpeningEditor, purposes, type OpeningAction } from './OpeningEditor';
import './clinic.css';

type Snapshot = {
  slotsByDate: Record<string, CalendarSlot[]>;
};

const dayKey = (date: Date) => format(date, 'yyyy-MM-dd');
const dayLabel = (day: string) => format(parseISO(day), 'MMM d. · EEEE', { locale: hu });

function initialDay(day?: string) {
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && isValid(parseISO(day)) ? parseISO(day) : clinicToday();
}

type RankingState = 'loading' | 'stale' | 'error' | SlotRanking;

function matchesSlot(fresh: SlotRanking['slot'], slot: CalendarSlot) {
  return fresh.id === slot.id && fresh.providerId === slot.providerId &&
    Date.parse(fresh.startTime) === Date.parse(slot.startTime) &&
    fresh.durationMinutes === slot.durationMinutes && fresh.pool === (slot.slotPurpose || 'flexible');
}

// OpeningDetails is keyed by slot ID and remounts on calendar refresh. Never
// reuse another slot's shortlist while a new selection is loading.
function useRanking(slot: CalendarSlot, enabled: boolean) {
  const [ranking, setRanking] = useState<RankingState>('loading');
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const response = await fetch('/api/worklists/wip-next-appointments?' + new URLSearchParams({ slotId: slot.id }), {
          credentials: 'include', cache: 'no-store', signal,
        });
        if (signal.aborted) return;
        if (response.status === 409 || response.status === 404) {
          setRanking('stale');
          return;
        }
        if (!response.ok) throw new Error();
        const data: SlotRanking = await response.json();
        if (!data?.slot || !Array.isArray(data.items)) throw new Error();
        if (!signal.aborted) setRanking(matchesSlot(data.slot, slot) ? data : 'stale');
      } catch {
        if (!signal.aborted) setRanking('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [enabled, slot]);
  return ranking;
}

function OpeningDetails({ slot, day, refresh, book, manage }: {
  slot: CalendarSlot; day: string; refresh: () => void; book?: () => void; manage?: (action: OpeningAction) => void;
}) {
  const start = Date.parse(slot.startTime);
  const minutes = slot.durationMinutes || 30;
  const pool = slot.slotPurpose || 'flexible';
  const future = start > Date.now();
  const ranking = useRanking(slot, !!book && future);
  const stale = ranking === 'stale' || !future;
  return <section className="cf-module cf-candidates">
    <div className="cf-head">
      <span className="cf-symbol"><Clock /></span>
      <div className="flex-1"><h3>{dayLabel(day)}</h3>
        <p>{clinicTime(slot.startTime)}{slot.durationMinutes
          ? <> – {clinicTime(new Date(start + minutes * 60_000))} · {minutes} perc</>
          : ' · Nincs megadott időtartam'}</p>
      </div>
    </div>
    <div className="cf-details">
      <p><Stethoscope />{slot.dentistName || slot.dentistEmail}</p>
      {(slot.cim || slot.teremszam) && <p><MapPin />
        {[slot.cim, slot.teremszam && slot.teremszam + '. terem'].filter(Boolean).join(' · ')}</p>}
      <p><ListTree />{purposes[pool]}</p>
      {!stale && manage && slot.hasHistory && <p>Az időablak újra foglalható. A korábbi időpont adatait megőrizzük.</p>}
      {stale ? <div role="alert" className="cf-group">
        Az időablak megváltozott vagy már nem szabad.
        <button type="button" className="cf-control" onClick={refresh}><RefreshCw />Frissítés</button>
      </div> : <div className="cf-group">
        {book && <button type="button" className="cf-control cf-primary" onClick={book}>
          <CalendarPlus />Időpont foglalása
        </button>}
        {manage && !slot.hasHistory && <>
          <button type="button" className="cf-control" onClick={() => manage({ kind: 'edit', slot, minutes, pool })}>
            <Pencil />Időablak módosítása
          </button>
          <button type="button" className="cf-control" onClick={() => manage({ kind: 'delete', slot })}>
            <Trash2 />Törlés
          </button>
        </>}
      </div>}
    </div>
    {book && !stale && <CandidateList ranking={ranking} minutes={slot.durationMinutes} refresh={refresh} />}
  </section>;
}

const pageSize = 10;

function CandidateList({ ranking, minutes, refresh }: {
  ranking: RankingState; minutes: number | null; refresh: () => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  const items = typeof ranking === 'object' ? ranking.items : undefined;
  return <>
    <div className="cf-head">
      <span className="cf-symbol"><ListTree /></span>
      <div className="flex-1"><h3>Lehetséges vizitek</h3>
        <p>A legkorábbi határidő kerül előre. Azonos határidőnél a hosszabb várakozás dönt.</p>
      </div>
      {items && <span className="cf-badge" role="status">{items.length} találat</span>}
    </div>
    {ranking === 'loading' ? <p className="cf-empty" role="status">Munkafázisok keresése az összes aktív kezelésben…</p>
      : !items ? <div className="cf-empty" role="alert">
        A javaslatokat nem sikerült betölteni. <button type="button" className="underline" onClick={refresh}>Újrapróbálás</button>
      </div>
      : !items.length ? <p className="cf-empty">Ehhez az időablakhoz nincs foglalható munkafázis.</p>
      : <div className="cf-list cf-ranking">
        <ol aria-label="Munkafázisok ajánlott sorrendje">{items.slice(0, limit).map((visit, index) => <li key={visit.workPhaseId}>
          <Link className="cf-row" href={visit.worklistUrl} prefetch={false}>
            <span className="cf-rank">{index + 1}.</span>
            <div className="flex-1 min-w-0">
              <div className="cf-group">
                <strong>{visit.patientName}</strong>
                {!index && <span className="cf-badge">Első javaslat</span>}
              </div>
              <p className="cf-phase">{visit.stepLabel}{!!visit.durationMinutes && <> · {visit.durationMinutes} perc</>}</p>
              <p>Tervezett időszak · {visit.windowStartDate} – {visit.windowEndDate}</p>
              <p>{visit.overdueDays > 0 && <strong className="cf-overdue">Határidőn túl · {visit.overdueDays} nap · </strong>}
                Várakozás az időpontig · {visit.waitingDays} nap</p>
              {minutes !== null && !!visit.durationMinutes && visit.durationMinutes > minutes && <span className="cf-draft mt-1">
                A tervezett vizit {visit.durationMinutes - minutes} perccel hosszabb az időablaknál.
              </span>}
            </div>
            <span className="cf-open-plan"><span className="max-sm:sr-only">Tervező</span><ChevronRight size={16} /></span>
          </Link>
        </li>)}</ol>
        {limit < items.length && <button type="button" className="cf-control" onClick={() => setLimit(limit + pageSize)}>
          További vizitek ({items.length - limit})
        </button>}
      </div>}
  </>;
}

export function OpeningWorkspace({ day, slotId, canPlan = true, user }: {
  day?: string; slotId?: string; canPlan?: boolean; user?: AuthUser;
}) {
  const [action, setAction] = useState<OpeningAction>();
  const [booking, setBooking] = useState<CalendarSlot>();
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  const manage = canPlan && user && !user.restrictedView && (user.role === 'admin' || user.role === 'fogpótlástanász');
  const [from, setFrom] = useState(() => initialDay(day));
  const [selected, setSelected] = useState(slotId);
  const [doctor, setDoctor] = useState('');
  const [purpose, setPurpose] = useState('');
  const [room, setRoom] = useState('');
  const params = new URLSearchParams({
    startDate: dayKey(from), endDate: dayKey(addDays(from, 7)), includeAvailableSlots: 'true',
  });
  const { data, status, retry } = useRemoteData<Snapshot>('/api/appointments/calendar?' + params);
  const days = Array.from({ length: 7 }, (_, index) => dayKey(addDays(from, index)));
  const all = days.flatMap(key => (data?.slotsByDate?.[key] ?? []).map(slot => ({ slot, day: key })));
  const providers = Array.from(new Map(all.map(({ slot }) => [slot.providerId, slot.dentistName || slot.dentistEmail])));
  const rooms = Array.from(new Set(all.map(({ slot }) => slot.teremszam).filter((value): value is string => !!value)));
  const visible = all.filter(({ slot }) => (!doctor || slot.providerId === doctor) && (!room || slot.teremszam === room) &&
    (!purpose || !slot.slotPurpose || slot.slotPurpose === 'flexible' || slot.slotPurpose === purpose));
  const active = selected ? visible.find(({ slot }) => slot.id === selected) : visible[0];

  function navigate(date: Date) {
    setFrom(date);
    setDoctor(''); setPurpose(''); setRoom(''); setSelected(undefined);
  }
  return <section className="cf-workspace" aria-label="Időablakok tervezése">
    {manage && action && <OpeningEditor action={action} user={user} onClose={() => setAction(undefined)}
      onSaved={(result, saved) => {
        setAction(undefined); setMessage(result); setNotice(null);
        if (saved) {
          navigate(initialDay(clinicDateKey(new Date(saved.startTime))));
          setSelected(saved.id);
        } else setSelected(undefined);
        retry();
      }} />}
    {manage && booking && <CalendarBooking slot={booking} onClose={() => setBooking(undefined)} onSaved={result => {
      setBooking(undefined); setSelected(undefined); setNotice(result); setMessage(''); retry();
    }} />}
    <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />
    {message && <p role="status" className="cf-badge mb-3">{message}</p>}
    <div className="cf-module cf-toolbar">
      {manage && <button type="button" className="cf-control cf-primary"
        onClick={() => setAction({ kind: 'create', day: days[0], doctor })}><Plus />Új időablak</button>}
      <div className="cf-group">
        <button type="button" className="cf-control" onClick={() => navigate(clinicToday())}>Ma</button>
        <button type="button" className="cf-control" aria-label="Előző hét" onClick={() => navigate(addDays(from, -7))}><ChevronLeft /></button>
        <input type="date" className="cf-control" aria-label="Kezdőnap" value={dayKey(from)}
          onChange={event => { if (event.target.value) navigate(initialDay(event.target.value)); }} />
        <button type="button" className="cf-control" aria-label="Következő hét" onClick={() => navigate(addDays(from, 7))}><ChevronRight /></button>
      </div>
      <div className="cf-group">
        <select className="cf-control" aria-label="Orvos" value={doctor} onChange={event => {
          setDoctor(event.target.value); setSelected(undefined);
        }}>
          <option value="">Összes orvos</option>
          {providers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select className="cf-control" aria-label="Terem" value={room} onChange={event => {
          setRoom(event.target.value); setSelected(undefined);
        }}>
          <option value="">Összes terem</option>
          {rooms.map(value => <option key={value} value={value}>{value}. terem</option>)}
        </select>
        <select className="cf-control" aria-label="Időablak célja" value={purpose} onChange={event => {
          setPurpose(event.target.value); setSelected(undefined);
        }}>
          <option value="">Összes cél</option>
          {Object.entries(purposes).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
        </select>
        <button type="button" className="cf-control" aria-label="Időablakok frissítése" disabled={status === 'loading'}
          onClick={retry}><RefreshCw /></button>
      </div>
    </div>
    {status === 'loading' ? <div className="cf-module cf-empty" role="status">Időablakok betöltése…</div>
      : !data?.slotsByDate ?
        <div className="cf-module cf-empty" role="alert">Az időablakok nem tölthetők be. <button type="button" className="underline" onClick={retry}>Újrapróbálás</button></div>
      : <div className="cf-openings">
        <div className="cf-module">
          <div className="cf-head">
            <span className="cf-symbol"><CalendarDays /></span>
            <div className="flex-1"><h2>Szabad időablakok</h2><p>{dayLabel(days[0])} – {dayLabel(days[6])}</p></div>
            <span className="cf-badge">{visible.length} idősáv</span>
          </div>
          <div className="cf-list">
            {days.map(key => {
              const rows = visible.filter(value => value.day === key);
              return rows.length > 0 && <section key={key}>
                <h3 className="cf-day">{dayLabel(key)}</h3>
                {rows.map(({ slot }) => <button type="button" key={slot.id} className="cf-row"
                  aria-pressed={active?.slot.id === slot.id} onClick={() => setSelected(slot.id)}>
                  <div><strong>{clinicTime(slot.startTime)}</strong><p>{slot.durationMinutes ? slot.durationMinutes + ' perc' : 'Nincs megadva'}</p></div>
                  <div className="flex-1 min-w-0"><strong>{slot.dentistName || slot.dentistEmail}</strong>
                    <p>{purposes[slot.slotPurpose || 'flexible']}{slot.teremszam && ' · ' + slot.teremszam + '. terem'}</p>
                  </div>
                  <ChevronRight size={16} />
                </button>)}
              </section>;
            })}
            {visible.length === 0 && <div className="cf-empty">Nincs szabad idősáv ezekkel a feltételekkel.</div>}
          </div>
        </div>
        {active ? <OpeningDetails key={active.slot.id} slot={active.slot} day={active.day} refresh={() => { setSelected(active.slot.id); retry(); }}
          book={manage ? () => setBooking(active.slot) : undefined}
          manage={manage && (user.role === 'admin' || user.id === active.slot.providerId || user.email === active.slot.dentistEmail) ? setAction : undefined} />
          : <p className="cf-module cf-empty">{selected ? 'A kiválasztott időablak már nem elérhető.' : 'Válassz másik hetet vagy módosítsd a szűrőket.'}</p>}
      </div>}
  </section>;
}
