'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { getCurrentUser } from '@/lib/auth';

type Colleague = {
  id: string;
  email: string;
  doktorNeve?: string | null;
  intezmeny?: string | null;
};

interface Props {
  value: string;
  onChange: (id: string) => void;
  disabled: boolean;
}

function searchable(value: string) {
  return value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function Name({ user }: { user: Colleague }) {
  const name = user.doktorNeve?.trim();
  return (
    <span className="block min-w-0 flex-1 [overflow-wrap:anywhere]">
      <span className="block font-medium">{name || user.email}</span>
      <span className="block text-xs text-slate-600 dark:text-gray-300">
        {[name && user.email, user.intezmeny?.trim()].filter(Boolean).join(' · ')}
      </span>
    </span>
  );
}

export function TaskAssigneePicker({ value, onChange, disabled }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const [users, setUsers] = useState<Colleague[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(true);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const [me, res] = await Promise.all([
          getCurrentUser(),
          fetch('/api/consilium/institution-users', { credentials: 'include', signal }),
        ]);
        if (!me?.id || !res.ok) throw new Error();
        const { users } = await res.json();
        if (!Array.isArray(users)) throw new Error();
        // A konzíliumi névsor bővebb. A szerver átadási szabályát követjük.
        const institution = me.intezmeny?.trim();
        const available = users.filter((u: Colleague) =>
          u.id && u.id !== me.id && (me.role === 'admin' || (institution && institution === u.intezmeny?.trim()))
        );
        if (!signal.aborted) setUsers(available);
      } catch {
        if (!signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    (value ? selectedButton.current : input.current)?.focus();
  }, [value, attempt]);

  const matches = useMemo(() => {
    const q = searchable(query);
    if (!q) return users ?? [];
    return users?.filter(u => searchable([u.doktorNeve, u.email, u.intezmeny].join(' ')).includes(q)) ?? [];
  }, [query, users]);

  const chosen = users?.find(u => u.id === value);
  const showList = expanded && matches.length > 0;
  const listId = id + '-users';

  function choose(id: string) {
    if (disabled) return;
    setActive(-1);
    setQuery('');
    setExpanded(true);
    onChange(id);
  }

  if (chosen) {
    return (
      <button ref={selectedButton} type="button" disabled={disabled} onClick={() => choose('')}
        className="flex min-h-11 w-full items-center gap-2 rounded-lg bg-teal-50 p-2 text-left text-sm text-teal-900 hover:bg-teal-100 dark:bg-teal-950 dark:text-teal-100">
        <Check aria-hidden size={18} />
        <Name user={chosen} />
        <span className="sr-only">Másik kolléga választása</span>
        <X aria-hidden size={18} />
      </button>
    );
  }

  if (failed || users?.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 text-sm">
        {failed ? <span role="alert" className="text-red-700 dark:text-red-300">A névsor nem tölthető be.</span>
          : <span role="status">Nincs választható kolléga.</span>}
        <button type="button" disabled={disabled} className="min-h-11 font-semibold text-medical-primary hover:underline dark:text-teal-300"
          onClick={() => { setUsers(null); setFailed(false); setAttempt(n => n + 1); }}>
          Újrapróbálás
        </button>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-1">
      <label className="form-label" htmlFor={id}>Felelős</label>
      <input ref={input} id={id} role="combobox" aria-expanded={showList} aria-autocomplete="list"
        aria-controls={showList ? listId : undefined}
        aria-activedescendant={showList && active >= 0 ? listId + active : undefined}
        className="form-input min-h-11 min-w-0 px-3" autoComplete="off" disabled={disabled}
        placeholder="Név vagy e-mail-cím" value={query}
        onFocus={() => setExpanded(true)} onClick={() => setExpanded(true)}
        onChange={e => { setQuery(e.target.value); setActive(-1); setExpanded(true); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            if (showList && active >= 0) choose(matches[active].id);
            else if (showList && matches.length === 1) choose(matches[0].id);
          } else if (e.key === 'Escape' && showList) {
            e.preventDefault();
            e.stopPropagation();
            setExpanded(false);
            setActive(-1);
          } else if (matches.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setExpanded(true);
            const next = e.key === 'ArrowDown' ? Math.min(active + 1, matches.length - 1)
              : active < 0 ? matches.length - 1 : Math.max(0, active - 1);
            setActive(next);
            document.getElementById(listId + next)?.scrollIntoView?.({ block: 'nearest' });
          }
        }} />
      {!users && <p role="status" className="text-sm">Névsor betöltése…</p>}
      {users && !matches.length && <p role="status" className="text-sm">Nincs találat.</p>}
      {showList && (
        <ul id={listId} role="listbox" aria-label="Kollégák"
          className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 bg-white text-sm dark:border-gray-700 dark:bg-gray-900">
          {matches.map((user, i) => (
            <li key={user.id} id={listId + i} role="option" aria-selected={i === active}
              onMouseDown={e => e.preventDefault()} onClick={() => choose(user.id)}
              className="flex min-h-11 cursor-pointer items-center px-3 py-2 hover:bg-slate-50 aria-selected:bg-teal-100 dark:hover:bg-gray-800 dark:aria-selected:bg-teal-900">
              <Name user={user} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
