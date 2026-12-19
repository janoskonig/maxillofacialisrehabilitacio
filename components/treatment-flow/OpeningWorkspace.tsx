'use client';

import { useState } from 'react';
import Link from 'next/link';
import { addDays, format, isValid, parseISO } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarPlus, Pencil, Plus, Trash2, CalendarDays, ChevronLeft, ChevronRight, Clock, ListTree, MapPin, RefreshCw, RotateCcw, Stethoscope } from 'lucide-react';
import { useRemoteData } from '@/hooks/useRemoteData';
import { isAppointmentActive } from '@/lib/active-appointment';
import { clinicToday, type CalendarAppointment, type CalendarSlot } from '@/lib/calendar-view';
import { clinicTime, clinicDateKey } from '@/lib/datetime';
import type { VirtualAppointment } from '@/lib/virtual-appointments-types';
import type { AuthUser } from '@/lib/auth';
import { NotificationNotice, type NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { CalendarBooking } from './CalendarBooking';
import { OpeningEditor, purposes, type OpeningAction } from './OpeningEditor';
import './clinic.css';

type Snapshot = {
  appointments: (CalendarAppointment & { providerId: string; endTime: string })[];
  slotsByDate: Record<string, CalendarSlot[]>;
  virtualAppointmentsByDate?: Record<string, VirtualAppointment[]>;
};

const dayKey = (date: Date) => format(date, 'yyyy-MM-dd');
const dayLabel = (day: string) => format(parseISO(day), 'MMM d. · EEEE', { locale: hu });

function initialDay(day?: string) {
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) && isValid(parseISO(day)) ? parseISO(day) : clinicToday();
}

