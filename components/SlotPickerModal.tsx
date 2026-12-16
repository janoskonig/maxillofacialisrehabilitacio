'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { X, Calendar, Users, Plus, CalendarClock, AlertTriangle } from 'lucide-react';
import { useModalA11y } from '@/hooks/useModalA11y';
import { dateLabel, dateRange, dayKey, slotSearchDates, time } from './visit-plan/planner/model';
import { appointmentInstant } from './visit-plan/planner/outcome';

interface Doctor {
  id: string;
  email: string;
  name: string;
  intezmeny?: string | null;
}

interface Slot {
  id: string;
  startTime: string;
  durationMinutes?: number;
  slotPurpose?: string | null;
  dentistEmail?: string;
  dentistName?: string | null;
  dentistUserId?: string;
}

// Keep the usual 09:00 default when possible. For an earlier visit today,
// suggest the next quarter hour without rounding a time the user entered.
function suggestedTime(day: string, previousEnd: number) {
  const earliest = Math.max(Date.now() + 1, previousEnd);
  const quarter = 15 * 60_000;
  const rounded = new Date(Math.ceil(earliest / quarter) * quarter).toISOString();
  const firstDay = dayKey(rounded);
  if (firstDay > day) return '';
  if (firstDay < day) return '09:00';
  const clock = time(rounded);
  return clock > '09:00' ? clock : '09:00';
}

export interface SlotPickerModalProps {
  open: boolean;
  onClose: () => void;
  pool: 'work' | 'consult' | 'control';
  durationMinutes: number;
  windowStart: Date;
  windowEnd: Date;
  /** End of the last booked preceding visit, in milliseconds since epoch. */
  previousEnd?: number;
  /** In manual mode the suggested window is advisory in both directions. */
  useNearestFreeSlots?: boolean;
  providerId?: string;
  patientId: string;
  episodeId?: string | null;
  patientName?: string;
  /**
   * Reschedule mode: ISO timestamp of the currently-booked appointment.
   * When set, the modal title and a banner indicate that picking a new slot
   * will MOVE the existing booking (the backend cancels the old appointment
   * for the same step in the same transaction). Pass nothing for plain
   * "Foglalás" (new booking).
   */
  rescheduleFromIso?: string | null;
  /**
   * Migration 029 / PR 3: amikor a SlotPickert sikertelen-jelölés UTÁN nyitjuk
   * (ismétlés-foglalás), ezzel adjuk át az előző próba kontextusát. A modal
   * fejléce „N. próba foglalása", és egy narancs banner megjeleníti az előző
   * sikertelenség indokát — segít az orvosnak, hogy gyorsan eldöntse, mit
   * másoljon ki / módosítson a következő foglalásnál (orvos, idő, anyag).
   */
  retryContext?: {
    nextAttemptNumber: number;
    previousAttemptNumber: number;
    previousFailedReason?: string | null;
    previousAtISO?: string | null;
    stepLabel?: string | null;
  } | null;
  onSelectSlot: (slotId: string) => void | Promise<void>;
}

