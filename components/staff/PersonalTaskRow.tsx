'use client';

import Link from 'next/link';
import { episodeOhipHref } from '@/lib/episode-overview';
import { isOhip14Timepoint } from '@/lib/types/ohip14';
import { isValidUUID } from '@/lib/validation';
import { useEffect, useId, useRef, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, ClipboardCheck, MessageCircle, UserRound } from 'lucide-react';
import { TaskDelegateButton } from '@/components/TaskDelegateButton';
import { taskSource, taskTime, type PersonalTask, type TaskGroup } from '@/lib/task-list';

interface Props {
  task: PersonalTask;
  group: TaskGroup;
  now: number;
  isAdmin: boolean;
  highlighted: boolean;
  expanded: boolean;
  onToggle: () => void;
  onViewed: (id: string) => void;
  onRemoved: (id: string, message: string) => void;
}

function TaskLinks({ task, isAdmin }: Pick<Props, 'task' | 'isAdmin'>) {
  const hasPatient = Boolean(task.patientId);
  const patient = encodeURIComponent(task.patientId ?? '');
  const chart = '/patients/' + patient + '/view';
  const { episodeId, timepoint, source } = task.metadata ?? {};
  const ohip = task.taskType === 'missing_data' && source === 'ohip_escalation'
    && typeof episodeId === 'string' && isValidUUID(episodeId) && isOhip14Timepoint(timepoint)
    ? episodeOhipHref(patient, episodeId.trim().toLowerCase(), timepoint) : null;
  const presentation = task.metadata?.presentationPath;
  const meeting = task.taskType === 'meeting_action';
  const showAdmin = isAdmin && task.taskType === 'staff_registration_review';
  // Only link to known application routes, never to an arbitrary metadata URL.
  const showSession = meeting && typeof presentation === 'string' && /^\/consilium\/[\da-f-]{36}\/present$/i.test(presentation);
  if (!hasPatient && !showSession && !showAdmin) return null;
  const link = 'inline-flex min-h-11 items-center gap-1.5 font-medium text-medical-primary hover:underline';
  return (
    <div className="flex flex-wrap gap-x-4 text-sm">
      {showSession && <Link className={link} prefetch={false} href={presentation}>Vetítés megnyitása</Link>}
      {showAdmin && <Link className={link} href="/admin">Regisztráció elbírálása</Link>}
      {hasPatient && <>
        {ohip && <Link prefetch={false} className={link} href={ohip}>OHIP-14 · {String(timepoint)}</Link>}
        <Link prefetch={false} className={link} href={chart}><UserRound size={15} />Betegkarton</Link>
        <Link prefetch={false} className={link} href={chart + '#section-adminisztracio'}>Dokumentumok</Link>
        {meeting && task.metadata?.source === 'work_phase' && (
          <Link className={link} prefetch={false} href={'/patients/' + patient + '/stages'}>Stádiumok</Link>
        )}
        <Link className={link} prefetch={false} href={'/messages?tab=doctor-patient&patientId=' + patient}>
          <MessageCircle size={15} />Üzenetek
        </Link>
      </>}
    </div>
  );
}

