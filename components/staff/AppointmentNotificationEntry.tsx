'use client';

import { useId, useRef, useState } from 'react';
import { Bell, BellOff, BellRing, CalendarClock, CalendarPlus, CalendarX, Check, ChevronRight } from 'lucide-react';
import { calendarVisitHref, clinicDay } from '@/lib/appointment-navigation';
import type { AppointmentNotification } from '@/lib/staff-notifications';

type Props = {
  item: AppointmentNotification;
  onOpen: (href: string) => void;
  onChanged: (message: string) => void;
};
type Action = { action: 'seen' | 'clear' } | { action: 'remind'; remindAt: string };

const events = {
  booked: { label: 'Új foglalás', icon: CalendarPlus, color: 'bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-200' },
  changed: { label: 'Időpont módosítva', icon: CalendarClock, color: 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200' },
  cancelled: { label: 'Időpont lemondva', icon: CalendarX, color: 'bg-rose-50 text-rose-800 dark:bg-rose-950 dark:text-rose-200' },
};
const timeZone = 'Europe/Budapest';
const date = new Intl.DateTimeFormat('hu-HU', { timeZone, month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('sv-SE', { timeZone });
const actionStyle = 'min-h-11 inline-flex items-center gap-1.5 justify-center rounded-lg px-2 text-[13px] font-semibold disabled:opacity-60';
const secondary = actionStyle + ' bg-white dark:bg-gray-800 border border-slate-200 dark:border-gray-600 hover:bg-teal-50 dark:hover:bg-gray-700';

function displayTime(value: string) {
  const d = new Date(value);
  const year = day.format(d).slice(0, 4);
  const prefix = year === day.format(new Date()).slice(0, 4) ? '' : year + '. ';
  return prefix + date.format(d) + ' ' + clock.format(d);
}

function localMinute(iso: string) {
  const d = new Date(iso);
  return day.format(d) + 'T' + clock.format(d);
}

// A datetime-local field carries no time zone. Round-trip each Budapest offset
// to detect both the missing spring hour and the repeated autumn hour.
function toInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const matches = ['+01:00', '+02:00'].map(offset => Date.parse(value + offset))
    .filter(ms => Number.isFinite(ms) && localMinute(new Date(ms).toISOString()) === value);
  return matches.length === 1 ? matches[0] : null;
}

export function AppointmentNotificationEntry({ item, onOpen, onChanged }: Props) {
  const panelId = useId();
  const editing = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { label, icon: Icon, color } = events[item.eventType];
  const pending = item.remindAt && !item.unread ? item.remindAt : null;
  const created = new Date(item.createdAt);
  const previous = item.eventType === 'changed' && item.previousStartTime !== item.startTime ? item.previousStartTime : null;
  const href = item.eventType === 'cancelled' || !item.appointmentId
    ? '/calendar?view=day&date=' + clinicDay(new Date(item.startTime))
    : calendarVisitHref({ id: item.appointmentId, startTime: item.startTime });

  async function save(payload: Action) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const result = await fetch('/api/notifications/appointments/' + encodeURIComponent(item.id), {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!result.ok) {
        const response = result.status === 400 ? await result.json() : null;
        setError(typeof response?.error === 'string' ? response.error : 'Nem sikerült menteni. Próbálja újra.');
        return;
      }
    } catch {
      setError('Nem sikerült menteni. Próbálja újra.');
      return;
    } finally {
      setBusy(false);
    }
    if (open) editing.current?.focus({ preventScroll: true });
    setOpen(false);
    onChanged(payload.action === 'remind'
      ? 'A harang újra jelez ekkor · ' + displayTime(payload.remindAt)
      : payload.action === 'clear' ? 'Emlékeztető törölve.' : 'Láttamozva.');
  }

  function remind(ms: number | null) {
    if (ms === null) return setError('Ez az időpont óraátállítás miatt nem egyértelmű. Válasszon másik időpontot.');
    if (ms <= Date.now()) return setError('Válasszon jövőbeli időpontot.');
    void save({ action: 'remind', remindAt: new Date(ms).toISOString() });
  }

  return (
    <li className="pb-2" aria-busy={busy}>
      <button type="button" onClick={() => onOpen(href)}
        className="flex items-center text-left gap-3 px-4 pt-3.5 pb-2 w-full hover:bg-slate-50 dark:hover:bg-gray-800 focus-visible:outline-offset-[-3px]">
        <span aria-hidden className={`relative grid place-items-center shrink-0 rounded-xl w-10 h-10 ${color}`}>
          <Icon size={20} />
          {item.unread && <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-teal-600 dark:bg-teal-300 ring-2 ring-white dark:ring-gray-900" />}
        </span>
        <span className="flex-1 min-w-0">
          <span className="flex flex-wrap justify-between gap-x-1 text-xs text-slate-600 dark:text-gray-300">
            <span>{label}{item.unread && <span className="sr-only">, új</span>}</span>
            <time dateTime={item.createdAt}>{day.format(created) === day.format(new Date())
              ? clock.format(created) : date.format(created)}</time>
          </span>
          <span className={`my-0.5 leading-snug [overflow-wrap:anywhere] line-clamp-2 ${item.unread ? 'font-semibold' : ''}`}>{item.title}</span>
          {previous && <span className="block text-xs text-slate-500 dark:text-gray-400">
            <span className="sr-only">Korábban </span><s>{displayTime(previous)}</s>
          </span>}
          <time className="block text-[13px] font-medium tabular-nums" dateTime={item.startTime}>{displayTime(item.startTime)}</time>
          <span className="sr-only">Megnyitás a naptárban</span>
        </span>
        <ChevronRight className="shrink-0 text-slate-400" size={16} aria-hidden />
      </button>
      {item.remindAt && <p className="mx-4 mb-1 flex items-center gap-1.5 text-xs font-medium text-teal-800 dark:text-teal-200">
        <BellRing size={14} className="shrink-0" aria-hidden />
        <span>{pending ? 'Jelzés' : 'Emlékeztető esedékes'} · <time dateTime={item.remindAt}>{displayTime(item.remindAt)}</time></span>
      </p>}
      <div className="mx-4 flex flex-wrap gap-2">
        {item.unread ? <button type="button" disabled={busy} onClick={() => save({ action: 'seen' })}
          className={actionStyle + ' flex-1 bg-teal-50 text-teal-800 hover:bg-teal-100 dark:bg-teal-950 dark:text-teal-200'}>
          <Check size={16} aria-hidden />Láttam
        </button> : <span className={actionStyle + ' flex-1 text-slate-500 dark:text-slate-400'}><Check size={16} aria-hidden />Láttam</span>}
        <button ref={editing} type="button" aria-expanded={open} aria-controls={open ? panelId : undefined}
          className={secondary + ' flex-auto'} onClick={() => {
            if (busy) return;
            setCustom(pending ? localMinute(pending) : '');
            setError('');
            setOpen(!open);
          }}>
          <Bell size={16} aria-hidden />Emlékeztető
        </button>
      </div>
      {open && <div id={panelId} className="mx-4 mt-2 rounded-xl bg-slate-50 dark:bg-gray-950 p-3">
        <div className="grid grid-cols-2 gap-2">
          {[15, 60].map(minutes => <button key={minutes} type="button" disabled={busy} className={secondary}
            onClick={() => remind(Date.now() + minutes * 60_000)}>
            {minutes === 15 ? '15 perc múlva' : '1 óra múlva'}
          </button>)}
        </div>
        <label className="block mt-3 text-xs font-medium">
          Másik időpont (budapesti idő)
          <input type="datetime-local" value={custom} disabled={busy} onChange={e => { setCustom(e.target.value); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (custom) remind(toInstant(custom)); } }}
            className="mt-1 block w-full min-w-0 max-w-full rounded-lg px-2 min-h-11 bg-white dark:bg-gray-800 border border-slate-200 dark:border-gray-600 text-base" />
        </label>
        <button type="button" disabled={busy || !custom} onClick={() => remind(toInstant(custom))}
          className={actionStyle + ' mt-2 w-full bg-medical-primary text-white hover:bg-medical-primary-dark'}>
          Emlékeztető mentése
        </button>
        {pending && <button type="button" disabled={busy} onClick={() => save({ action: 'clear' })}
          className={actionStyle + ' w-full text-rose-700 dark:text-rose-300 hover:underline'}>
          <BellOff size={16} aria-hidden />Emlékeztető törlése
        </button>}
      </div>}
      {error && <p role="alert" className="mx-4 mt-1 text-sm text-red-700 dark:text-red-300">{error}</p>}
    </li>
  );
}
