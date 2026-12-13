'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ChevronDown, ClipboardList, RefreshCw, Search, UserRound } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { EmptyState } from '@/components/ui/EmptyState';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { taskTime, taskTypes } from '@/lib/task-list';
import type { TaskOverview, TaskOverviewRow } from '@/lib/task-overview';

const filters = [
  { id: 'open', label: 'Nyitott', description: 'nyitott feladat' },
  { id: 'overdue', label: 'Lejárt', description: 'lejárt feladat' },
  { id: 'soon', label: '7 nap', description: 'feladat 7 napon belül' },
  { id: 'done', label: 'Lezárt', description: 'lezárt feladat az elmúlt 30 napban' },
  { id: 'all', label: 'Mind', description: 'feladat (nyitott és az elmúlt 30 napban lezárt)' },
] as const;
type Filter = typeof filters[number]['id'];

function assigneeName(task: TaskOverviewRow) {
  return task.assigneeName?.trim() || task.assigneeEmail || 'Nincs megadott felelős';
}

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function TaskRow({ task, now }: { task: TaskOverviewRow; now: number }) {
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const closed = task.status === 'done';
  const date = closed ? task.completedAt : task.dueAt;

  return (
    <li className={`px-3 py-3 sm:px-5 [overflow-wrap:anywhere] ${expanded ? 'bg-[#eef9f7] dark:bg-teal-950/40 shadow-[inset_3px_0_#00796c]' : ''}`}>
      <button type="button" aria-expanded={expanded} aria-controls={details} onClick={() => setExpanded(!expanded)}
        className="flex items-center gap-2 sm:gap-4 w-full min-h-11 text-left rounded-lg group">
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap gap-x-3 items-center text-xs font-medium text-slate-600 dark:text-gray-300">
            <span>{taskTypes[task.taskType] ?? task.taskType}</span>
            <span className={`ml-auto tabular-nums ${task.overdue ? 'font-semibold text-rose-700 dark:text-rose-300'
              : closed ? 'text-teal-800 dark:text-teal-300' : ''}`}>
              {closed ? 'Lezárva' : task.overdue ? 'Lejárt' : date ? 'Határidő' : 'Nincs határidő'}
              {date && <> · <time dateTime={date}>{taskTime(date, now)}</time></>}
            </span>
          </span>
          <span className="mt-1 block font-semibold text-[15px] sm:text-base leading-snug group-hover:text-medical-primary dark:group-hover:text-teal-300">
            {task.title}
          </span>
        </span>
        <ChevronDown size={18} aria-hidden className={`shrink-0 text-slate-500 dark:text-gray-400 ${expanded ? 'rotate-180' : ''}`} />
      </button>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 text-sm">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-slate-600 dark:text-gray-300">
          <UserRound size={15} aria-hidden className="shrink-0" />
          <span><span className="sr-only">Felelős </span>{assigneeName(task)}</span>
        </span>
        {task.patientId && (
          <Link href={`/patients/${encodeURIComponent(task.patientId)}/view#section-adminisztracio`} prefetch={false}
            className="inline-flex items-center gap-1 font-medium text-medical-primary hover:underline">
            <span>Beteg · {task.patientName || 'Ismeretlen'}</span>
          </Link>
        )}
      </div>
      <div id={details} hidden={!expanded} className="mt-2 space-y-1 text-sm text-slate-600 dark:text-gray-300">
        {expanded && <>
          {task.description && <p className="whitespace-pre-wrap pb-1 text-slate-900 dark:text-gray-100">{task.description}</p>}
          <p>Létrehozva · <time dateTime={task.createdAt}>{taskTime(task.createdAt, now)}</time></p>
          {closed && <p>{task.dueAt ? <>Határidő · <time dateTime={task.dueAt}>{taskTime(task.dueAt, now)}</time></> : 'Nincs határidő'}</p>}
          {(task.creatorName || task.creatorEmail) && <p>Kiosztotta · {task.creatorName || task.creatorEmail}</p>}
          {task.assigneeName && task.assigneeEmail && <p>Felelős · {task.assigneeEmail}</p>}
        </>}
      </div>
    </li>
  );
}

const batchSize = 40;

