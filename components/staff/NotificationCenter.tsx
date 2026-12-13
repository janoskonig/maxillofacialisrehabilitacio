'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, CheckCheck, ChevronRight, ClipboardList, MessageCircle, RefreshCw, UsersRound, X } from 'lucide-react';
import type { StaffNotification, StaffNotifications } from '@/lib/staff-notifications';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';

const filters = ['Mind', 'Új', 'Üzenetek', 'Feladatok'] as const;
type Filter = typeof filters[number];
const zone = 'Europe/Budapest';
const calendarDay = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
const dayLabel = new Intl.DateTimeFormat('hu-HU', { timeZone: zone, month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone: zone, hour: '2-digit', minute: '2-digit' });

function stamp(value: string) {
  const date = new Date(value);
  return calendarDay.format(date) === calendarDay.format(new Date()) ? clock.format(date) : dayLabel.format(date);
}

function destination({ kind, id }: StaffNotification) {
  if (kind === 'task') return '/tasks?taskId=' + encodeURIComponent(id);
  if (kind === 'patient') return '/messages?tab=doctor-patient&patientId=' + encodeURIComponent(id);
  return '/messages?tab=doctor-doctor&' + (id.startsWith('group:')
    ? 'groupId=' + encodeURIComponent(id.slice(6)) : 'doctorId=' + encodeURIComponent(id));
}

