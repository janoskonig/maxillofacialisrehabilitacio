'use client';

import { CalendarBooking } from '@/components/treatment-flow/CalendarBooking';
import { NotificationNotice, type NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowRight, CalendarDays, CalendarPlus, Clock, RefreshCw, UserPlus } from 'lucide-react';
import { Dashboard } from '@/components/Dashboard';
import { ReferredPatientsPanel } from '@/components/staff/ReferredPatientsPanel';
import { RemoteDataState } from '@/components/ui/RemoteDataState';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { AppShell } from '@/components/layout/AppShell';
import { FlowAgenda } from '@/components/treatment-flow/FlowAgenda';
import type { TodaysAppointmentRow } from '@/lib/queries/todays-appointments';
import { appointmentChartHref, calendarVisitHref, clinicDay, nextVisit, visitLabel, visitTime } from '@/lib/appointment-navigation';

function Upcoming({ visit, now }: { visit: TodaysAppointmentRow; now: number }) {
  const { from, until, start } = visitTime(visit);
  return (
    <section className="rounded-xl border border-[#afdcd1] bg-[#dff2ed] dark:bg-teal-950 dark:border-teal-800 p-4 lg:p-5 [overflow-wrap:anywhere]">
      <h2 className="flex items-center gap-2 text-xs tracking-wider uppercase font-bold text-medical-primary">
        <Clock size={16} /> {start <= now ? 'Aktuális időpont' : 'Következő beteg'}
      </h2>
      <Link prefetch={false} href={appointmentChartHref(visit)} className="flex items-center min-h-11 text-xl font-bold hover:underline">{visit.patientName || 'Név nélküli beteg'}</Link>
      <Link prefetch={false} href={calendarVisitHref(visit)} className="group inline-flex flex-col justify-center font-semibold text-medical-primary tabular-nums min-h-11 -my-2">
        <PreviousAppointmentTime previousStartTime={visit.previousStartTime} startTime={visit.startTime} />
        <span className="group-hover:underline">{from}{until && ' – ' + until}{until && ' · ' + visit.durationMinutes + ' perc'}</span>
      </Link>
      <p className="text-sm mt-2">{visitLabel(visit)}</p>
      {(visit.teremszam || visit.dentistName) && <p className="text-sm text-slate-600 dark:text-slate-200">{[visit.dentistName, visit.teremszam && visit.teremszam + '. terem'].filter(Boolean).join(' · ')}</p>}
      <Link prefetch={false} href={appointmentChartHref(visit)} className="btn-primary flex items-center justify-center gap-2 mt-4">
        <ArrowRight size={17} /> Betegkarton megnyitása
      </Link>
    </section>
  );
}