function TaskResults({ tasks, now }: { tasks: TaskOverviewRow[]; now: number }) {
  const [limit, setLimit] = useState(batchSize);
  return (
    <div className="rounded-xl border border-[#d5e0e5] bg-white dark:border-gray-800 dark:bg-gray-900">
      <ul className="divide-y divide-slate-200 dark:divide-gray-800">
        {tasks.slice(0, limit).map(task => <TaskRow key={task.id} task={task} now={now} />)}
      </ul>
      {tasks.length > limit && (
        <button type="button" onClick={() => setLimit(limit + batchSize)}
          className="min-h-11 w-full text-sm text-medical-primary font-semibold border-t dark:border-gray-800">
          További feladatok ({limit} / {tasks.length})
        </button>
      )}
    </div>
  );
}

type Snapshot = { tasks: TaskOverviewRow[]; now: number };

function assigneeId(task: TaskOverviewRow) {
  return task.assigneeUserId || 'unassigned';
}

function filterTasks(data: Snapshot | undefined, filter: Filter, assignee: string, search: string) {
  const grouped: Record<Filter, TaskOverviewRow[]> = { open: [], overdue: [], soon: [], done: [], all: [] };
  const people = new Map<string, { name: string; count: number; overdue: number }>();
  const terms = normalize(search.trim()).split(/\s+/).filter(Boolean);
  const soonCutoff = (data?.now ?? 0) + 7 * 24 * 60 * 60 * 1000;

  for (const task of data?.tasks ?? []) {
    const id = assigneeId(task);
    const person = people.get(id) ?? { name: assigneeName(task), count: 0, overdue: 0 };
    people.set(id, person);

    if (terms.length) {
      const match = normalize([task.title, task.description, task.patientName, person.name, task.assigneeEmail, taskTypes[task.taskType]].join(' '));
      if (!terms.every(term => match.includes(term))) continue;
    }

    const groups: Filter[] = [task.status === 'open' ? 'open' : 'done'];
    if (task.overdue) groups.push('overdue');
    if (task.status === 'open' && !task.overdue && task.dueAt && Date.parse(task.dueAt) <= soonCutoff) groups.push('soon');

    // A felelősök mellett az aktuális nézet találatai, a nézetek mellett a kiválasztott felelős számai állnak.
    if (filter === 'all' || groups.includes(filter)) {
      person.count++;
      if (task.overdue) person.overdue++;
    }
    if (!assignee || assignee === id) groups.forEach(group => grouped[group].push(task));
  }

  grouped.done.sort((a, b) => Date.parse(b.completedAt || b.createdAt) - Date.parse(a.completedAt || a.createdAt));
  grouped.all = grouped.open.concat(grouped.done);
  const assignees = Array.from(people).sort(([, a], [, b]) => a.name.localeCompare(b.name, 'hu'));
  return { assignees, grouped };
}

