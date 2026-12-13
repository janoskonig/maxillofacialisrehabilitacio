'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, ClipboardList, Plus, X } from 'lucide-react';
import { getCurrentUser } from '@/lib/auth';
import { formatAbsDateTime } from '@/lib/datetime';
import { QuickTaskForm } from './QuickTaskForm';

export interface PatientQuickTaskBlockProps {
  patientId: string;
}

type PatientTask = {
  id: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  assigneeEmail: string | null;
  creatorName: string | null;
  creatorEmail: string | null;
};

const previewSize = 3;
const action = 'inline-flex min-h-11 items-center gap-1 rounded-lg text-sm font-semibold text-medical-primary hover:underline dark:text-teal-300';

function TaskRow({ task, mine }: { task: PatientTask; mine: boolean }) {
  const overdue = task.dueAt && Date.parse(task.dueAt) < Date.now();
  const delegated = task.creatorEmail && task.assigneeEmail && task.creatorEmail !== task.assigneeEmail;
  return (
    <li className="py-2 text-sm [overflow-wrap:anywhere]">
      {mine ? (
        <a href={'/tasks?taskId=' + encodeURIComponent(task.id)} target="_blank" rel="noopener noreferrer"
          className={action}>
          <span>{task.title}<span className="sr-only"> megnyitása új lapon</span></span>
          <ArrowUpRight size={16} aria-hidden className="shrink-0" />
        </a>
      ) : <p className="font-semibold">{task.title}</p>}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-slate-600 dark:text-gray-300">
        <span>Felelős · {task.assigneeName?.trim() || task.assigneeEmail || 'ismeretlen'}</span>
        {delegated && <span>Kiosztotta · {task.creatorName?.trim() || task.creatorEmail}</span>}
        {task.dueAt && (
          <time dateTime={task.dueAt} className={overdue ? 'font-medium text-red-700 dark:text-red-300' : ''}>
            {overdue ? 'Lejárt' : 'Határidő'} · {formatAbsDateTime(task.dueAt)}
          </time>
        )}
      </div>
      {task.description && (
        <details>
          <summary className="cursor-pointer py-3 text-slate-600 dark:text-gray-300">Leírás</summary>
          <p className="whitespace-pre-wrap">{task.description}</p>
        </details>
      )}
    </li>
  );
}

// Betegváltáskor a korábbi névsor, lista és piszkozat azonnal kikerül a kartonról.
export function PatientQuickTaskBlock({ patientId }: PatientQuickTaskBlockProps) {
  return <PatientTasks key={patientId} patientId={patientId} />;
}

function PatientTasks({ patientId }: PatientQuickTaskBlockProps) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [tasks, setTasks] = useState<PatientTask[]>([]);
  const [userId, setUserId] = useState<string>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed' | 'forbidden'>('loading');
  const [version, setVersion] = useState(0);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setStatus('loading');
      try {
        const [res, me] = await Promise.all([
          fetch('/api/patients/' + encodeURIComponent(patientId) + '/tasks', { credentials: 'include', signal }),
          getCurrentUser(),
        ]);
        if (signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          setStatus('forbidden');
          return;
        }
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!Array.isArray(data.tasks)) throw new Error();
        if (signal.aborted) return;
        setTasks(data.tasks);
        setUserId(me?.id);
        setStatus('ready');
      } catch {
        if (!signal.aborted) setStatus('failed');
      }
    }
    void load();
    return () => controller.abort();
  }, [patientId, version]);

  return (
    <section className="card min-w-0 p-4 text-slate-900 dark:text-gray-100" aria-labelledby={id}>
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 id={id} className="flex items-center gap-2 text-base font-semibold">
          <ClipboardList size={18} aria-hidden className="text-medical-primary dark:text-teal-300" />
          Feladatok
          {status === 'ready' && tasks.length > 0 && <span className="text-sm font-normal">({tasks.length})</span>}
        </h3>
        {status !== 'forbidden' && (
          <button ref={toggle} type="button" aria-expanded={!!open} aria-controls={id + '-new'}
            className={action} disabled={busy || (version === 0 && status === 'loading')}
            onClick={() => { setOpen(!open); setSaved(''); }}>
            {open ? <><X size={16} aria-hidden />Bezárás</> : <><Plus size={16} aria-hidden />Új feladat</>}
          </button>
        )}
      </div>
      {status !== 'forbidden' && (
        <div id={id + '-new'} hidden={!open} className="space-y-3 border-b border-slate-200 py-3 dark:border-gray-700">
          <p className="text-sm text-slate-600 dark:text-gray-300">A feladat ehhez a beteghez kapcsolódik.</p>
          {open !== null && <QuickTaskForm patientId={patientId} onBusyChange={setBusy} onCreated={(_, delegated) => {
            setOpen(false);
            requestAnimationFrame(() => toggle.current?.focus());
            setSaved(delegated ? 'Feladat elküldve a kollégának.' : 'Feladat hozzáadva a saját listádhoz.');
            setVersion(n => n + 1);
            window.dispatchEvent(new Event('staff-tasks-changed'));
          }} />}
        </div>
      )}
      {saved && <p role="status" className="py-2 text-sm text-teal-800 dark:text-teal-200">{saved}</p>}
      {status === 'loading' && <p role="status" className="text-sm">Feladatok betöltése…</p>}
      {status === 'forbidden' && <p role="alert" className="text-sm">A beteg feladatai nem érhetők el.</p>}
      {status === 'failed' && (
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          <span role="alert" className="text-red-700 dark:text-red-300">A feladatok nem tölthetők be.</span>
          <button type="button" className={action} onClick={() => setVersion(n => n + 1)}>Újrapróbálás</button>
        </div>
      )}
      {status === 'ready' && (tasks.length === 0 ? (
        <p className="text-sm text-slate-600 dark:text-gray-300">Nincs nyitott feladat.</p>
      ) : (
        <>
          <ul id={id + '-list'} className="divide-y divide-slate-200 dark:divide-gray-700">
            {(all ? tasks : tasks.slice(0, previewSize)).map(task => (
              <TaskRow key={task.id} task={task} mine={!!userId && userId === task.assigneeUserId} />
            ))}
          </ul>
          {tasks.length > previewSize && (
            <button type="button" className={action} aria-expanded={all} aria-controls={id + '-list'} onClick={() => setAll(!all)}>
              {all ? 'Kevesebb' : 'További ' + (tasks.length - previewSize) + ' feladat'}
            </button>
          )}
        </>
      ))}
    </section>
  );
}
