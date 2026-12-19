'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import { format, startOfMonth, endOfMonth, addMonths, subMonths, addWeeks, subWeeks, addDays, subDays, startOfWeek, endOfWeek, eachDayOfInterval } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarBooking } from './treatment-flow/CalendarBooking';
import { NotificationNotice, type NotificationNoticeData } from './appointments/NotificationNotice';
import { CalendarPlus, ChevronLeft, ChevronRight, CalendarDays, CalendarRange, RefreshCw, Search, X } from 'lucide-react';
import { MonthView } from './MonthView';
import { WeekView } from './WeekView';
import { DayView } from './DayView';
import { CalendarFilters } from './CalendarFilters';

import { clinicToday, calendarStatuses, type CalendarAppointment as Appointment, type CalendarSlot } from '@/lib/calendar-view';
import { CalendarEvent, CalendarOpening } from './CalendarEvent';
import type { VirtualAppointmentItem } from './VirtualCalendarChip';
import './treatment-flow/clinic.css';

type ViewType = 'month' | 'week' | 'day';

interface CalendarViewProps {
  canManageSlots?: boolean;
  canPlan?: boolean;
  canSelectPatients?: boolean;
  onAppointmentClick?: (appointment: Appointment) => void;
}

export function CalendarView({ onAppointmentClick, canManageSlots = false, canPlan = true, canSelectPatients = canPlan }: CalendarViewProps) {
  const [booking, setBooking] = useState(false);
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  const [ready, setReady] = useState(false);
  const [missing, setMissing] = useState(false);
  const requested = useRef<string | null>(null);
  const onSelect = useRef(onAppointmentClick);
  onSelect.current = onAppointmentClick;
  const [currentDate, setCurrentDate] = useState(clinicToday);
  const [viewType, setViewType] = useState<ViewType>('week');
  const [appointmentCount, setAppointmentCount] = useState(0);
  const [appointmentsByDate, setAppointmentsByDate] = useState<Record<string, Appointment[]>>({});
  const [slots, setSlots] = useState<Record<string, CalendarSlot[]>>({});
  const [openings, setOpenings] = useState(false);
  const [query, setQuery] = useState('');
  const [virtualAppointmentsByDate, setVirtualAppointmentsByDate] = useState<Record<string, VirtualAppointmentItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dentists, setDentists] = useState<Array<{ email: string; name: string | null }>>([]);
  const [selectedDentist, setSelectedDentist] = useState<string | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<string | null>(null);
  const [includeVirtual, setIncludeVirtual] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    const date = params.get('date') || '';
    const candidate = new Date(date + 'T12:00:00');
    setCurrentDate(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(candidate.getTime()) ? candidate : clinicToday());
    setViewType(view === 'month' || view === 'week' || view === 'day' ? view : window.matchMedia?.('(max-width: 767px)').matches ? 'day' : 'week');
    setSelectedDentist(params.get('doctor') || null);
    setSelectedStatus(params.get('status') || null);
    setIncludeVirtual(canPlan && params.get('virtual') === '1');
    requested.current = params.get('appointmentId');
    setReady(true);
  }, [canPlan]);

  useEffect(() => {
    if (!ready) return;
    const url = new URL(window.location.href);
    const state = { date: format(currentDate, 'yyyy-MM-dd'), view: viewType, doctor: selectedDentist, status: selectedStatus, virtual: includeVirtual ? '1' : null };
    Object.entries(state).forEach(([key, value]) => value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
    if (!requested.current) url.searchParams.delete('appointmentId');
    window.history.replaceState(window.history.state, '', url);
  }, [ready, currentDate, viewType, selectedDentist, selectedStatus, includeVirtual]);

  // Calculate date range based on view type
  const dateRange = useMemo(() => {
    let start: Date;
    let end: Date;

    switch (viewType) {
      case 'month':
        start = startOfMonth(currentDate);
        end = endOfMonth(currentDate);
        // Add buffer for week view
        start = startOfWeek(start, { weekStartsOn: 1 });
        end = endOfWeek(end, { weekStartsOn: 1 });
        break;
      case 'week':
        start = startOfWeek(currentDate, { weekStartsOn: 1 });
        end = endOfWeek(currentDate, { weekStartsOn: 1 });
        break;
      case 'day':
        start = new Date(currentDate);
        start.setHours(0, 0, 0, 0);
        end = new Date(currentDate);
        end.setHours(23, 59, 59, 999);
        break;
    }

    return { start, end };
  }, [currentDate, viewType]);

  // Fetch appointments
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const fetchAppointments = async () => {
      setMissing(false);
      setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams({
          startDate: format(dateRange.start, 'yyyy-MM-dd'),
          endDate: format(addDays(dateRange.end, 1), 'yyyy-MM-dd'),
          includeAvailableSlots: String(canManageSlots),
        });

        if (selectedDentist) {
          params.append('dentistEmail', selectedDentist);
        }

        if (selectedStatus) {
          params.append('status', selectedStatus);
        }

        if (includeVirtual && canPlan) {
          params.append('includeVirtual', 'true');
        }

        const response = await fetch(`/api/appointments/calendar?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error('Nem sikerült betölteni az időpontokat');
        }

        const data = await response.json();
        if (controller.signal.aborted) return;
        if (requested.current) {
          const selected = (data.appointments || []).find((a: Appointment) => a.id === requested.current);
          if (selected) onSelect.current?.(selected);
          else setMissing(true);
          requested.current = null;
        }
        setAppointmentCount((data.appointments ?? []).length);
        setAppointmentsByDate(data.appointmentsByDate || {});
        setSlots(data.slotsByDate || {});
        setVirtualAppointmentsByDate(data.virtualAppointmentsByDate || {});
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Hiba történt');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchAppointments();
    return () => controller.abort();
  }, [ready, dateRange.start, dateRange.end, selectedDentist, selectedStatus, includeVirtual, canManageSlots, canPlan]);

  // Orvosok listája (fogpótlástanász + sebész is), hogy mindenki láthassa a naptárt és szűrhessen orvosra
  useEffect(() => {
    const fetchDentists = async () => {
      try {
        const response = await fetch('/api/users/doctors', {
          credentials: 'include', cache: 'no-store',
        });
        if (response.ok) {
          const data = await response.json();
          const dentistList = (data.doctors || []).map((d: { email: string; name: string | null }) => ({
            email: d.email,
            name: d.name || d.email || null,
          }));
          setDentists(dentistList);
        }
      } catch (err) {
        console.error('Error fetching dentists:', err);
      }
    };

    fetchDentists();
  }, []);

  const navigateDate = (direction: 'prev' | 'next') => {
    setCurrentDate((prev) => {
      switch (viewType) {
        case 'month':
          return direction === 'next' ? addMonths(prev, 1) : subMonths(prev, 1);
        case 'week':
          return direction === 'next' ? addWeeks(prev, 1) : subWeeks(prev, 1);
        case 'day':
          return direction === 'next' ? addDays(prev, 1) : subDays(prev, 1);
      }
    });
  };

  const goToToday = () => {
    setCurrentDate(clinicToday());
  };

  // Tapping a day (esp. on mobile, where month cells only show a count) opens that
  // day in the detailed day view.
  const handleDateClick = (date: Date) => {
    setCurrentDate(date);
    setViewType('day');
  };

  const getDateLabel = () => {
    switch (viewType) {
      case 'month':
        return format(currentDate, 'yyyy. MMMM', { locale: hu });
      case 'week':
        const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 });
        const weekEnd = endOfWeek(currentDate, { weekStartsOn: 1 });
        return `${format(weekStart, 'MMM d.', { locale: hu })} - ${format(weekEnd, 'MMM d., yyyy', { locale: hu })}`;
      case 'day':
        return format(currentDate, 'yyyy. MMMM d.', { locale: hu });
    }
  };

  const days = eachDayOfInterval(dateRange);
  const slotCount = Object.values(slots).reduce((sum, items) => sum + items.length, 0);
  const showOpenings = canManageSlots && openings;
  const search = query.trim().toLocaleLowerCase('hu-HU');
  const matches = (entry: Appointment | CalendarSlot) => !search ||
    ['patientName' in entry ? entry.patientName : '', entry.dentistName, entry.dentistEmail, entry.teremszam]
      .some(value => value?.toLocaleLowerCase('hu-HU').includes(search));
  const groups = days.map(day => {
    const key = format(day, 'yyyy-MM-dd');
    return { day, key, visits: (appointmentsByDate[key] ?? []).filter(matches), free: (slots[key] ?? []).filter(matches) };
  }).filter(group => showOpenings ? group.free.length : group.visits.length);
  const common = {
    currentDate, appointmentsByDate, onAppointmentClick,
    includeVirtual: includeVirtual && canPlan,
    virtualAppointmentsByDate: includeVirtual && canPlan ? virtualAppointmentsByDate : {},
    slotsByDate: showOpenings ? slots : {},
  };
  const views = { month: 'Hónap', week: 'Hét', day: 'Nap' } as const;

  return <section className="cf-workspace" aria-label="Rendelési naptár">
    <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />
    {canSelectPatients && booking && <CalendarBooking onClose={() => setBooking(false)}
      onSaved={result => { setBooking(false); setNotice(result); setCurrentDate(d => new Date(d)); }} />}
    <div className="cf-module cf-toolbar">
      {canSelectPatients && <button className="cf-control cf-primary" type="button" onClick={() => setBooking(true)}>
        <CalendarPlus />Új időpont
      </button>}
      <div className="cf-group">
        <button type="button" className="cf-control" onClick={goToToday}>Ma</button>
        <button type="button" className="cf-control" aria-label="Előző" onClick={() => navigateDate('prev')}><ChevronLeft /></button>
        <button type="button" className="cf-control" aria-label="Következő" onClick={() => navigateDate('next')}><ChevronRight /></button>
        <h2>{getDateLabel()}</h2>
      </div>
      <div className="cf-group">
        <div className="cf-switch">
          {(Object.keys(views) as ViewType[]).map(view =>
            <button type="button" key={view} aria-pressed={viewType === view} onClick={() => setViewType(view)}>{views[view]}</button>)}
        </div>
        {canPlan && <label className="cf-check">
          <input type="checkbox" checked={includeVirtual} onChange={event => setIncludeVirtual(event.target.checked)} />
          Foglalásra váró vizitek
        </label>}
        <CalendarFilters dentists={dentists} selectedDentist={selectedDentist} selectedStatus={selectedStatus}
          onDentistChange={setSelectedDentist} onStatusChange={setSelectedStatus}
          onClear={() => { setSelectedDentist(null); setSelectedStatus(null); }} />
        <button type="button" className="cf-control" aria-label="Frissítés" onClick={() => setCurrentDate(d => new Date(d))}>
          <RefreshCw />
        </button>
      </div>
      {(selectedStatus || selectedDentist) && <div className="cf-options">
        {selectedDentist && <button type="button" onClick={() => setSelectedDentist(null)} className="cf-badge">
          {dentists.find(d => d.email === selectedDentist)?.name || selectedDentist} <X size={14} />
        </button>}
        {selectedStatus && <button type="button" onClick={() => setSelectedStatus(null)} className="cf-badge">
          {calendarStatuses.find(s => s.key === selectedStatus)?.label} <X size={14} />
        </button>}
      </div>}
    </div>

    {missing && <p role="status">A hivatkozott időpont ebben a nézetben nem található.</p>}
    {error && <div role="alert" className="cf-module cf-empty">
      {error} <button type="button" className="underline" onClick={() => setCurrentDate(d => new Date(d))}>Újrapróbálás</button>
    </div>}
    {loading && <div role="status" className="cf-module cf-empty">Időpontok betöltése…</div>}
    {!loading && !error && <div className="cf-calendar">
      <div className="cf-module cf-board">
        <div className="cf-head">
          <span className="cf-symbol"><CalendarDays /></span>
          <div className="flex-1">
            <h3>{viewType === 'day' ? 'Napi' : viewType === 'week' ? 'Heti' : 'Havi'} beosztás</h3>
            <p>{appointmentCount} időpont{canManageSlots && ' · ' + slotCount + ' szabad idősáv'}</p>
          </div>
          <input aria-label="Ugrás dátumra" type="date" className="cf-control" value={format(currentDate, 'yyyy-MM-dd')}
            onChange={event => {
              const value = event.currentTarget.value;
              if (value) setCurrentDate(new Date(value + 'T12:00:00'));
            }} />
        </div>
        {viewType === 'month' && <MonthView {...common} onDateClick={handleDateClick} />}
        {viewType === 'week' && <WeekView {...common} onDateClick={handleDateClick} />}
        {viewType === 'day' && <DayView {...common} />}
        <div className="cf-legend">
          {calendarStatuses.map(item => <span key={item.key}><i className={item.borderColor} />{item.label}</span>)}
        </div>
      </div>
      <aside className="cf-module cf-agenda" aria-label="Időpontlista">
        <div className="cf-head">
          <span className="cf-symbol"><CalendarRange /></span>
          <div className="flex-1">
            <h3>Időpontlista</h3>
            <p>{getDateLabel()}</p>
          </div>
        </div>
        {canManageSlots && <div className="cf-switch">
          <button type="button" aria-pressed={!openings} onClick={() => setOpenings(false)}>Vizitek · {appointmentCount}</button>
          <button type="button" aria-pressed={openings} onClick={() => setOpenings(true)}>Szabad · {slotCount}</button>
        </div>}
        <label className="cf-search"><Search size={16} /><input type="search" aria-label="Keresés a listában"
          value={query} onChange={event => setQuery(event.target.value)} placeholder={showOpenings ? 'Orvos, terem' : 'Beteg, orvos, terem'} /></label>
        <div className="cf-list">
          {groups.map(group => <section key={group.key}>
            <button type="button" className="cf-day" onClick={() => handleDateClick(group.day)}>
              {format(group.day, 'MMM d. · EEEE', { locale: hu })}<ChevronRight size={14} />
            </button>
            {showOpenings ? group.free.map(slot => <CalendarOpening key={slot.id} slot={slot} />)
              : group.visits.map(visit => <CalendarEvent compact key={visit.id} appointment={visit} onClick={() => onAppointmentClick?.(visit)} />)}
          </section>)}
          {!groups.length && <p className="cf-empty">{search ? 'Nincs találat.' : showOpenings ? 'Nincs szabad idősáv.' : 'Nincs vizit ebben az időszakban.'}</p>}
        </div>
        {showOpenings && <Link className="cf-control cf-primary" href="/time-slots">Időablakok tervezése</Link>}
      </aside>
    </div>}
  </section>;
}