export default function TaskOverviewPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>();
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState<Filter>('open');
  const [assignee, setAssignee] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      setError(false);
      setData(undefined);
      try {
        const current = await getCurrentUser();
        if (signal.aborted) return;
        if (!current) {
          router.replace('/login');
          return;
        }
        if (current.role !== 'admin') {
          setUser(null);
          return;
        }
        setUser(current);
        // Az „all” az összes nyitott és a 30 napon belül lezárt feladatot adja vissza.
        const res = await fetch('/api/tasks/overview?status=all', { credentials: 'include', cache: 'no-store', signal });
        if (signal.aborted) return;
        if (res.status === 401) {
          router.replace('/login');
          return;
        }
        if (res.status === 403) {
          setUser(null);
          return;
        }
        if (!res.ok) throw new Error();
        const { tasks }: TaskOverview = await res.json();
        if (signal.aborted) return;
        if (!Array.isArray(tasks)) throw new Error();
        const now = Date.parse(res.headers?.get('date') ?? '') || Date.now();
        setData({ tasks, now });
        setAssignee(id => tasks.some(task => assigneeId(task) === id) ? id : '');
      } catch {
        if (!signal.aborted) setError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [router, refresh]);

  const { assignees, grouped } = useMemo(
    () => filterTasks(data, filter, assignee, search),
    [data, filter, assignee, search],
  );

  if (user === null) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <EmptyState title="Nincs jogosultságod a vezetői nézethez."
          action={<Link className="btn-secondary" href="/">Vissza a főoldalra</Link>} />
      </div>
    );
  }

  const retry = (
    <div role="alert" className="card text-center">
      <p>A feladatokat nem sikerült betölteni.</p>
      <button type="button" className="btn-secondary mt-4" onClick={() => setRefresh(n => n + 1)}>Újrapróbálás</button>
    </div>
  );
  const loading = <p role="status" className="text-center py-12">Feladatok betöltése…</p>;
  if (!user) return error ? retry : loading;

  const tasks = grouped[filter];
  const filtered = Boolean(assignee || search);
  return (
    <AppShell authenticatedUser={user} title="Vezetői nézet" backTo="/" maxWidth="lg"
      actions={
        <nav aria-label="Kapcsolódó oldalak" className="flex flex-wrap gap-x-4 text-xs sm:text-sm font-semibold text-medical-primary">
          <Link href="/tasks" className="flex items-center hover:underline">Feladataim</Link>
          <Link href="/tasks/overview/data-completeness" className="flex items-center hover:underline">Adathiány</Link>
          <Link href="/tasks/overview/delegalt-betegek" className="flex items-center hover:underline">Delegált betegek</Link>
        </nav>
      }>
      {error ? retry : !data ? loading : (
        <>
          <div className="grid grid-cols-5 gap-0.5 rounded-xl bg-slate-200/70 p-1 dark:bg-gray-800"
            role="group" aria-label="Feladatok állapota és határideje">
            {filters.map(({ id, label, description }) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
                aria-label={`${label}, ${grouped[id].length} ${description}`}
                className={`min-w-0 rounded-lg py-2 text-xs sm:text-sm font-semibold ${filter === id
                  ? 'bg-white shadow-sm text-teal-800 dark:bg-gray-700 dark:text-teal-200'
                  : 'text-slate-600 hover:bg-white/50 dark:text-gray-300 dark:hover:bg-gray-700/50'}`}>
                <span className={`block text-lg sm:text-xl tabular-nums ${id === 'overdue' && grouped.overdue.length ? 'text-red-700 dark:text-red-300' : ''}`}>
                  {grouped[id].length}
                </span>
                {label}
              </button>
            ))}
          </div>
          <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <label className="relative min-w-0">
              <Search size={17} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 dark:text-gray-400" />
              <input type="search" aria-label="Feladat, beteg vagy felelős keresése" placeholder="Feladat, beteg vagy felelős"
                className="form-input min-w-0 pl-9 pr-2 shadow-none" value={search} onChange={e => setSearch(e.target.value)} />
            </label>
            <select className="form-input min-w-0 px-3 shadow-none" aria-label="Szűrés felelős szerint"
              value={assignee} onChange={e => setAssignee(e.target.value)}>
              <option value="">Minden felelős</option>
              {assignees.map(([id, person]) => (
                <option key={id} value={id}>
                  {person.name} · {person.count} {filter === 'open' ? 'nyitott' : 'feladat'}
                  {person.overdue && filter !== 'overdue' ? `, ${person.overdue} lejárt` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-center gap-2 py-1 text-sm">
            <h2 aria-live="polite" className="mr-auto font-semibold">
              {tasks.length} {filters.find(item => item.id === filter)?.description}
            </h2>
            {filtered && (
              <button type="button" className="min-h-11 shrink-0 font-medium text-medical-primary" onClick={() => { setSearch(''); setAssignee(''); }}>
                Szűrés törlése
              </button>
            )}
            <button type="button" aria-label="Feladatok frissítése" onClick={() => setRefresh(n => n + 1)}
              className="mobile-touch-target grid place-items-center rounded-lg text-medical-primary hover:bg-teal-50 dark:hover:bg-gray-800">
              <RefreshCw size={17} aria-hidden />
            </button>
          </div>
          {tasks.length ? (
            <TaskResults key={JSON.stringify([filter, assignee, search])} tasks={tasks} now={data.now} />
          ) : (
            <EmptyState icon={ClipboardList} title={filtered ? 'Nincs a szűrésnek megfelelő feladat.' : 'Ebben a nézetben nincs feladat.'} />
          )}
        </>
      )}
    </AppShell>
  );
}