export function PersonalTaskRow({ task, group, now, isAdmin, highlighted, expanded, onToggle, onRemoved, onViewed }: Props) {
  const details = useId();
  const row = useRef<HTMLLIElement>(null);
  const [saving, setSaving] = useState(false);
  const [delegating, setDelegating] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [readError, setReadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const completed = group === 'done';
  const unread = !completed && !task.viewedAt;
  const canAct = !completed && ['manual', 'meeting_action', 'document_upload'].includes(task.taskType);
  const date = completed ? task.completedAt : task.dueAt;

  useEffect(() => {
    if (highlighted) row.current?.scrollIntoView?.({ block: 'center' });
  }, [highlighted]);

  // Opening one item (also from the bell) never acknowledges other or filtered tasks.
  useEffect(() => {
    if (!expanded || !unread) return;
    const controller = new AbortController();
    const { signal } = controller;
    setReadError(false);
    void fetch('/api/user-tasks/mark-viewed?taskId=' + encodeURIComponent(task.id), {
      method: 'POST', credentials: 'include', signal,
    }).then(res => {
      if (!res.ok) throw new Error();
      if (!signal.aborted) onViewed(task.id);
    }).catch(() => { if (!signal.aborted) setReadError(true); });
    return () => controller.abort();
  }, [expanded, unread, task.id, onViewed, retry]);

  async function complete() {
    if (saving || delegating) return;
    setSaving(true);
    setSaveError('');
    try {
      const result = await fetch('/api/user-tasks/' + encodeURIComponent(task.id), {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'done' }),
      });
      if (!result.ok) {
        setSaveError(result.status === 404 ? 'A feladat már nincs nálad vagy lezárult. Frissítsd a listát.' : 'Nem sikerült lezárni. Próbáld újra.');
        return;
      }
      onRemoved(task.id, 'Feladat lezárva.');
    } catch {
      setSaveError('A lezárást nem sikerült ellenőrizni. Frissítsd a listát.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <li ref={row} aria-current={highlighted ? 'true' : undefined}
      className={'min-w-0 scroll-mt-24 [overflow-wrap:anywhere] ' + (expanded
        ? 'bg-[#eef9f7] dark:bg-teal-950/40 shadow-[inset_3px_0_#00796c]' : '')}>
      <button type="button" className="flex items-center w-full text-left px-3 sm:px-5 py-3.5 gap-2 sm:gap-4 hover:bg-teal-50/50 dark:hover:bg-gray-800/50 focus-visible:outline-offset-[-3px]"
        aria-expanded={expanded} aria-controls={details} onClick={onToggle} disabled={saving}>
        <span className="flex-1 min-w-0">
          <span className="flex flex-wrap gap-x-2 gap-y-1 items-center text-xs font-medium text-slate-600 dark:text-gray-300">
            {unread && <span className="inline-flex items-center gap-1 font-semibold text-teal-800 dark:text-teal-200"><span className="h-2 w-2 rounded-full bg-teal-600 dark:bg-teal-300" />Új</span>}
            {completed && <CheckCircle2 size={15} className="text-teal-700 dark:text-teal-300" />}
            <span>{taskSource(task)}</span>
            {date && <time dateTime={date} className={'ml-auto tabular-nums ' + (group === 'late' ? 'text-rose-700 dark:text-rose-300 font-semibold' : '')}>
              <span className="sr-only">{completed ? 'Lezárva' : 'Határidő'} </span>{taskTime(date, now)}
            </time>}
          </span>
          <span className="mt-1 block font-semibold text-[15px] sm:text-base leading-snug">{task.title}</span>
          {task.patientName && <span className="mt-1 flex gap-1.5 items-center text-sm text-slate-600 dark:text-gray-300">
            <UserRound size={15} className="shrink-0" />{task.patientName}
          </span>}
        </span>
        <ChevronDown size={18} aria-hidden className={'shrink-0 text-slate-500 ' + (expanded ? 'rotate-180' : '')} />
      </button>
      <div id={details} hidden={!expanded} className="px-3 sm:px-5 pb-3.5">
        {task.description && <p className="whitespace-pre-wrap text-sm mb-2">{task.description}</p>}
        <p className="text-xs text-slate-600 dark:text-gray-300">
          Létrehozva · {taskTime(task.createdAt, now)}
          {completed && task.dueAt && <span className="ml-3">Határidő · {taskTime(task.dueAt, now)}</span>}
        </p>
        {task.dueAt && !completed && (task.metadata?.remind === true || task.metadata?.remindEmail === true) && (
          <p className="mt-1 text-xs text-slate-600 dark:text-gray-300">Emlékeztető · {[
            task.metadata.remind && 'push', task.metadata.remindEmail && 'e-mail',
          ].filter(Boolean).join(', ')}</p>
        )}
        {expanded && <TaskLinks task={task} isAdmin={isAdmin} />}
        {readError && unread && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          A feladat még olvasatlan. <button className="underline min-h-11" type="button" onClick={() => setRetry(n => n + 1)}>Újrapróbálás</button>
        </p>}
        {saveError && <p role="alert" className="mt-2 text-sm text-rose-700 dark:text-rose-300">{saveError}</p>}
        {canAct && (
          <div className="mt-3 flex flex-wrap gap-2">
            {!delegating && <button type="button" onClick={complete} disabled={saving}
              className="min-h-11 rounded-lg bg-medical-primary text-white px-4 font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60">
              {saving ? <ClipboardCheck size={17} /> : <Check size={17} />} {saving ? 'Mentés…' : 'Kész'}
            </button>}
            <TaskDelegateButton taskId={task.id} disabled={saving} onOpenChange={setDelegating} onDelegated={() => onRemoved(task.id, 'Feladat átadva.')} />
          </div>
        )}
      </div>
    </li>
  );
}