function OpeningDetails({ slot, day, preview, book, manage }: {
  slot: CalendarSlot; day: string; preview?: Snapshot; book?: () => void; manage?: (action: OpeningAction) => void;
}) {
  const duration = slot.durationMinutes || 30;
  const [minutes, setMinutes] = useState(duration);
  const [pool, setPool] = useState(slot.slotPurpose || 'flexible');
  const draft = minutes !== duration || pool !== (slot.slotPurpose || 'flexible');
  const start = Date.parse(slot.startTime);
  const end = start + minutes * 60_000;
  const choices = Array.from(new Set([15, 30, 45, 60, 75, 90, 120, duration])).sort((a, b) => a - b);

  return <section className="cf-module cf-candidates">
    <div className="cf-head">
      <span className="cf-symbol"><Clock /></span>
      <div className="flex-1"><h3>{dayLabel(day)}</h3>
        <p>{clinicTime(slot.startTime)}{slot.durationMinutes || preview
          ? <> – {clinicTime(new Date(end))} · {minutes} perc{!slot.durationMinutes && !draft && ' (alapértelmezett)'}</>
          : ' · Nincs megadott időtartam'}</p>
      </div>
      {draft && <button type="button" className="cf-control" onClick={() => {
        setPool(slot.slotPurpose || 'flexible'); setMinutes(duration);
      }}><RotateCcw />Visszaállítás</button>}
    </div>
    <div className="cf-details">
      <p><Stethoscope />{slot.dentistName || slot.dentistEmail}</p>
      {(slot.cim || slot.teremszam) && <p><MapPin />
        {[slot.cim, slot.teremszam && slot.teremszam + '. terem'].filter(Boolean).join(' · ')}</p>}
      {!preview ? <p><ListTree />{purposes[slot.slotPurpose || 'flexible']}</p> : <>
        <p>Szűrés a vizitekhez · az időablak adatai mentésig változatlanok.</p>
        <div className="cf-group">
          <label>Időtartam
            <select className="cf-control" value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
              {choices.map(length => <option key={length} value={length}>{length} perc</option>)}
            </select>
          </label>
          <label>Cél
            <select className="cf-control" value={pool} onChange={event => setPool(event.target.value)}>
              {Object.entries(purposes).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select>
          </label>
        </div>
        {draft && <span className="cf-draft">Rögzített adatok · {slot.durationMinutes ? slot.durationMinutes + ' perc' : 'nincs időtartam'}, {purposes[slot.slotPurpose || 'flexible']}</span>}
      </>}
      {manage && slot.hasHistory && <p>Az időablak újra foglalható. A korábbi időpont adatait megőrizzük.</p>}
      <div className="cf-group">
        {book && <button type="button" className="cf-control cf-primary" onClick={book} disabled={draft}>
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
      </div>
      {draft && <p>Foglalás előtt állítsd vissza a szűrőt{manage && !slot.hasHistory ? ', vagy mentsd az időablak módosítását' : ''}.</p>}
    </div>
    {preview && <CandidateList slot={slot} day={day} snapshot={preview} minutes={minutes} pool={pool} />}
  </section>;
}

function CandidateList({ slot, day, snapshot, minutes, pool }: {
  slot: CalendarSlot; day: string; snapshot: Snapshot; minutes: number; pool: string;
}) {
  const start = Date.parse(slot.startTime);
  const end = start + minutes * 60_000;
  const overlaps = snapshot.appointments.filter(visit =>
    visit.approvalStatus !== 'rejected' && isAppointmentActive(visit.appointmentStatus) &&
    Date.parse(visit.startTime) < end && Date.parse(visit.endTime) > start
  );
  const busy = overlaps.some(visit => visit.providerId === slot.providerId);
  const matches = (snapshot.virtualAppointmentsByDate?.[day] ?? []).filter(visit =>
    visit.virtualStatus === 'READY' &&
    (pool === 'flexible' || pool === visit.pool) && (!visit.assignedProviderId || visit.assignedProviderId === slot.providerId) &&
    !overlaps.some(booked => booked.patientId === visit.patientId)
  ).sort((a, b) => a.windowEndDate.localeCompare(b.windowEndDate));
  return <>
    <div className="cf-head">
      <span className="cf-symbol"><ListTree /></span>
      <div><h3>Lehetséges vizitek</h3><p>Az időablak vége szerint, a legkorábbival kezdve</p></div>
    </div>
    {busy ? <p role="alert" className="cf-empty">Az orvosnak erre az időre már van foglalása.</p> :
      matches.length === 0 ? <p className="cf-empty">Ezekkel a feltételekkel nincs megfelelő, foglalásra váró vizit.</p> :
      <ol className="cf-list">{matches.map(visit => <li key={visit.virtualKey}>
        <Link className="cf-row" href={visit.worklistUrl + (visit.worklistUrl.includes('?') ? '&' : '?') + new URLSearchParams({ slotId: slot.id })} prefetch={false}>
          <div className="flex-1 min-w-0">
            <strong>{visit.patientName}</strong>
            <p>{visit.stepLabel} · {visit.durationMinutes} perc</p>
            <p>{visit.windowStartDate} – {visit.windowEndDate}</p>
            {visit.durationMinutes > minutes && <span className="cf-draft mt-1">
              A tervezett vizit {visit.durationMinutes - minutes} perccel hosszabb az időablaknál.
            </span>}
          </div>
          <span className="cf-badge">Tervező <ChevronRight size={14} /></span>
        </Link>
      </li>)}</ol>}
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
  const [showCandidates, setPreview] = useState(false);
  const preview = canPlan && !user?.restrictedView && showCandidates;
  // Read a buffer on each side so visits crossing midnight also block the clinician.
  const params = new URLSearchParams({
    startDate: dayKey(addDays(from, -1)), endDate: dayKey(addDays(from, 8)),
    includeAvailableSlots: 'true',
  });
  if (preview) params.set('includeVirtual', 'true');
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
        {canPlan && !user?.restrictedView && <label className="cf-check">
          <input type="checkbox" checked={preview} onChange={event => {
            if (active) setSelected(active.slot.id);
            setPreview(event.target.checked);
          }} />
          Lehetséges vizitek
        </label>}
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
      : !data?.slotsByDate || (preview && !data.virtualAppointmentsByDate) || !Array.isArray(data.appointments) ?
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
        {active ? <OpeningDetails key={active.slot.id} slot={active.slot} day={active.day} preview={preview ? data : undefined}
          book={manage ? () => setBooking(active.slot) : undefined}
          manage={manage && (user.role === 'admin' || user.id === active.slot.providerId || user.email === active.slot.dentistEmail) ? setAction : undefined} />
          : <p className="cf-module cf-empty">{selected ? 'A kiválasztott időablak már nem elérhető.' : 'Válassz másik hetet vagy módosítsd a szűrőket.'}</p>}
      </div>}
  </section>;
}