function Entry({ item, onOpen }: { item: StaffNotification; onOpen: (url: string) => void }) {
  const task = item.kind === 'task';
  const patient = item.kind === 'patient';
  const Icon = task ? ClipboardList : patient ? MessageCircle : UsersRound;
  const source = task ? 'Feladat' : patient ? 'Betegüzenet' : item.id.startsWith('group:') ? 'Csoport' : 'Munkatárs';
  const due = item.dueAt && new Date(item.dueAt);
  const overdue = due && calendarDay.format(due) < calendarDay.format(new Date());
  return (
    <li>
      <button type="button" onClick={() => onOpen(destination(item))}
        className="flex items-center text-left gap-3 px-4 py-3.5 w-full hover:bg-slate-50 dark:hover:bg-gray-800 focus-visible:outline-offset-[-3px]">
        <span aria-hidden className={`relative grid place-items-center shrink-0 rounded-xl w-10 h-10 ${task
          ? 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
          : patient ? 'bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-200'
          : 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200'}`}>
          <Icon size={20} />
          {item.unread && <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-teal-600 dark:bg-teal-300 ring-2 ring-white dark:ring-gray-900" />}
        </span>
        <span className="flex-1 min-w-0">
          <span className="flex justify-between gap-2 text-xs text-slate-600 dark:text-gray-300">
            <span>{source}{item.unread && <span className="sr-only">, új</span>}</span>
            <time dateTime={item.createdAt}>{stamp(item.createdAt)}</time>
          </span>
          <span className={`mt-1 leading-snug [overflow-wrap:anywhere] line-clamp-2 ${item.unread ? 'font-semibold' : ''}`}>{item.title}</span>
          {task && due && <span className={`text-xs ${overdue ? 'font-semibold text-red-700 dark:text-red-300' : 'text-slate-600 dark:text-gray-300'}`}>
            {overdue ? 'Lejárt' : 'Határidő'} · {dayLabel.format(due)}
          </span>}
          {!task && <span className="text-xs font-medium text-teal-800 dark:text-teal-300">{item.count} olvasatlan üzenet</span>}
        </span>
        <ChevronRight className="shrink-0 text-slate-400" size={16} aria-hidden />
      </button>
    </li>
  );
}

export default function NotificationCenter({ onClose, unread }: { onClose: () => void; unread: number }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [filter, setFilter] = useState<Filter>('Mind');
  const [data, setData] = useState<StaffNotifications>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const panel = dialog.current!;
    const previous = document.body.style.overflow;
    panel.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      panel.close();
      document.body.style.overflow = previous;
    };
  }, []);

  useEffect(() => {
    const reload = () => setRefresh(n => n + 1);
    window.addEventListener('focus', reload);
    window.addEventListener('staff-tasks-changed', reload);
    window.addEventListener('staff-inbox-changed', reload);
    return () => {
      window.removeEventListener('focus', reload);
      window.removeEventListener('staff-tasks-changed', reload);
      window.removeEventListener('staff-inbox-changed', reload);
    };
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    setError(false);
    async function load() {
      try {
        const res = await fetch('/api/notifications', { credentials: 'include', cache: 'no-store', signal: ctrl.signal });
        if (!res.ok) throw new Error();
        const result = await res.json();
        if (!Array.isArray(result.items) || !result.more) throw new Error();
        if (!ctrl.signal.aborted) setData(result);
      } catch {
        if (!ctrl.signal.aborted) {
          setData(undefined);
          setError(true);
        }
      }
    }
    void load();
    return () => ctrl.abort();
  }, [refresh, unread]);

  function closePanel() {
    // Close before unmounting so the browser can restore focus to the bell.
    dialog.current?.close();
    onClose();
  }

  async function navigate(href: string) {
    closePanel();
    if (await canNavigateAway()) router.push(href);
  }

  const items = data?.items.filter(item => {
    if (filter === 'Új') return item.unread;
    if (filter === 'Feladatok') return item.kind === 'task';
    if (filter === 'Üzenetek') return item.kind !== 'task';
    return true;
  });
  const more = data?.more;
  const truncated = more && ((filter !== 'Üzenetek' && more.task) || (filter !== 'Feladatok' && (more.patient || more.doctor)));
  const empty = { Mind: 'Nincs új üzenet vagy nyitott feladat.', 'Új': 'Nincs új értesítés.', 'Üzenetek': 'Nincs olvasatlan üzenet.', Feladatok: 'Nincs nyitott feladat.' };

  return (
    <dialog ref={dialog} aria-labelledby="staff-notification-title" onCancel={e => { e.preventDefault(); closePanel(); }}
      onClick={e => { if (e.target === e.currentTarget) closePanel(); }}
      className="fixed inset-0 mt-auto mb-0 mx-0 md:ml-auto w-full max-w-none md:w-[26rem] h-[min(85dvh,44rem)] md:h-dvh max-h-full p-0 rounded-t-2xl md:rounded-none bg-white text-[#142d3b] dark:bg-gray-900 dark:text-gray-100 shadow-2xl backdrop:bg-slate-950/40">
      <div className="flex h-full flex-col text-sm">
        <div className="px-4 pt-3 pb-2 border-b border-slate-200 dark:border-gray-700">
          <div className="flex items-center gap-2 mb-2">
            <Bell size={20} aria-hidden className="text-teal-700 dark:text-teal-300" />
            <h2 id="staff-notification-title" className="font-bold text-xl">Értesítések</h2>
            <button type="button" aria-label="Értesítések bezárása" onClick={closePanel}
              className="ml-auto -mr-2 mobile-touch-target grid place-items-center rounded-full hover:bg-slate-100 dark:hover:bg-gray-800"><X size={21}/></button>
          </div>
          <div role="group" aria-label="Értesítések szűrése" className="flex gap-0.5 rounded-xl bg-slate-100 dark:bg-gray-800 p-1">
            {filters.map(label => <button key={label} type="button" aria-pressed={filter === label} onClick={() => setFilter(label)}
              className={`flex-auto mobile-touch-target px-1 text-[13px] font-semibold rounded-lg ${filter === label ? 'bg-white shadow-sm text-teal-800 dark:bg-gray-700 dark:text-teal-200' : 'text-slate-600 dark:text-gray-300'}`}>
              {label}
            </button>)}
          </div>
        </div>
        <div key={filter} className="flex-1 overflow-y-auto overscroll-contain">
          {error ? <div role="alert" className="text-center px-6 py-10">
            <p>Az értesítéseket nem sikerült betölteni.</p>
            <button type="button" className="btn-secondary mt-4 inline-flex gap-2 items-center" onClick={() => setRefresh(n => n + 1)}><RefreshCw size={16} />Újrapróbálás</button>
          </div> : !items ? <p role="status" className="py-10 text-center">Értesítések betöltése…</p>
          : items.length === 0 ? <div role="status" className="py-12 px-4 text-center">
            <CheckCheck size={30} aria-hidden className="mx-auto mb-3 text-teal-700 dark:text-teal-300" />{empty[filter]}
          </div> : <>
            <ul className="divide-y divide-slate-100 dark:divide-gray-800">
              {items.map(item => <Entry key={item.kind + item.id} item={item} onOpen={navigate} />)}
            </ul>
            {truncated && <p className="px-4 py-3 text-center text-xs text-slate-600 dark:text-gray-300">A teljes listát az alábbi gombokkal érheti el.</p>}
          </>}
        </div>
        <div className="mobile-safe-bottom flex border-t border-slate-200 dark:border-gray-700">
          <button type="button" onClick={() => navigate('/messages')} className="flex-1 flex justify-center items-center gap-2 py-4 font-semibold text-medical-primary hover:underline"><MessageCircle size={17} />Üzenetek</button>
          <button type="button" onClick={() => navigate('/tasks')} className="flex-1 flex justify-center items-center gap-2 py-4 font-semibold text-medical-primary hover:underline"><ClipboardList size={17} />Feladataim</button>
        </div>
      </div>
    </dialog>
  );
}