export function SlotPickerModal({
  open,
  onClose,
  pool,
  durationMinutes,
  windowStart,
  windowEnd,
  previousEnd = 0,
  useNearestFreeSlots = true,
  providerId,
  patientId,
  episodeId,
  patientName,
  rescheduleFromIso,
  retryContext,
  onSelectSlot,
}: SlotPickerModalProps) {
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loading, setLoading] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const slotsRef = useRef<HTMLDivElement>(null);
  const [weeklyDemand, setWeeklyDemand] = useState<Map<string, number>>(new Map());
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string | undefined>(undefined);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [requestedDay, setRequestedDay] = useState<string>();
  const [enteredTime, setEnteredTime] = useState<string>();
  const [createProviderId, setCreateProviderId] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const startDay = dayKey(windowStart.toISOString());
  const endDay = dayKey(windowEnd.toISOString());
  const dates = slotSearchDates(startDay, previousEnd, requestedDay);
  const minDay = useNearestFreeSlots ? dates.min : dates.planned;
  const selectedDay = requestedDay ?? dates.planned;
  const createTime = useMemo(
    () => enteredTime ?? suggestedTime(selectedDay, previousEnd),
    [enteredTime, selectedDay, previousEnd]
  );
  const from = useNearestFreeSlots ? dates.from : windowStart.toISOString();
  const until = useNearestFreeSlots ? undefined : windowEnd.toISOString();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    if (slotsRef.current) slotsRef.current.scrollTop = 0;
    setLoading(true);
    setSlotError(null);
    const params = new URLSearchParams({
      pool,
      durationMinutes: String(durationMinutes),
      windowStart: from,
      limit: '50',
    });
    if (until) params.set('windowEnd', until);
    else params.set('nearestFree', '1');
    const effectiveProviderId = providerId ?? selectedProviderId;
    if (effectiveProviderId) params.set('providerId', effectiveProviderId);
    fetch(`/api/worklists/slots-for-booking?${params}`, { credentials: 'include', signal })
      .then(async (res) => {
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) {
          setSlotError(data.error ?? 'Hiba történt');
          setSlots([]);
          return;
        }
        setSlots(data.slots ?? []);
      })
      .catch(() => {
        if (signal.aborted) return;
        setSlotError('Hálózati hiba');
        setSlots([]);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, pool, durationMinutes, from, until, providerId, selectedProviderId]);

  useEffect(() => {
    if (open) {
      setSelectedProviderId(undefined);
      setRequestedDay(undefined);
      setEnteredTime(undefined);
      setShowCreateForm(false);
      setCreateError(null);
      setCreateProviderId(providerId ?? '');
    }
  }, [open, patientId, episodeId, providerId, startDay]);

  useEffect(() => {
    if (open && doctors.length > 0 && !createProviderId) setCreateProviderId(doctors[0].id);
  }, [open, doctors, createProviderId]);

  useEffect(() => {
    if (!open) return;
    fetch('/api/users/doctors?forSlotPicker=1', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        setDoctors(data.doctors ?? []);
      })
      .catch(() => {});
  }, [open]);

  // Fetch intent density for week labels
  useEffect(() => {
    if (!open) return;
    fetch(`/api/capacity-forecast?pool=${pool}&weeks=12`, { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        const map = new Map<string, number>();
        for (const w of data.weeks ?? []) {
          const ws = new Date(w.weekStart);
          const key = `${ws.getFullYear()}-W${String(getISOWeek(ws)).padStart(2, '0')}`;
          map.set(key, (w.softDemand ?? 0) + (w.aftercareDemand ?? 0));
        }
        setWeeklyDemand(map);
      })
      .catch(() => {});
  }, [open, pool]);

  const handleSelectSlot = async (slotId: string) => {
    if (posting) return;
    setSelectedSlotId(slotId);
    setPosting(true);
    setSlotError(null);
    try {
      await onSelectSlot(slotId);
      onClose();
    } catch (e) {
      setSlotError(e instanceof Error ? e.message : 'Hiba történt');
      setSelectedSlotId(null);
    } finally {
      setPosting(false);
    }
  };

  const handleCreateAndBook = async () => {
    if (!selectedDay || !createTime || !createProviderId || creating || posting) return;
    const startTime = appointmentInstant(selectedDay, createTime);
    if (!startTime) {
      setCreateError('Érvénytelen vagy nem egyértelmű időpont. Válassz másik időt.');
      return;
    }
    const start = Date.parse(startTime);
    if (start <= Date.now()) {
      setCreateError('Csak jövőbeli időpont adható meg.');
      return;
    }
    if (start < previousEnd) {
      const end = new Date(previousEnd).toISOString();
      setCreateError(`Az időpont legkorábban az előző foglalás végén kezdődhet (${dateLabel(end)} ${time(end)}).`);
      return;
    }
    if (!useNearestFreeSlots && selectedDay < startDay) {
      setCreateError('Válassz dátumot a megadott időszak kezdetétől.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch('/api/time-slots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          startTime,
          userId: createProviderId,
          slotPurpose: pool,
          durationMinutes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCreateError(data.error ?? 'Hiba történt');
        return;
      }
      const newSlotId = data.timeSlot?.id;
      if (!newSlotId) {
        setCreateError('Hiba: nincs slot id a válaszban');
        return;
      }
      await handleSelectSlot(newSlotId);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Hálózati hiba');
    } finally {
      setCreating(false);
    }
  };

  function getISOWeek(d: Date): number {
    const date = new Date(d.valueOf());
    date.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
    const week1 = new Date(date.getFullYear(), 0, 4);
    return 1 + Math.round(((date.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7);
  }

  function getDemandForDay(dayStr: string): number {
    const d = new Date(dayStr);
    const key = `${d.getFullYear()}-W${String(getISOWeek(d)).padStart(2, '0')}`;
    return weeklyDemand.get(key) ?? 0;
  }

  const groupedByDay = slots.reduce<Record<string, Slot[]>>((acc, slot) => {
    const d = dayKey(slot.startTime);
    if (!acc[d]) acc[d] = [];
    acc[d].push(slot);
    return acc;
  }, {});
  const dayKeys = Object.keys(groupedByDay).sort();

  const modalRef = useModalA11y({ active: open, onClose });

  if (!open) return null;

  const changeDay = (day: string) => {
    setRequestedDay(day);
    setCreateError(null);
  };
  const dateShortcuts = useNearestFreeSlots && (
    <>
      {selectedDay > minDay && (
        <button type="button" className="text-xs font-medium text-medical-primary dark:text-medical-primary-lighter hover:underline"
          onClick={() => changeDay(minDay)}>
          Legkorábbi időpont
        </button>
      )}
      {selectedDay !== dates.planned && (
        <button type="button" className="text-xs font-medium text-medical-primary dark:text-medical-primary-lighter hover:underline"
          onClick={() => changeDay(dates.planned)}>
          Ajánlott dátum
        </button>
      )}
    </>
  );

  const rescheduleFromLabel = rescheduleFromIso
    ? new Date(rescheduleFromIso).toLocaleString('hu-HU', {
        timeZone: 'Europe/Budapest',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  const previousAttemptLabel = retryContext?.previousAtISO
    ? new Date(retryContext.previousAtISO).toLocaleString('hu-HU', {
        timeZone: 'Europe/Budapest',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : null;

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" role="dialog" aria-modal="true" aria-labelledby="slot-picker-title">
      <div
        ref={modalRef}
        tabIndex={-1}
        className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-2xl w-full mx-4 max-h-[90vh] overflow-hidden flex flex-col outline-none"
      >
        <div className="flex items-center justify-between p-4 border-b">
          <h2 id="slot-picker-title" className="text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            {retryContext && <AlertTriangle className="w-5 h-5 text-orange-600 dark:text-orange-300" aria-hidden="true" />}
            {!retryContext && rescheduleFromIso && (
              <CalendarClock className="w-5 h-5 text-amber-600 dark:text-amber-300" aria-hidden="true" />
            )}
            {retryContext
              ? `${retryContext.nextAttemptNumber}. próba foglalása`
              : rescheduleFromIso
                ? 'Időpont áthelyezés'
                : 'Időpont választás'}
            {patientName ? ` – ${patientName}` : ''}
          </h2>
          <button onClick={onClose} className="text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 p-1" aria-label="Bezárás">
            <X className="w-5 h-5" />
          </button>
        </div>

        {retryContext && (
          <div className="px-4 py-2 border-b bg-orange-50 dark:bg-orange-950/40 text-sm text-orange-900 dark:text-orange-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0 text-orange-700 dark:text-orange-300" aria-hidden="true" />
            <div className="min-w-0">
              <div className="font-medium">
                {retryContext.previousAttemptNumber}. próba sikertelen volt
                {retryContext.stepLabel && ` — ${retryContext.stepLabel}`}
              </div>
              {retryContext.previousFailedReason && (
                <div className="text-xs text-orange-800/90 italic mt-0.5">
                  „{retryContext.previousFailedReason}"
                </div>
              )}
              {previousAttemptLabel && (
                <div className="text-xs text-orange-800/80 mt-0.5">
                  Időpont: {previousAttemptLabel}
                </div>
              )}
              <div className="text-xs text-orange-800/80 mt-1">
                Válassz új időpontot — a következő munkafázisok dátuma automatikusan tolódik.
              </div>
            </div>
          </div>
        )}

        {rescheduleFromLabel && (
          <div className="px-4 py-2 border-b bg-amber-50 dark:bg-amber-950/40 text-sm text-amber-900 dark:text-amber-200 flex items-start gap-2">
            <CalendarClock className="w-4 h-4 mt-0.5 flex-shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
            <div>
              <div>
                <span className="font-medium">Jelenleg foglalt:</span> {rescheduleFromLabel}
              </div>
              <div className="text-xs text-amber-800/90 dark:text-amber-300">
                Új időpont választása esetén a jelenlegi foglalás automatikusan törlődik (slot felszabadul), és helyette
                az új idő jön létre — egy lépésben.
              </div>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2 p-4 border-b bg-gray-50 dark:bg-gray-800/60 items-center">
          <span className="px-2 py-1 rounded text-xs font-medium bg-medical-primary/20 text-medical-primary dark:text-medical-primary-lighter">{pool}</span>
          <span className="px-2 py-1 rounded text-xs font-medium bg-gray-200 dark:bg-gray-700">{durationMinutes} perc</span>
          <span className="px-2 py-1 rounded text-xs font-medium bg-gray-200 dark:bg-gray-700">
            {useNearestFreeSlots && 'Ajánlott időszak · '}{dateRange(startDay, endDay, true)}
          </span>
          <div className="w-full flex flex-wrap items-center gap-x-3 gap-y-2">
            {useNearestFreeSlots && !showCreateForm && (
              <>
                <label className="flex items-center gap-1.5 text-xs font-medium text-gray-600 dark:text-gray-400">
                  Keresés ettől
                  <input
                    type="date"
                    min={minDay}
                    value={dates.day}
                    onChange={e => {
                      if (e.target.value && e.target.validity.valid) changeDay(e.target.value);
                    }}
                    className="rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1.5 text-gray-900 dark:text-gray-100 dark:[color-scheme:dark]"
                  />
                </label>
                {dateShortcuts}
              </>
            )}
            <label className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-gray-600 dark:text-gray-400">Orvos</span>
              <select
                value={providerId ?? selectedProviderId ?? ''}
                onChange={(e) => setSelectedProviderId(e.target.value || undefined)}
                disabled={!!providerId}
                className="text-xs rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1.5 min-w-[140px] focus:outline-none focus:ring-2 focus:ring-medical-primary/50 disabled:opacity-70 disabled:cursor-not-allowed"
                aria-label="Orvos szűrő"
              >
                {!providerId && <option value="">Összes orvos</option>}
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              {providerId && (
                <span className="text-xs text-gray-500 dark:text-gray-400" title="Csak a kijelölt orvoshoz lehet foglalni">zárolva</span>
              )}
            </label>
          </div>
        </div>

        <div ref={slotsRef} className="flex-1 overflow-y-auto p-4">
          {slotError && (
            <div className="p-4 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-md text-red-700 dark:text-red-300 text-sm" role="alert">
              {slotError}
            </div>
          )}
          {!loading && !slotError && slots.length === 0 && !showCreateForm && (
            <div className="text-center py-8 text-gray-500 dark:text-gray-400">
              <Calendar className="w-12 h-12 mx-auto mb-3 text-gray-400 dark:text-gray-500" />
              <p className="font-medium">Csak a kiírt szabad időpontok jelennek meg.</p>
              <p className="text-sm mt-1">
                {providerId
                  ? useNearestFreeSlots
                    ? 'A kijelölt orvosnak jelenleg nincs megfelelő szabad slotja. Kiírhatsz újat alább, és rögtön lefoglalod.'
                    : 'A kijelölt orvosnak nincs szabad slotja az ablakban. Kiírhatsz újat alább, és rögtön lefoglalod.'
                  : useNearestFreeSlots
                    ? 'Nincs megfelelő szabad slot a feltételekkel. Kiírhatsz újat alább, és rögtön lefoglalod.'
                    : 'Nincs ilyen slot az ablakban. Kiírhatsz újat alább, és rögtön lefoglalod.'}
              </p>
            </div>
          )}

          <div className="mb-4">
            {!showCreateForm ? (
              <button
                type="button"
                onClick={() => {
                  if (selectedProviderId) setCreateProviderId(selectedProviderId);
                  setShowCreateForm(true);
                }}
                className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-medical-primary dark:text-medical-primary-lighter border border-medical-primary rounded-lg hover:bg-medical-primary/5"
              >
                <Plus className="w-4 h-4" />
                Új szabad időpont kiírása és lefoglalása
              </button>
            ) : (
              <div className="p-4 border border-gray-200 dark:border-gray-800 rounded-lg bg-gray-50 dark:bg-gray-800/60 space-y-3">
                <p className="text-sm font-medium text-gray-700 dark:text-gray-300">Új szabad időpont kiírása és lefoglalása</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs text-gray-600 dark:text-gray-400">Dátum</span>
                    <input
                      type="date"
                      value={selectedDay}
                      onChange={(e) => changeDay(e.target.value)}
                      min={minDay}
                      className="mt-0.5 block w-full rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 py-1.5 text-sm text-gray-900 dark:text-gray-100 dark:[color-scheme:dark]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-gray-600 dark:text-gray-400">Idő</span>
                    <input
                      type="time"
                      value={createTime}
                      onChange={(e) => { setEnteredTime(e.target.value); setCreateError(null); }}
                      className="mt-0.5 block w-full rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 py-1.5 text-sm text-gray-900 dark:text-gray-100 dark:[color-scheme:dark]"
                    />
                  </label>
                </div>
                {useNearestFreeSlots && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {dateShortcuts}
                    {selectedDay >= minDay && selectedDay < startDay && (
                      <span role="status" className="text-xs text-amber-700 dark:text-amber-300">
                        A választott nap korábbi az ajánlottnál.
                      </span>
                    )}
                  </div>
                )}
                <label className="block">
                  <span className="text-xs text-gray-600 dark:text-gray-400">Orvos</span>
                  <select
                    value={createProviderId}
                    onChange={(e) => setCreateProviderId(e.target.value)}
                    disabled={!!providerId}
                    className="mt-0.5 block w-full rounded border border-gray-300 dark:border-gray-700 px-2 py-1.5 text-sm bg-white dark:bg-gray-800"
                  >
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </label>
                {createError && (
                  <p className="text-sm text-red-600 dark:text-red-300" role="alert">{createError}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleCreateAndBook}
                    disabled={creating || posting || !selectedDay || !createTime || !createProviderId}
                    className="px-3 py-1.5 text-sm font-medium text-white bg-medical-primary rounded-lg hover:bg-medical-primary/90 disabled:opacity-50"
                  >
                    {creating ? 'Létrehozás...' : 'Kiírás és lefoglalás'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setShowCreateForm(false); changeDay(dates.day); }}
                    className="px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800/50"
                  >
                    Mégse
                  </button>
                </div>
              </div>
            )}
          </div>
          {loading && (
            <div className="flex items-center justify-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-2 border-medical-primary/20 border-t-medical-primary" />
              <span className="ml-3 text-sm">Időpontok betöltése...</span>
            </div>
          )}
          {!loading && !slotError && dayKeys.length > 0 && (
            <div className="space-y-4">
              {dayKeys.map((day) => {
                const demand = getDemandForDay(day);
                return (
                <div key={day}>
                  <div className="sticky top-0 bg-white dark:bg-gray-900 py-2 font-medium text-gray-700 dark:text-gray-300 border-b flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className="basis-full sm:basis-auto">{dateLabel(day, true)}</span>
                    {day < startDay && (
                      <span className="text-xs text-amber-700 dark:text-amber-300">Az ajánlottnál korábban</span>
                    )}
                    {demand > 0 && (
                      <span className="flex items-center whitespace-nowrap gap-1 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full" title="Erre a hétre ennyi beteg demand projection-je esik">
                        <Users className="w-3 h-3" />
                        {demand} tervezett
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
                    {groupedByDay[day].map((slot) => {
                      const isSelected = selectedSlotId === slot.id;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          onClick={() => handleSelectSlot(slot.id)}
                          disabled={posting || creating}
                          className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                            isSelected ? 'border-medical-primary bg-medical-primary/10' : 'border-gray-200 dark:border-gray-800 hover:border-medical-primary/50 hover:bg-gray-50 dark:hover:bg-gray-800/50'
                          } ${posting ? 'opacity-70' : ''}`}
                        >
                          <span className="text-lg font-semibold text-gray-900 dark:text-gray-100">{time(slot.startTime)}</span>
                          <span className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 truncate w-full">
                            {slot.dentistName ?? slot.dentistEmail ?? '–'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )})}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
