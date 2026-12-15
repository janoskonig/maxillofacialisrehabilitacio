'use client';

import { useState, useEffect, useMemo } from 'react';
import type { NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import { useStaffUser } from '@/contexts/StaffUserContext';
import { formatDateTime, toLocalISOString } from '@/lib/dateUtils';
import { CANCELLED_APPOINTMENT_STATUSES } from '@/lib/active-appointment';
import { canCancelAppointment } from '@/lib/appointment-actions';
import type { AppointmentType } from '@/lib/appointment-constants';
import { extractApiError } from '@/lib/extract-api-error';

// ── Types ────────────────────────────────────────────────────────────

export type SlotPurpose = 'consult' | 'work' | 'control' | 'flexible';

export interface TimeSlot {
  id: string;
  startTime: string;
  status: 'available' | 'booked';
  cim?: string | null;
  teremszam?: string | null;
  createdAt: string;
  updatedAt: string;
  userEmail?: string;
  dentistName?: string | null;
  slotPurpose?: SlotPurpose | null;
  source?: 'manual' | 'google_calendar' | null;
  state?: 'free' | 'held' | 'booked' | null;
  durationMinutes?: number | null;
}

export interface AppointmentInfo {
  patientId?: string;
  patientDeceased?: boolean;
  id: string;
  patientName: string | null;
  patientTaj: string | null;
  bookedBy: string;
  appointmentStatus?: string | null;
  approvalStatus?: string | null;
  timePrecision?: string | null;
  occurredOn?: string | null;
  recordedAt?: string | null;
  durationMinutes?: number | null;
  isRecallLinked?: boolean;
  appointmentType?: AppointmentType | null;
}

export interface User {
  id: string;
  email: string;
  role: string;
}

export type SortField = 'startTime' | 'cim' | 'teremszam' | 'dentistName' | 'status';
export type { AppointmentType };
export type FilterStatus = 'all' | 'available' | 'booked';
export type FilterAppointmentType = 'all' | AppointmentType | null;

export interface CreateTimeSlotParams {
  startTime: Date;
  teremszam: string;
  userId?: string;
  slotPurpose?: SlotPurpose;
}

// ── Constants ────────────────────────────────────────────────────────

const ITEMS_PER_PAGE = 50;
const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';

interface SlotAppointment extends Omit<AppointmentInfo, 'bookedBy'> {
  timeSlotId: string;
  createdBy: string;
}

/** Cancellations stay in the appointment history. A released slot never has an occupant. */
export function indexSlotAppointments(slots: TimeSlot[], visits: SlotAppointment[]) {
  const booked = new Set(slots.filter(slot => slot.status === 'booked').map(slot => slot.id));
  const result: Record<string, AppointmentInfo> = {};
  for (const apt of visits) {
    if (!booked.has(apt.timeSlotId) || apt.approvalStatus === 'rejected' ||
        CANCELLED_APPOINTMENT_STATUSES.some(status => status === apt.appointmentStatus)) continue;
    // Keep a recorded outcome on a consumed slot, but prefer a current booking.
    if (result[apt.timeSlotId] && apt.appointmentStatus) continue;
    result[apt.timeSlotId] = {
      patientDeceased: apt.patientDeceased,
      id: apt.id, patientId: apt.patientId, patientName: apt.patientName, patientTaj: apt.patientTaj, bookedBy: apt.createdBy,
      appointmentType: apt.appointmentType ?? null, appointmentStatus: apt.appointmentStatus,
      approvalStatus: apt.approvalStatus, timePrecision: apt.timePrecision, occurredOn: apt.occurredOn,
      recordedAt: apt.recordedAt, durationMinutes: apt.durationMinutes, isRecallLinked: apt.isRecallLinked,
    };
  }
  return result;
}

export function canSelectSlot(slot: TimeSlot, appointment?: AppointmentInfo) {
  return slot.status === 'booked' && appointment && !appointment.isRecallLinked &&
    canCancelAppointment({ ...appointment, startTime: slot.startTime });
}


// ── Comparator ───────────────────────────────────────────────────────

export function compareTimeSlots(a: TimeSlot, b: TimeSlot, field: SortField): number {
  switch (field) {
    case 'startTime':
      return new Date(a.startTime).getTime() - new Date(b.startTime).getTime();
    case 'cim': {
      const cimA = (a.cim || DEFAULT_CIM).toLowerCase();
      const cimB = (b.cim || DEFAULT_CIM).toLowerCase();
      return cimA.localeCompare(cimB, 'hu');
    }
    case 'teremszam': {
      const teremA = (a.teremszam || '').toLowerCase();
      const teremB = (b.teremszam || '').toLowerCase();
      return teremA.localeCompare(teremB, 'hu');
    }
    case 'dentistName': {
      const dentistA = (a.dentistName || a.userEmail || '').toLowerCase();
      const dentistB = (b.dentistName || b.userEmail || '').toLowerCase();
      return dentistA.localeCompare(dentistB, 'hu');
    }
    case 'status': {
      const statusA = a.status === 'available' ? 0 : 1;
      const statusB = b.status === 'available' ? 0 : 1;
      return statusA - statusB;
    }
  }
}

// ── Paginated fetch helper ───────────────────────────────────────────

async function fetchAllPages<T>(
  baseUrl: string,
  dataKey: string,
  limit = 100,
  maxPages = 1000,
): Promise<T[]> {
  const all: T[] = [];
  let page = 1;
  let hasMore = true;

  while (hasMore && page <= maxPages) {
    const res = await fetch(`${baseUrl}?page=${page}&limit=${limit}`, {
      credentials: 'include',
    });

    if (!res.ok) {
      // Korábban itt csendben `break`-eltünk → a hívó RÉSZLEGES listát kapott,
      // teljesnek látszóként. Most dobunk teljes kontextussal (státusz, endpoint,
      // oldal, correlationId), hogy a hiba forrása mindig kideríthető legyen és a
      // lista ne tűnjön hibátlannak, miközben hiányos.
      const correlationId = res.headers.get('x-correlation-id') ?? 'n/a';
      let serverMsg = '';
      try {
        serverMsg = ((await res.clone().json())?.error as string | undefined) ?? '';
      } catch {
        /* non-JSON */
      }
      throw new Error(
        `Lista betöltése sikertelen: ${dataKey} (oldal ${page}, HTTP ${res.status}` +
          `${serverMsg ? `, ${serverMsg}` : ''}) [correlationId: ${correlationId}]`,
      );
    }

    const json = await res.json();
    const items: T[] = json[dataKey] || [];
    all.push(...items);

    const pagination = json.pagination;
    if (pagination) {
      hasMore = page < pagination.totalPages && items.length === limit;
    } else {
      hasMore = items.length === limit;
    }
    page++;
  }

  return all;
}

// ── Hook ─────────────────────────────────────────────────────────────

export function useTimeSlots() {
  // Core data
  const [timeSlots, setTimeSlots] = useState<TimeSlot[]>([]);
  const [appointments, setAppointments] = useState<Record<string, AppointmentInfo>>({});
  const [loading, setLoading] = useState(true);
  const userRole = useStaffUser()?.role;
  const [users, setUsers] = useState<User[]>([]);

  // Filters
  const [filterCim, setFilterCimRaw] = useState('');
  const [filterTeremszam, setFilterTeremszamRaw] = useState('');
  const [filterDentistName, setFilterDentistNameRaw] = useState('');
  const [filterStatus, setFilterStatusRaw] = useState<FilterStatus>('all');
  const [filterAppointmentType, setFilterAppointmentTypeRaw] = useState<FilterAppointmentType>('all');

  // Sort
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');

  // Pagination
  const [futurePage, setFuturePage] = useState(1);
  const [pastPage, setPastPage] = useState(1);
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const resetPages = () => {
    setFuturePage(1);
    setPastPage(1);
    setSelectedAppointmentIds(new Set());
  };

  // Past/future toggle
  const [showPastSlots, setShowPastSlots] = useState(false);

  // Selection
  const [selectedAppointmentIds, setSelectedAppointmentIds] = useState<Set<string>>(new Set());
  const [isBulkUpdating, setIsBulkUpdating] = useState(false);

  // ── Filter setters (auto-reset page) ───────────────────────────────

  const setFilterCim = (v: string) => { setFilterCimRaw(v); resetPages(); };
  const setFilterTeremszam = (v: string) => { setFilterTeremszamRaw(v); resetPages(); };
  const setFilterDentistName = (v: string) => { setFilterDentistNameRaw(v); resetPages(); };
  const setFilterStatus = (v: FilterStatus) => { setFilterStatusRaw(v); resetPages(); };
  const setFilterAppointmentType = (v: FilterAppointmentType) => { setFilterAppointmentTypeRaw(v); resetPages(); };

  const clearFilters = () => {
    setFilterCimRaw('');
    setFilterTeremszamRaw('');
    setFilterDentistNameRaw('');
    setFilterStatusRaw('all');
    setFilterAppointmentTypeRaw('all');
    resetPages();
  };

  const hasActiveFilters =
    filterCim !== '' || filterTeremszam !== '' || filterDentistName !== '' ||
    filterStatus !== 'all' || filterAppointmentType !== 'all';

  // ── Data loading ───────────────────────────────────────────────────

  const loadUsers = async () => {
    try {
      const res = await fetch('/api/users', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUsers(data.users || []);
      }
    } catch (error) {
      console.error('Error loading users:', error);
    }
  };

  const loadTimeSlots = async () => {
    try {
      setLoading(true);

      const [allTimeSlots, allAppointments] = await Promise.all([
        fetchAllPages<TimeSlot>('/api/time-slots', 'timeSlots'),
        fetchAllPages<SlotAppointment>('/api/appointments', 'appointments'),
      ]);

      setTimeSlots(allTimeSlots);

      setAppointments(indexSlotAppointments(allTimeSlots, allAppointments));
      setSelectedAppointmentIds(new Set());
      setLoadError(false);
    } catch (error) {
      setLoadError(true);
      console.error('Error loading data:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTimeSlots();
  }, []);

  useEffect(() => {
    if (userRole === 'admin') loadUsers();
  }, [userRole]);

  // ── Derived data ───────────────────────────────────────────────────

  const filteredAndSortedSlots = useMemo(() => {
    let filtered = [...timeSlots];

    if (filterCim) {
      filtered = filtered.filter(slot =>
        (slot.cim || DEFAULT_CIM).toLowerCase() === filterCim.toLowerCase()
      );
    }
    if (filterTeremszam) {
      filtered = filtered.filter(slot =>
        (slot.teremszam || '').toLowerCase() === filterTeremszam.toLowerCase()
      );
    }
    if (filterDentistName) {
      filtered = filtered.filter(slot =>
        (slot.dentistName || slot.userEmail || '').toLowerCase() === filterDentistName.toLowerCase()
      );
    }
    if (filterStatus !== 'all') {
      filtered = filtered.filter(slot => slot.status === filterStatus);
    }
    if (filterAppointmentType !== 'all') {
      filtered = filtered.filter(slot => {
        if (slot.status !== 'booked') return false;
        const appt = appointments[slot.id];
        if (!appt) return false;
        if (filterAppointmentType === null) return !appt.appointmentType;
        return appt.appointmentType === filterAppointmentType;
      });
    }

    if (sortField) {
      filtered.sort((a, b) => {
        const cmp = compareTimeSlots(a, b, sortField);
        return sortDirection === 'asc' ? cmp : -cmp;
      });
    }

    return filtered;
  }, [timeSlots, filterCim, filterTeremszam, filterDentistName, filterStatus, filterAppointmentType, appointments, sortField, sortDirection]);

  const uniqueCims = useMemo(() => {
    const set = new Set<string>();
    timeSlots.forEach(s => set.add(s.cim || DEFAULT_CIM));
    return Array.from(set).sort();
  }, [timeSlots]);

  const uniqueTeremszamok = useMemo(() => {
    const set = new Set<string>();
    timeSlots.forEach(s => { if (s.teremszam) set.add(s.teremszam); });
    return Array.from(set).sort();
  }, [timeSlots]);

  const uniqueDentists = useMemo(() => {
    const set = new Set<string>();
    timeSlots.forEach(s => {
      const d = s.dentistName || s.userEmail || '';
      if (d) set.add(d);
    });
    return Array.from(set).sort();
  }, [timeSlots]);

  // Past / future split (recomputed every render for fresh "now")
  const now = Date.now();
  const allFutureSlots = filteredAndSortedSlots.filter(s => new Date(s.startTime).getTime() > now);
  const allPastSlots = filteredAndSortedSlots.filter(s => new Date(s.startTime).getTime() <= now);

  useEffect(() => {
    if (allFutureSlots.length === 0 && allPastSlots.length > 0) {
      setShowPastSlots(true);
    }
  }, [allFutureSlots.length, allPastSlots.length]);

  // Paginated slices
  const futureTotalPages = Math.ceil(allFutureSlots.length / ITEMS_PER_PAGE);
  const futureStart = (Math.min(futurePage, Math.max(1, futureTotalPages)) - 1) * ITEMS_PER_PAGE;
  const futureSlots = allFutureSlots.slice(futureStart, futureStart + ITEMS_PER_PAGE);

  const pastTotalPages = Math.ceil(allPastSlots.length / ITEMS_PER_PAGE);
  const pastStart = (Math.min(pastPage, Math.max(1, pastTotalPages)) - 1) * ITEMS_PER_PAGE;
  const pastSlots = allPastSlots.slice(pastStart, pastStart + ITEMS_PER_PAGE);

  useEffect(() => {
    setPastPage(page => Math.min(page, Math.max(1, pastTotalPages)));
    setFuturePage(page => Math.min(page, Math.max(1, futureTotalPages)));
  }, [pastTotalPages, futureTotalPages]);

  // A table filter must never hide a valid replacement.
  const availableFutureSlots = timeSlots.filter(s =>
    s.status === 'available' && (s.state == null || s.state === 'free') &&
    new Date(s.startTime).getTime() > now
  ).sort((a, b) => compareTimeSlots(a, b, 'startTime'));

  // ── Sort handler ───────────────────────────────────────────────────

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  // ── Selection ──────────────────────────────────────────────────────

  const toggleAppointmentSelection = (appointmentId: string) => {
    setSelectedAppointmentIds(prev => {
      const next = new Set(prev);
      if (next.has(appointmentId)) next.delete(appointmentId);
      else next.add(appointmentId);
      return next;
    });
  };

  const selectAllAppointments = (slots: TimeSlot[]) => {
    const bookedIds = new Set<string>();
    slots.forEach(slot => {
      if (canSelectSlot(slot, appointments[slot.id])) {
        bookedIds.add(appointments[slot.id].id);
      }
    });

    const allSelected = bookedIds.size > 0 &&
      Array.from(bookedIds).every(id => selectedAppointmentIds.has(id));

    setSelectedAppointmentIds(prev => {
      const next = new Set(prev);
      bookedIds.forEach(id => allSelected ? next.delete(id) : next.add(id));
      return next;
    });
  };

  const clearSelection = () => setSelectedAppointmentIds(new Set());

  // ── CRUD operations ────────────────────────────────────────────────

  const createTimeSlot = async ({ startTime, teremszam, userId, slotPurpose }: CreateTimeSlotParams): Promise<boolean> => {
    const body: Record<string, unknown> = {
      startTime: toLocalISOString(startTime),
      cim: DEFAULT_CIM,
      teremszam: teremszam || null,
    };
    if (userId) body.userId = userId;
    if (slotPurpose) body.slotPurpose = slotPurpose;

    try {
      const res = await fetch('/api/time-slots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });

      if (res.ok) {
        await loadTimeSlots();
        alert('Időpont sikeresen létrehozva!');
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt az időpont létrehozásakor');
      return false;
    } catch (error) {
      console.error('Error creating time slot:', error);
      alert('Hiba történt az időpont létrehozásakor');
      return false;
    }
  };

  const deleteTimeSlot = async (id: string): Promise<boolean> => {
    if (!confirm('Biztosan törölni szeretné ezt az időpontot?')) return false;

    try {
      const res = await fetch(`/api/time-slots/${id}`, {
        method: 'DELETE',
        credentials: 'include',
      });

      if (res.ok) {
        await loadTimeSlots();
        alert('Időpont sikeresen törölve!');
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt az időpont törlésekor');
      return false;
    } catch (error) {
      console.error('Error deleting time slot:', error);
      alert('Hiba történt az időpont törlésekor');
      return false;
    }
  };

  const cancelAppointment = async (appointmentId: string): Promise<boolean> => {
    const slot = timeSlots.find(s => appointments[s.id]?.id === appointmentId);
    if (!slot) return false;
    const visit = appointments[slot.id];
    const label = visit.approvalStatus === 'pending' ? 'Visszavonja az időpontajánlatot?' : 'Biztosan lemondja az időpontot?';
    if (!confirm(`${label}\n${visit.patientName || 'Név nélküli beteg'} · ${formatDateTime(slot.startTime)}`)) return false;

    try {
      const res = await fetch(`/api/appointments/${appointmentId}`, {
        method: 'DELETE',
        credentials: 'include',
      });

      if (res.ok) {
        await loadTimeSlots();
        const { notifications } = await res.json().catch(() => ({}));
        setNotice({
          patientId: Object.values(appointments).find(a => a.id === appointmentId)?.patientId,
          notifications, result: 'Időpont lemondva.',
        });
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt az időpont lemondásakor');
      return false;
    } catch (error) {
      console.error('Error cancelling appointment:', error);
      alert('Hiba történt az időpont lemondásakor');
      return false;
    }
  };

  const modifyAppointment = async (appointmentId: string, newTimeSlotId: string): Promise<boolean> => {

    try {
      const res = await fetch(`/api/appointments/${appointmentId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ timeSlotId: newTimeSlotId }),
      });

      if (res.ok) {
        await loadTimeSlots();
        const { notifications } = await res.json().catch(() => ({}));
        setNotice({
          patientId: Object.values(appointments).find(a => a.id === appointmentId)?.patientId,
          notifications, result: 'Időpont módosítva.',
        });
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt az időpont módosításakor');
      return false;
    } catch (error) {
      console.error('Error modifying appointment:', error);
      alert('Hiba történt az időpont módosításakor');
      return false;
    }
  };

  const updateAppointmentType = async (
    appointmentId: string,
    type: AppointmentType | null,
  ): Promise<boolean> => {
    try {
      const res = await fetch(`/api/appointments/${appointmentId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ appointmentType: type }),
      });

      if (res.ok) {
        await loadTimeSlots();
        alert('Időpont típusa sikeresen módosítva!');
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt az időpont típusának módosításakor');
      return false;
    } catch (error) {
      console.error('Error updating appointment type:', error);
      alert('Hiba történt az időpont típusának módosításakor');
      return false;
    }
  };

  const bulkUpdateAppointmentType = async (
    appointmentIds: string[],
    type: AppointmentType | null,
  ): Promise<{ successCount: number; errorCount: number }> => {
    if (appointmentIds.length === 0) {
      alert('Kérjük, válasszon ki legalább egy időpontot!');
      return { successCount: 0, errorCount: 0 };
    }

    if (!confirm(`Biztosan módosítani szeretné ${appointmentIds.length} időpont típusát?`)) {
      return { successCount: 0, errorCount: 0 };
    }

    setIsBulkUpdating(true);
    let successCount = 0;
    let errorCount = 0;
    // Korábban az egyedi hibák csak a konzolra mentek, a felhasználó csak a
    // darabszámot látta ("5 hiba történt") — nem derült ki, MELYIK és MIÉRT.
    // Most összegyűjtjük a tényleges okot (kód + correlationId) és megmutatjuk.
    const failures: string[] = [];

    try {
      await Promise.all(
        appointmentIds.map(async (id) => {
          const shortId = id.slice(0, 8);
          try {
            const res = await fetch(`/api/appointments/${id}/status`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({ appointmentType: type }),
            });
            if (res.ok) {
              successCount++;
            } else {
              errorCount++;
              const e = await extractApiError(res, 'Ismeretlen hiba');
              failures.push(
                `#${shortId}: ${e.message}${e.code ? ` [${e.code}]` : ''}${e.correlationId ? ` (${e.correlationId})` : ''}`,
              );
              console.error(`Bulk update failed for ${id}:`, e);
            }
          } catch (error) {
            errorCount++;
            const msg = error instanceof Error ? error.message : 'ismeretlen';
            failures.push(`#${shortId}: hálózati hiba (${msg})`);
            console.error(`Bulk update network error for ${id}:`, error);
          }
        }),
      );

      await loadTimeSlots();
      clearSelection();

      if (errorCount === 0) {
        alert(`${successCount} időpont típusa sikeresen módosítva!`);
      } else {
        const sample = failures.slice(0, 5).join('\n');
        const more = failures.length > 5 ? `\n…és további ${failures.length - 5} hiba.` : '';
        alert(`${successCount} sikeres, ${errorCount} hiba:\n${sample}${more}`);
      }
    } catch (error) {
      console.error('Error in bulk update:', error);
      alert('Hiba történt a tömeges módosítás során');
    } finally {
      setIsBulkUpdating(false);
    }

    return { successCount, errorCount };
  };

  const updateSlotPurpose = async (
    slotId: string,
    purpose: SlotPurpose | null,
  ): Promise<boolean> => {
    try {
      const res = await fetch(`/api/time-slots/${slotId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ slotPurpose: purpose }),
      });

      if (res.ok) {
        await loadTimeSlots();
        return true;
      }
      const data = await res.json();
      alert(data.error || 'Hiba történt a slot cél módosításakor');
      return false;
    } catch (error) {
      console.error('Error updating slot purpose:', error);
      alert('Hiba történt a slot cél módosításakor');
      return false;
    }
  };

  // ── Public API ─────────────────────────────────────────────────────

  return {
    // Data
    timeSlots,
    appointments,
    loading,
    userRole,
    users,

    // Filtered / sorted / paginated results
    filteredAndSortedSlots,
    allFutureSlots,
    allPastSlots,
    futureSlots,
    pastSlots,
    futureTotalPages,
    pastTotalPages,
    availableFutureSlots,
    itemsPerPage: ITEMS_PER_PAGE,

    // Filter option values
    uniqueCims,
    uniqueTeremszamok,
    uniqueDentists,

    // Filters
    filterCim,
    filterTeremszam,
    filterDentistName,
    filterStatus,
    filterAppointmentType,
    setFilterCim,
    setFilterTeremszam,
    setFilterDentistName,
    setFilterStatus,
    setFilterAppointmentType,
    clearFilters,
    hasActiveFilters,

    // Sort
    sortField,
    sortDirection,
    handleSort,

    // Pagination
    futurePage, setFuturePage,
    pastPage, setPastPage, loadError, notice, setNotice,

    // Past slots toggle
    showPastSlots,
    setShowPastSlots,

    // Selection
    selectedAppointmentIds,
    toggleAppointmentSelection,
    selectAllAppointments,
    clearSelection,

    // CRUD
    createTimeSlot,
    deleteTimeSlot,
    cancelAppointment,
    modifyAppointment,
    updateAppointmentType,
    bulkUpdateAppointmentType,
    isBulkUpdating,
    updateSlotPurpose,

    // Reload
    refresh: loadTimeSlots,
  };
}