export default function TodaysAppointmentsPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [dataStatus, setDataStatus] = useState<'loading' | 'error' | 'success'>('loading');
  const [appointments, setAppointments] = useState<TodaysAppointmentRow[]>([]);
  const [doctor, setDoctor] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState(false);
  const day = clinicDay(new Date(now));
  const loadedDay = useRef('');
  const request = useRef<AbortController>();

  useEffect(() => {
    getCurrentUser().then(u => u ? setUser(u) : router.replace('/login')).catch(() => router.replace('/login'));
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, 30000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
      request.current?.abort();
    };
  }, [router]);

  const fetchData = useCallback(async () => {
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    const changingDay = loadedDay.current !== day;
    if (changingDay) setDataStatus('loading');
    setPending(true);
    try {
      const res = await fetch('/api/appointments/today', { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (ctrl.signal.aborted) return;
      if (!Array.isArray(data.appointments)) throw new Error();
      loadedDay.current = day;
      setAppointments(data.appointments);
      if (changingDay) {
        let saved = '';
        try { saved = sessionStorage.getItem('today:' + user?.id + ':' + day) || ''; } catch {}
        setDoctor(data.appointments.some((a: TodaysAppointmentRow) => a.dentistEmail === saved) ? saved : '');
      } else {
        setDoctor(old => data.appointments.some((a: TodaysAppointmentRow) => a.dentistEmail === old) ? old : '');
      }
      setDataStatus('success');
      setStale(false);
    } catch {
      if (ctrl.signal.aborted) return;
      if (changingDay) setDataStatus('error');
      else setStale(true);
    } finally {
      if (!ctrl.signal.aborted) setPending(false);
    }
  }, [day, user?.id]);

  useEffect(() => {
    if (user && loadedDay.current !== day) void fetchData();
  }, [user, day, fetchData]);

  const doctors = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of appointments) if (a.dentistEmail) map.set(a.dentistEmail, a.dentistName || a.dentistEmail);
    return Array.from(map, ([email, name]) => ({ email, name })).sort((x, y) => x.name.localeCompare(y.name, 'hu'));
  }, [appointments]);
  const visible = useMemo(() => doctor ? appointments.filter(a => a.dentistEmail === doctor) : appointments, [doctor, appointments]);
  const [booking, setBooking] = useState(false);
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  if (!user) return <p className="p-6" role="status">Rendelés betöltése…</p>;

  const canAddPatient = user.role !== 'technikus';
  const canPlan = canAddPatient && !user.restrictedView;
  const canSelectPatients = canPlan && user.role !== 'beutalo_orvos';
  const next = stale || loadedDay.current !== day ? undefined : nextVisit(visible, now);
  const openCount = visible.filter(a => !a.appointmentStatus).length;
  const completed = visible.filter(a => a.appointmentStatus === 'completed').length;
  const missed = visible.filter(a => a.appointmentStatus === 'no_show').length;
  const date = new Date(now).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });
  return (
    <AppShell authenticatedUser={user} title="Mai nap" maxWidth="xl">
      <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />
      {canSelectPatients && booking && <CalendarBooking onClose={() => setBooking(false)}
        onSaved={result => { setBooking(false); setNotice(result); void fetchData(); }} />}
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <p aria-hidden className="hidden md:block text-3xl font-bold">Mai nap</p>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300">{date}</p>
        </div>
        <div className="flex items-center gap-2 min-w-0 w-full sm:w-auto">
          {doctors.length > 1 && <select aria-label="Szűrés orvosra" className="form-input min-w-0 max-w-full sm:max-w-[15rem] sm:!w-auto" value={doctor} onChange={e => {
            setDoctor(e.target.value);
            try { sessionStorage.setItem('today:' + user.id + ':' + day, e.target.value); } catch {}
          }}>
            <option value="">Összes orvos ({appointments.length})</option>
            {doctors.map(d => <option key={d.email} value={d.email}>{d.email === user.email ? 'Saját rendelés' : d.name} ({appointments.filter(a => a.dentistEmail === d.email).length})</option>)}
          </select>}
          <Link className="btn-secondary hidden md:flex items-center gap-2 whitespace-nowrap" href={`/calendar?view=day&date=${day}`}><CalendarDays size={17} />Naptár</Link>
          {canSelectPatients && <button type="button" className="btn-primary flex items-center justify-center gap-2 shrink-0" aria-label="Új időpont" onClick={() => setBooking(true)}>
            <CalendarPlus size={18}/><span className="hidden xl:inline">Új időpont</span>
          </button>}
          {canAddPatient && <Link className="btn-secondary flex shrink-0 items-center justify-center px-3 gap-2" aria-label="Új beteg" href="/patients/new"><UserPlus size={18}/><span className={doctors.length > 1 ? 'hidden xl:inline' : ''}>Új beteg</span></Link>}
          <button type="button" disabled={pending} aria-label="Mai időpontok frissítése" onClick={fetchData} className="btn-secondary mobile-touch-target grid place-items-center px-2"><RefreshCw size={17} className={pending ? 'animate-spin' : ''} /></button>
        </div>
      </div>
      {user.role === 'beutalo_orvos' && <div className="mb-4"><ReferredPatientsPanel /></div>}
      {stale && <p role="alert" className="p-3 mb-3 rounded-xl bg-amber-100 text-amber-950">A frissítés sikertelen, a lista elavult lehet. <button className="min-h-11 underline" onClick={fetchData}>Újrapróbálás</button></p>}
      <div className="grid gap-4 lg:gap-5 items-start lg:grid-cols-[minmax(0,1fr)_minmax(275px,34%)]">
        {dataStatus === 'success' && next && <div className="lg:col-start-2 lg:row-start-1"><Upcoming visit={next} now={now} /></div>}
        <section aria-label="Mai időpontok" className="card !p-0 min-w-0 lg:col-start-1 lg:row-start-1 lg:row-span-3">
          <div className="px-3 sm:px-5 py-4 flex justify-between items-center border-b border-slate-200 dark:border-gray-700">
            <h2 className="font-bold text-lg">Mai időpontok</h2>
            {dataStatus === 'success' && <span className="text-sm text-slate-600 dark:text-slate-300">{visible.length} időpont</span>}
          </div>
          <div className={dataStatus === 'success' ? '' : 'px-4'}>
            <RemoteDataState status={dataStatus} label="A mai időpontok" onRetry={fetchData}>
              <FlowAgenda appointments={visible} now={now} clinical={canPlan} />
              {visible.length > 0 && <p className="py-4 px-3 sm:px-5 text-sm text-slate-600 dark:text-slate-300 border-t dark:border-gray-700">{completed} ellátva · {openCount} nyitott · {missed} nem jelent meg</p>}
            </RemoteDataState>
          </div>
        </section>
        <div className="card !p-4 lg:col-start-2"><Dashboard userRole={user.role} showAppointments={false} /></div>
      </div>
    </AppShell>
  );
}
