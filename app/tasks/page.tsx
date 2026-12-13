'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { AlertCircle, CalendarDays, CheckCircle2, ClipboardList, ListFilter, Plus, RefreshCw, Search, UsersRound, X } from 'lucide-react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { AppShell } from '@/components/layout/AppShell';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { QuickTaskForm } from '@/components/QuickTaskForm';
import { PersonalTaskRow } from '@/components/staff/PersonalTaskRow';
import { groupTasks, taskGroups, taskTypes, type PersonalTask } from '@/lib/task-list';

const typeKey = 'tasks-type-filter';
const notify = () => window.dispatchEvent(new Event('staff-tasks-changed'));
const action = 'min-h-11 inline-flex items-center gap-1.5 justify-center rounded-lg px-3 text-sm font-semibold';
const secondary = action + ' bg-white dark:bg-gray-900 border border-slate-300 dark:border-gray-700 hover:bg-slate-50 dark:hover:bg-gray-800';
const sectionIcons = { late: AlertCircle, today: CalendarDays, future: CalendarDays, undated: ClipboardList, done: CheckCircle2 };

export default function StaffTasksPage() {
  return <Suspense fallback={<p className="p-6">Feladatok betöltése…</p>}><StaffTasksContent /></Suspense>;
}

function StaffTasksContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const ids = searchParams.getAll('taskId');
  const target = ids.length > 1 ? '' : ids[0] ?? null;
  const requestedType = searchParams.get('type');
  const [user, setUser] = useState<AuthUser>();
  const [done, setDone] = useState(false);
  const [tasks, setTasks] = useState<PersonalTask[]>();
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [open, setOpen] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [filters, setFilters] = useState(false);
  const [notice, setNotice] = useState('');
  const [newTask, setNewTask] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState(0);
  const reload = () => setVersion(v => v + 1);

  useEffect(() => {
    let active = true;
    void getCurrentUser().then(auth => {
      if (!active) return;
      if (!auth) router.replace('/login');
      else setUser(auth);
    });
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30000);
    window.addEventListener('focus', tick);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [router]);

  useEffect(() => {
    // A harang és a Mai nap egy konkrét feladatot nyit meg, a mentett szűrőtől függetlenül.
    if (target !== null) {
      setTasks(undefined);
      setLoading(true);
      setDone(false);
      setSearch('');
      setFilters(false);
      setNewTask(false);
      setOpen(target);
      setType('');
      return;
    }
    let initial = requestedType;
    if (!initial) {
      try { initial = localStorage.getItem(typeKey); } catch {}
    }
    setType(initial && Object.prototype.hasOwnProperty.call(taskTypes, initial) ? initial : '');
  }, [target, requestedType]);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setFailed(false);
    async function load() {
      try {
        const res = await fetch('/api/user-tasks' + (done ? '?status=done' : ''), {
          credentials: 'include', cache: 'no-store', signal,
        });
        if (signal.aborted) return;
        if (res.status === 403) setTasks(undefined);
        if (res.status === 401) {
          setTasks(undefined);
          router.replace('/login');
          return;
        }
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!Array.isArray(data.tasks)) throw new Error();
        if (!signal.aborted) {
          setTasks(data.tasks);
          setNow(Date.now());
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [user, done, target, version, router]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (newTask) form.current?.querySelector('input')?.focus();
  }, [newTask]);

  const onViewed = useCallback((id: string) => {
    setTasks(list => list?.map(t => t.id === id ? { ...t, viewedAt: new Date().toISOString() } : t));
    notify();
  }, []);

  function changeType(value: string) {
    setType(value);
    try {
      if (value) localStorage.setItem(typeKey, value);
      else localStorage.removeItem(typeKey);
    } catch {}
    router.replace(value ? '/tasks?type=' + encodeURIComponent(value) : '/tasks', { scroll: false });
  }

  function clearSearch() {
    setSearch('');
    setFilters(false);
    if (type || target !== null) changeType('');
  }

  function changeView(next: boolean) {
    if (done === next) return;
    setDone(next);
    setTasks(undefined);
    setFailed(false);
    setLoading(true);
    setNotice('');
    setOpen(null);
    setSearch('');
    setFilters(false);
    if (target !== null) router.replace('/tasks', { scroll: false });
  }

  function onRemoved(id: string, message: string) {
    // A párhuzamos frissítés nem hozhatja vissza a már átadott vagy lezárt sort.
    if (loading) reload();
    setTasks(list => list?.filter(t => t.id !== id));
    setOpen(current => current === id ? null : current);
    if (target === id) router.replace('/tasks', { scroll: false });
    setNotice(message);
    notify();
  }

  const groups = useMemo(() => groupTasks(tasks ?? [], search, type, now), [tasks, search, type, now]);
  const filterActive = Boolean(type || search.trim());
  const linkedMissing = target !== null && open === target && !done && !loading && !failed && tasks && !tasks.some(t => t.id === target);
  const tab = (selected: boolean) => 'min-h-11 px-2.5 sm:px-4 text-sm rounded-lg font-semibold ' +
    (selected ? 'bg-white shadow-sm text-teal-900 dark:bg-gray-700 dark:text-white' : 'text-slate-600 dark:text-gray-300');

  return (
    <AppShell title="Feladataim" authenticatedUser={user} backTo="/" maxWidth="md">
      <div className="space-y-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="inline-flex p-1 rounded-xl bg-[#e4ebef] dark:bg-gray-800" role="group" aria-label="Feladat állapota">
            <button type="button" className={tab(!done)} aria-pressed={!done} onClick={() => changeView(false)}>Nyitott</button>
            <button type="button" className={tab(done)} aria-pressed={done} onClick={() => changeView(true)}>Lezárt</button>
          </div>
          <div className="flex items-center gap-2">
            {user?.role === 'admin' && <Link href="/tasks/overview" className="hidden sm:inline-flex items-center gap-1.5 px-2 min-h-11 text-sm font-semibold text-medical-primary hover:underline">
              <UsersRound size={17} />Vezetői nézet
            </Link>}
            <button type="button" aria-expanded={newTask} aria-controls="new-task" disabled={busy}
              className={newTask ? secondary : action + ' bg-medical-primary text-white hover:bg-teal-800'}
              onClick={() => { setNotice(''); setNewTask(v => !v); }}>
              {newTask ? <><X size={17} />Bezárás</> : <><Plus size={18} />Új feladat</>}
            </button>
          </div>
        </div>

        <div id="new-task" ref={form} hidden={!newTask} className="p-4 sm:p-5 rounded-xl border border-teal-300 dark:border-teal-800 bg-white dark:bg-gray-900">
          <QuickTaskForm onBusyChange={setBusy} onCreated={(task, delegated) => {
            setNewTask(false);
            setNotice(delegated ? 'Feladat elküldve.' : 'Feladat hozzáadva.');
            notify();
            if (delegated) return;
            // Ugyanúgy nyitjuk meg, mint a harangból. A korábbi szűrőt nem írjuk felül.
            router.replace('/tasks?taskId=' + encodeURIComponent(task.id), { scroll: false });
          }} />
        </div>

        <div className="flex gap-2">
          <label className="min-w-0 flex-1 relative">
            <Search size={17} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input type="search" autoComplete="off" className="rounded-lg w-full min-h-11 border border-slate-300 bg-white pl-9 pr-2 text-base sm:text-sm placeholder:text-slate-500 dark:bg-gray-900 dark:border-gray-700 dark:placeholder:text-gray-400"
              aria-label="Keresés feladat vagy beteg alapján" placeholder="Keresés…" value={search} onChange={e => setSearch(e.target.value)} />
          </label>
          <button type="button" aria-expanded={filters} aria-controls="task-type" aria-label="Szűrés típus szerint"
            onClick={() => setFilters(v => !v)} className={secondary + (filters || type ? ' text-teal-800 dark:text-teal-200 ring-1 ring-teal-600' : '')}>
            <ListFilter size={18} /><span className="hidden sm:inline">Típus</span>
          </button>
          {user?.role === 'admin' && <Link href="/tasks/overview" className={secondary + ' sm:hidden'} aria-label="Vezetői nézet" title="Vezetői nézet">
            <UsersRound size={17} />
          </Link>}
          <button type="button" className={secondary} aria-label="Lista frissítése" disabled={loading} onClick={reload}>
            <RefreshCw size={17} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div hidden={!filters} id="task-type">
          <select className="form-input min-h-11 w-full text-base" aria-label="Feladattípus" value={type} onChange={e => { changeType(e.target.value); setFilters(false); }}>
            <option value="">Minden típus</option>
            {Object.entries(taskTypes).filter(([id]) => id === type || tasks?.some(task => task.taskType === id)).map(([id, label]) =>
              <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        {type && <button className="min-h-11 flex items-center gap-2 rounded-lg text-sm px-3 bg-teal-100 text-teal-900 dark:bg-teal-950 dark:text-teal-100" type="button" onClick={() => changeType('')}>
          {taskTypes[type]} <X size={14} /><span className="sr-only">Szűrő törlése</span>
        </button>}
        <div role="status" className="empty:hidden text-sm font-medium text-teal-800 dark:text-teal-200">{notice}</div>
        {linkedMissing && <p role="status" className="text-sm text-slate-600 dark:text-gray-300">
          A hivatkozott feladat nincs a nyitott feladataid között.
        </p>}
        {(failed || (!tasks && loading)) && <RemoteDataState status={failed ? 'error' : 'loading'} onRetry={reload} label="A feladatlista">{null}</RemoteDataState>}
        {tasks && !failed && !loading && !groups.length && <div className="py-10 text-center rounded-xl bg-white dark:bg-gray-900">
          <CheckCircle2 size={26} className="mx-auto text-teal-700 dark:text-teal-300 mb-2" />
          <p className="font-medium">{filterActive ? 'Nincs találat.' : done ? 'Az elmúlt 30 napban nincs lezárt feladat.' : 'Nincs nyitott feladat.'}</p>
          {filterActive && <button type="button" className="min-h-11 font-medium text-sm text-medical-primary hover:underline" onClick={clearSearch}>Szűrés törlése</button>}
        </div>}

        {groups.map(({ key, rows }) => {
          const Icon = sectionIcons[key];
          return (
            <section key={key} aria-labelledby={'tasks-' + key} className="pt-1">
              <h2 id={'tasks-' + key} className={'flex items-center gap-2 text-sm font-bold mb-2 ' + (key === 'late' ? 'text-rose-700 dark:text-rose-300' : '')}>
                <Icon size={16} aria-hidden />{taskGroups[key]}
                <span className="text-xs tabular-nums font-semibold px-2 py-0.5 rounded-full bg-slate-200/75 dark:bg-gray-800">{rows.length}</span>
              </h2>
              <ul className="rounded-xl bg-white dark:bg-gray-900 border border-[#d5e0e5] dark:border-gray-800 divide-y divide-slate-200 dark:divide-gray-800 overflow-hidden">
                {rows.map(t => <PersonalTaskRow key={t.id} task={t} group={key} now={now}
                  expanded={open === t.id} onToggle={() => setOpen(current => current === t.id ? null : t.id)}
                  isAdmin={user?.role === 'admin'} highlighted={t.id === target}
                  onRemoved={onRemoved} onViewed={onViewed} />)}
              </ul>
            </section>
          );
        })}
      </div>
    </AppShell>
  );
}
