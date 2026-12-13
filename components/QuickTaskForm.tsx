'use client';

import { useId, useRef, useState } from 'react';
import { ChevronDown, Plus, SendHorizontal } from 'lucide-react';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { toInstant } from '@/lib/clinic-minute';
import { formatAbsDateTime } from '@/lib/datetime';
import { TaskAssigneePicker } from './TaskAssigneePicker';

export interface QuickTaskFormProps {
  patientId?: string;
  onCreated?: (task: { id: string }, delegated: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
}

const choice = 'min-h-11 flex-1 rounded-lg px-2 text-sm font-medium aria-pressed:bg-white aria-pressed:text-teal-800 aria-pressed:shadow-sm dark:aria-pressed:bg-teal-900 dark:aria-pressed:text-teal-100';

export function QuickTaskForm({ patientId, onCreated, onBusyChange }: QuickTaskFormProps) {
  const id = useId();
  const dueField = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [details, setDetails] = useState(false);
  const [due, setDue] = useState('');
  const [remind, setRemind] = useState(false);
  const [remindEmail, setRemindEmail] = useState(false);
  const [delegate, setDelegate] = useState(false);
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useUnsavedNavigation({
    dirty: Boolean(title.trim() || description.trim() || due || assignee),
    saving: busy,
    message: 'A feladatot még nem mentetted. Elveted és továbblépsz?',
  });

  function changeOwner(toColleague: boolean) {
    if (delegate === toColleague) return;
    setDelegate(toColleague);
    setAssignee('');
    setError('');
  }

  async function submit() {
    if (busy) return;
    if (!title.trim()) return setError('Írd be a feladat címét.');
    if (delegate && !assignee) return setError('Válassz felelőst a névsorból.');

    const instant = due ? toInstant(due) : null;
    if (dueField.current?.validity.badInput || (due && instant === null)) {
      setDetails(true);
      return setError('Adj meg érvényes, óraátállításkor is egyértelmű időpontot.');
    }
    if (instant !== null && instant <= Date.now()) {
      setDetails(true);
      return setError('Válassz jövőbeli határidőt.');
    }

    setError('');
    setBusy(true);
    onBusyChange?.(true);
    let task: { id: string };
    try {
      const res = await fetch('/api/user-tasks', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          ...(description.trim() && { description: description.trim() }),
          ...(patientId && { patientId }),
          ...(delegate && { assigneeUserId: assignee }),
          ...(instant !== null && { dueAt: new Date(instant).toISOString() }),
          ...(instant !== null && remind && { remind: true }),
          ...(instant !== null && remindEmail && { remindEmail: true }),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.task?.id) {
        setError(res.status === 400 && typeof data?.error === 'string'
          ? data.error : 'A mentés nem sikerült. Próbáld újra.');
        return;
      }
      task = data.task;
    } catch {
      setError('A mentést nem sikerült ellenőrizni. Újabb próbálkozás előtt frissítsd a listát.');
      return;
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }

    setTitle('');
    setDescription('');
    setDetails(false);
    setDue('');
    setRemind(false);
    setRemindEmail(false);
    changeOwner(false);
    if (onCreated) onCreated(task, delegate);
    else setSaved(delegate ? 'Feladat elküldve.' : 'Feladat hozzáadva.');
  }

  const deadline = !details && due ? toInstant(due) : null;
  const summary = !details && [
    description.trim() && 'Leírás',
    deadline !== null && formatAbsDateTime(new Date(deadline)),
    (remind || remindEmail) && 'Emlékeztető',
  ].filter(Boolean).join(' · ');

  // A betegkartonon egy másik űrlap része, ezért nem ágyazunk be újabb formot.
  return (
    <fieldset disabled={busy} aria-busy={busy} aria-label="Új feladat"
      className="min-w-0 space-y-3 text-sm text-slate-800 dark:text-gray-100"
      onChange={() => { setError(''); setSaved(''); }}>
      <div>
        <label htmlFor={id} className="form-label">Feladat címe</label>
        <input id={id} type="text" aria-required="true" maxLength={500} autoComplete="off"
          className="form-input min-h-11 px-3" placeholder="Mi a teendő?" value={title}
          onChange={e => setTitle(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (!e.repeat) void submit();
            }
          }} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div role="group" aria-label="Feladat címzettje" className="flex w-full rounded-xl bg-slate-100 p-1 dark:bg-gray-800 sm:w-64">
          <button type="button" className={choice} aria-pressed={!delegate} onClick={() => changeOwner(false)}>Magamnak</button>
          <button type="button" className={choice} aria-pressed={delegate} onClick={() => changeOwner(true)}>Kollégának</button>
        </div>

        {delegate && (
          <div className="min-w-0 basis-full">
            <TaskAssigneePicker value={assignee} disabled={busy} onChange={id => { setAssignee(id); setError(''); }} />
          </div>
        )}

        <button type="button" aria-expanded={details} aria-controls={id + '-details'}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg font-medium text-medical-primary hover:underline dark:text-teal-300"
          onClick={() => setDetails(!details)}>
          Leírás és határidő
          <ChevronDown size={16} aria-hidden className={details ? 'rotate-180' : ''} />
        </button>
        {summary && <span className="text-xs text-slate-600 dark:text-gray-300">{summary}</span>}

        <div id={id + '-details'} hidden={!details} className="min-w-0 basis-full space-y-3 pb-1">
          <label className="block">
            <span className="form-label">Leírás</span>
            <textarea rows={2} maxLength={2000} className="form-input min-w-0 px-3" value={description}
              onChange={e => setDescription(e.target.value)} />
          </label>
          <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
            <label className="block min-w-0 flex-auto">
              <span className="form-label">Határidő (budapesti idő)</span>
              {/* A részben kitöltött dátum ne akadályozza a karton mentését. */}
              <input ref={dueField} type="datetime-local" value={due} form={id + '-task'}
                className="form-input min-h-11 min-w-0 max-w-full px-2 dark:[color-scheme:dark]"
                onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
                onChange={e => {
                  setDue(e.target.value);
                  if (!e.target.value) { setRemind(false); setRemindEmail(false); }
                }} />
            </label>
            {due && (
              <fieldset className="min-w-0 flex-auto">
                <legend className="form-label">Emlékeztető a felelősnek</legend>
                <div className="flex flex-wrap gap-x-5">
                  <label className="inline-flex min-h-11 items-center gap-2">
                    <input type="checkbox" className="h-5 w-5 accent-medical-primary" checked={remind}
                      onChange={e => setRemind(e.target.checked)} />
                    Push
                  </label>
                  <label className="inline-flex min-h-11 items-center gap-2">
                    <input type="checkbox" className="h-5 w-5 accent-medical-primary" checked={remindEmail}
                      onChange={e => setRemindEmail(e.target.checked)} />
                    E-mail
                  </label>
                </div>
              </fieldset>
            )}
          </div>
        </div>
        <button type="button" className="btn-primary inline-flex min-h-11 w-full items-center justify-center gap-1.5 px-4 sm:ml-auto sm:w-auto"
          disabled={busy || !title.trim() || (delegate && !assignee)} onClick={() => void submit()}>
          {delegate ? <SendHorizontal size={16} aria-hidden /> : <Plus size={16} aria-hidden />}
          {busy ? 'Mentés…' : delegate ? 'Feladat küldése' : 'Hozzáadás'}
        </button>
      </div>
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      {saved && <p role="status" className="text-teal-800 dark:text-teal-200">{saved}</p>}
    </fieldset>
  );
}
