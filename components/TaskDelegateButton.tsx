'use client';

import { useId, useRef, useState } from 'react';
import { SendHorizontal, UserRound } from 'lucide-react';
import { TaskAssigneePicker } from './TaskAssigneePicker';

export interface TaskDelegateButtonProps {
  taskId: string;
  onDelegated: () => void;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function TaskDelegateButton({ taskId, onDelegated, disabled, onOpenChange }: TaskDelegateButtonProps) {
  const panel = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function toggle(next: boolean) {
    setOpen(next);
    setAssignee('');
    setError('');
    onOpenChange?.(next);
  }

  function cancel() {
    if (busy) return;
    toggle(false);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function submit() {
    if (disabled || busy || !assignee) return;
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/user-tasks/' + encodeURIComponent(taskId) + '/delegate', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigneeUserId: assignee }),
      });
      if (!res.ok) {
        const data = (res.status === 400 || res.status === 404) ? await res.json().catch(() => null) : null;
        setError(typeof data?.error === 'string' ? data.error : 'Az átadás nem sikerült. Próbáld újra.');
        return;
      }
    } catch {
      setError('Az átadás nem sikerült. Ellenőrizd a kapcsolatot és próbáld újra.');
      return;
    } finally {
      setBusy(false);
    }
    toggle(false);
    onDelegated();
  }

  if (!open) {
    return (
      <button ref={opener} type="button" disabled={disabled} aria-expanded={false}
        className="btn-secondary inline-flex min-h-11 items-center justify-center gap-1.5 px-3"
        onClick={() => toggle(true)}>
        <UserRound size={16} aria-hidden />
        Átadás
      </button>
    );
  }

  return (
    <div role="group" aria-labelledby={panel} aria-busy={busy}
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } }}
      className="w-full min-w-0 basis-full space-y-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-800 dark:bg-gray-800 dark:text-gray-100">
      <p id={panel} className="font-semibold">Feladat átadása</p>
      <TaskAssigneePicker disabled={busy || !!disabled} value={assignee}
        onChange={id => { setAssignee(id); setError(''); }} />
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary inline-flex min-h-11 items-center justify-center gap-1.5 px-3"
          disabled={busy || disabled || !assignee} onClick={() => void submit()}>
          <SendHorizontal size={16} aria-hidden />
          {busy ? 'Átadás…' : 'Átadás'}
        </button>
        <button type="button" className="btn-secondary min-h-11 px-3" disabled={busy} onClick={cancel}>Mégse</button>
      </div>
    </div>
  );
}
