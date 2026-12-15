'use client';

import { useId, useState, type ReactNode } from 'react';
import { useModalA11y } from '@/hooks/useModalA11y';
import { Calendar, Plus, Trash2, Edit2, Clock, X, ChevronDown, ChevronUp, ArrowUp, ArrowDown, ChevronLeft, ChevronRight, Globe } from 'lucide-react';
import { formatDateTime, digitsOnly } from '@/lib/dateUtils';
import { DateTimePicker } from './DateTimePicker';
import { MobileTable } from './mobile/MobileTable';
import { MobileKeyValueGrid } from './mobile/MobileKeyValueGrid';
import { getAppointmentTypeLabel, APPOINTMENT_TYPE_OPTIONS } from '@/lib/appointment-constants';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { canCancelAppointment, canMoveAppointment, visitDuration } from '@/lib/appointment-actions';
import { appointmentDateLabel } from '@/lib/appointment-date-label';
import { NotificationNotice } from './appointments/NotificationNotice';
import { canSelectSlot, useTimeSlots } from '@/hooks/useTimeSlots';
import type { AppointmentInfo, TimeSlot, SortField, AppointmentType, SlotPurpose } from '@/hooks/useTimeSlots';

const PURPOSE_LABELS: Record<string, string> = {
  consult: 'Konzultáció',
  work: 'Munkafázis',
  control: 'Kontroll',
  flexible: 'Rugalmas',
};

const PURPOSE_COLORS: Record<string, string> = {
  consult: 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300',
  work: 'bg-purple-100 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300',
  control: 'bg-teal-100 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300',
  flexible: 'bg-yellow-100 dark:bg-yellow-950/50 text-yellow-800 dark:text-yellow-300',
};

function SlotPurposeBadge({ purpose }: { purpose?: SlotPurpose | null }) {
  if (!purpose) {
    return <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">(nincs)</span>;
  }
  return (
    <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${PURPOSE_COLORS[purpose] || 'bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400'}`}>
      {PURPOSE_LABELS[purpose] || purpose}
    </span>
  );
}

function SlotSourceBadge({ source }: { source?: string | null }) {
  if (source === 'google_calendar') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
        <Globe className="w-3 h-3" />
        Google
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 text-xs rounded-full bg-gray-50 dark:bg-gray-800/60 text-gray-500 dark:text-gray-400">
      Manuális
    </span>
  );
}

function slotDescription(slot: TimeSlot, duration = slot.durationMinutes) {
  return [
    formatDateTime(slot.startTime), slot.dentistName || slot.userEmail || 'Orvos nincs megadva',
    slot.cim || '1088 Budapest, Szentkirályi utca 47', slot.teremszam ? `${slot.teremszam}. terem` : 'Terem nincs megadva',
    `${visitDuration(duration)} perc`,
  ].join(' · ');
}

function SlotBookingDetails({ appointment }: { appointment: AppointmentInfo }) {
  const status = appointment.appointmentStatus ? getAppointmentStatusDisplay(appointment.appointmentStatus).label
    : appointment.approvalStatus === 'pending' ? 'Jóváhagyásra vár' : 'Lefoglalva';
  return (
    <div className="pt-1 text-xs border-t border-gray-200 dark:border-gray-800">
      <div>Típus: {getAppointmentTypeLabel(appointment.appointmentType) || 'Nincs típus'}</div>
      <div className="font-medium">{status}</div>
      {appointment.patientDeceased && <p>Lezárt ellátás. Elhunyt betegnek új időpont nem foglalható.</p>}
    </div>
  );
}

function SlotPagination({ label, count, page, total, onPage }: {
  label: string; count: number; page: number; total: number; onPage: (page: number) => void;
}) {
  if (total < 2) return null;
  const first = Math.max(1, Math.min(page - 2, total - 4));
  return (
    <nav aria-label={label} className="mt-4 flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm">{page}. oldal / {total} · {count} időpont</span>
      <div className="flex items-center gap-1">
        <button type="button" className="btn-secondary !p-2" aria-label="Előző oldal" onClick={() => onPage(page - 1)} disabled={page === 1}>
          <ChevronLeft className="w-4 h-4" />
        </button>
        {Array.from({ length: Math.min(total, 5) }, (_, index) => first + index).map(n => (
          <button type="button" key={n} aria-current={page === n ? 'page' : undefined} onClick={() => onPage(n)}
            className={`${page === n ? 'btn-primary' : 'btn-secondary'} !px-2 !py-1.5`}>{n}</button>
        ))}
        <button type="button" className="btn-secondary !p-2" aria-label="Következő oldal" onClick={() => onPage(page + 1)} disabled={page === total}>
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </nav>
  );
}

function SlotDialog({ title, onClose, busy, children }: {
  title: string; onClose: () => void; busy: boolean; children: ReactNode;
}) {
  const titleId = useId();
  const ref = useModalA11y({ onClose: busy ? undefined : onClose });
  return (
    <div className="fixed inset-0 !m-0 bg-black/50 flex items-center justify-center z-[70] p-3">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy} tabIndex={-1} ref={ref}
        className="bg-white dark:bg-gray-900 rounded-lg p-4 sm:p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto break-words">
        <div className="flex justify-between items-center mb-4">
          <h3 id={titleId} className="text-xl font-bold text-gray-900 dark:text-gray-100">{title}</h3>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Bezárás"
            className="p-2 text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">
            <X className="w-5 h-5" />
          </button>
        </div>
        <fieldset disabled={busy} className="min-w-0">
          {children}
        </fieldset>
      </div>
    </div>
  );
}

export function TimeSlotsManager() {
  // ── Hook: all data, filtering, sorting, pagination, CRUD ─────────
  const ts = useTimeSlots();

  // ── UI-only state ─────────────────────────────────────────────────
  const [showForm, setShowForm] = useState(false);
  const [editingSlot, setEditingSlot] = useState<TimeSlot | null>(null);
  const [newStartTime, setNewStartTime] = useState<Date | null>(null);
  const [newTeremszam, setNewTeremszam] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [newSlotPurpose, setNewSlotPurpose] = useState<SlotPurpose | ''>('');

  const [modifyingAppointment, setModifyingAppointment] = useState<{
    appointmentId: string;
    timeSlotId: string;
    startTime: string;
  } | null>(null);
  const [newTimeSlotId, setNewTimeSlotId] = useState('');

  const [editingAppointmentType, setEditingAppointmentType] = useState<{
    appointmentId: string;
    currentType: AppointmentType | null;
  } | null>(null);
  const [newAppointmentType, setNewAppointmentType] = useState<AppointmentType | null>(null);

  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [bulkAppointmentType, setBulkAppointmentType] = useState<AppointmentType | null>(null);

  const [savingEdit, setSavingEdit] = useState(false);
  const closeBulk = () => { setShowBulkEditModal(false); setBulkAppointmentType(null); };
  const closeType = () => { setEditingAppointmentType(null); setNewAppointmentType(null); };
  const closeMove = () => { setModifyingAppointment(null); setNewTimeSlotId(''); };

  // ── Thin wrappers around hook CRUD (manage modal state) ───────────

  const handleCreateTimeSlot = async () => {
    if (!newStartTime) {
      alert('Kérjük, válasszon dátumot és időt!');
      return;
    }
    if (ts.userRole === 'admin' && !selectedUserId) {
      alert('Kérjük, válasszon felhasználót!');
      return;
    }

    const success = await ts.createTimeSlot({
      startTime: newStartTime,
      teremszam: newTeremszam,
      userId: ts.userRole === 'admin' ? selectedUserId : undefined,
      slotPurpose: newSlotPurpose || undefined,
    });

    if (success) {
      setNewStartTime(null);
      setNewTeremszam('');
      setSelectedUserId('');
      setNewSlotPurpose('');
      setShowForm(false);
    }
  };

  const handleSaveModification = async () => {
    if (!modifyingAppointment || !newTimeSlotId || !replacement || !oldVisit) {
      alert('Kérjük, válasszon új időpontot!');
      return;
    }

    if (!confirm([
      `Biztosan módosítja a foglalást? ${oldVisit.patientName || 'Név nélküli beteg'}`,
      oldSlot ? slotDescription(oldSlot, oldVisit.durationMinutes) : formatDateTime(modifyingAppointment.startTime),
      '→ ' + slotDescription(replacement, oldVisit.durationMinutes),
    ].join('\n'))) return;
    setSavingEdit(true);
    try {
      if (await ts.modifyAppointment(modifyingAppointment.appointmentId, newTimeSlotId)) closeMove();
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSaveAppointmentType = async () => {
    if (!editingAppointmentType) return;

    setSavingEdit(true);
    try {
      if (await ts.updateAppointmentType(editingAppointmentType.appointmentId, newAppointmentType)) closeType();
    } finally {
      setSavingEdit(false);
    }
  };

  const handleBulkUpdateAppointmentType = async () => {
    const { successCount, errorCount } = await ts.bulkUpdateAppointmentType(
      Array.from(ts.selectedAppointmentIds),
      bulkAppointmentType,
    );

    if (successCount > 0 || errorCount > 0) {
      setShowBulkEditModal(false);
      setBulkAppointmentType(null);
    }
  };

  // ── Derived: available slots for the modification dropdown ────────

  const oldSlot = ts.timeSlots.find(s => s.id === modifyingAppointment?.timeSlotId);
  const oldVisit = oldSlot && ts.appointments[oldSlot.id];
  const availableSlotsForModification = ts.availableFutureSlots.filter(s =>
    s.id !== oldSlot?.id && (!oldVisit?.isRecallLinked || !s.slotPurpose ||
      s.slotPurpose === 'control' || s.slotPurpose === 'flexible')
  );
  const replacement = availableSlotsForModification.find(s => s.id === newTimeSlotId);

  // ── Sort header renderer ──────────────────────────────────────────

  const renderSortableHeader = (label: string, field: SortField, className?: string) => {
    const isActive = ts.sortField === field;
    const SortIcon = isActive
      ? (ts.sortDirection === 'asc' ? ArrowUp : ArrowDown)
      : null;

    return (
      <th
        className={`px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 select-none ${
          isActive ? 'bg-gray-100 dark:bg-gray-800' : ''
        } ${className || ''}`}
        onClick={() => ts.handleSort(field)}
      >
        <div className="flex items-center gap-1">
          <span>{label}</span>
          {SortIcon && (
            <SortIcon className="w-3 h-3 text-blue-600 dark:text-blue-300" />
          )}
        </div>
      </th>
    );
  };

  // ── Loading state ─────────────────────────────────────────────────

  const noticePanel = <NotificationNotice notice={ts.notice} dismiss={() => ts.setNotice(null)} />;
  if (ts.loading) {
    return (
      <div className="card text-center py-8">
        {noticePanel}
        <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
      </div>
    );
  }

  if (ts.loadError) {
    return <div className="card">
      {noticePanel}
      <p role="alert">Az időpontok betöltése nem sikerült.</p>
      <button onClick={ts.refresh} className="ml-3 btn-secondary">Újrapróbálás</button>
    </div>;
  }

  // ── Table renderer ────────────────────────────────────────────────

  const renderTimeSlotTable = (slots: TimeSlot[], isPast: boolean = false) => {
    if (slots.length === 0) {
      return null;
    }

    const bookedSlotsInTable = slots.filter(s => canSelectSlot(s, ts.appointments[s.id]));
    const allSelected = bookedSlotsInTable.length > 0 &&
                        bookedSlotsInTable.every(s => ts.selectedAppointmentIds.has(ts.appointments[s.id].id));

    const renderTableHeader = () => (
      <>
        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase w-12">
          {bookedSlotsInTable.length > 0 && (
            <input
              type="checkbox"
              checked={allSelected}
              onChange={() => ts.selectAllAppointments(slots)}
              className="form-checkbox"
              aria-label="Összes kijelölése"
            />
          )}
        </th>
        {renderSortableHeader('Időpont', 'startTime')}
        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Cél</th>
        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Forrás</th>
        {renderSortableHeader('Cím', 'cim')}
        {renderSortableHeader('Teremszám', 'teremszam')}
        {renderSortableHeader('Fogpótlástanász', 'dentistName')}
        {renderSortableHeader('Státusz', 'status')}
        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">
          Lefoglalva
        </th>
        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">
          Műveletek
        </th>
      </>
    );

    const renderTableRow = (slot: TimeSlot) => {
      const appointment = ts.appointments[slot.id];
      return (
        <>
          <td className="px-4 py-4 whitespace-nowrap">
            {appointment && canSelectSlot(slot, appointment) ? (
              <input
                type="checkbox"
                aria-label={`Kijelölés · ${appointment.patientName || "Név nélküli beteg"} · ${formatDateTime(slot.startTime)}`}
                checked={ts.selectedAppointmentIds.has(appointment.id)}
                onChange={() => ts.toggleAppointmentSelection(appointment.id)}
                className="form-checkbox"
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span className="w-4"></span>
            )}
          </td>
          <td className="px-6 py-4 whitespace-nowrap">
            <div className="flex items-center">
              <Clock className={`w-4 h-4 mr-2 ${isPast ? 'text-gray-400 dark:text-gray-500' : 'text-gray-400 dark:text-gray-500'}`} />
              <span className={`text-sm ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'}`}>
                {appointmentDateLabel({ startTime: slot.startTime, timePrecision: appointment?.timePrecision, occurredOn: appointment?.occurredOn })}
              </span>
            </div>
          </td>
          <td className="px-4 py-4 whitespace-nowrap">
            {slot.status === 'available' ? (
              <select
                aria-label={`Időpont célja · ${slotDescription(slot)}`}
                value={slot.slotPurpose || ''}
                onChange={(e) => {
                  const val = e.target.value as SlotPurpose | '';
                  ts.updateSlotPurpose(slot.id, val || null);
                }}
                className="text-xs border border-gray-200 dark:border-gray-800 rounded px-1.5 py-0.5 bg-white dark:bg-gray-900 focus:ring-1 focus:ring-blue-400"
              >
                <option value="">(nincs)</option>
                <option value="consult">Konzultáció</option>
                <option value="work">Munkafázis</option>
                <option value="control">Kontroll</option>
                <option value="flexible">Rugalmas</option>
              </select>
            ) : (
              <SlotPurposeBadge purpose={slot.slotPurpose} />
            )}
          </td>
          <td className="px-4 py-4 whitespace-nowrap">
            <SlotSourceBadge source={slot.source} />
          </td>
          <td className="px-6 py-4">
            <span className={`text-sm ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-600 dark:text-gray-400'}`}>
              {slot.cim || '1088 Budapest, Szentkirályi utca 47'}
            </span>
          </td>
          <td className="px-6 py-4 whitespace-nowrap">
            <span className={`text-sm ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-600 dark:text-gray-400'}`}>
              {slot.teremszam || '-'}
            </span>
          </td>
          <td className="px-6 py-4 whitespace-nowrap">
            <span className={`text-sm ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-600 dark:text-gray-400'}`}>
              {slot.dentistName || slot.userEmail || '-'}
            </span>
          </td>
          <td className="px-6 py-4 whitespace-nowrap">
            <span
              className={`px-2 py-1 text-xs font-medium rounded-full ${
                slot.status === 'available'
                  ? isPast
                    ? 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                    : 'bg-green-100 dark:bg-green-950/50 text-green-800 dark:text-green-300'
                  : isPast
                    ? 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                    : 'bg-red-100 dark:bg-red-950/50 text-red-800 dark:text-red-300'
              }`}
            >
              {slot.status === 'available' ? 'Szabad' : 'Lefoglalva'}
            </span>
          </td>
          <td className="px-6 py-4">
            {appointment ? (
              <div className={`text-sm space-y-1 ${isPast ? 'text-gray-500 dark:text-gray-400' : ''}`}>
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Beteg:</span>
                  <div className={`font-medium mt-0.5 ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'}`}>
                    {appointment.patientName || 'Név nélküli beteg'}
                  </div>
                  {appointment.patientTaj && (
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      TAJ: {appointment.patientTaj}
                    </div>
                  )}
                </div>
                <div className="pt-1 border-t border-gray-200 dark:border-gray-800">
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Foglalta:</span>
                  <div className={`text-xs mt-0.5 ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}>
                    {appointment.bookedBy}
                  </div>
                </div>
                <SlotBookingDetails appointment={appointment} />
              </div>
            ) : slot.status === 'booked' ? (
              <span className={`text-sm ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-500 dark:text-gray-400'}`}>Nincs aktív foglalási adat</span>
            ) : (
              <span className={`text-sm ${isPast ? 'text-gray-400 dark:text-gray-500' : 'text-gray-400 dark:text-gray-500'}`}>-</span>
            )}
          </td>
          <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
            <div className="flex items-center justify-end gap-2">
              {slot.status === 'available' && (
                <button
                  onClick={() => ts.deleteTimeSlot(slot.id)}
                  className={`${isPast ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200' : 'text-red-600 dark:text-red-300 hover:text-red-900'} mobile-touch-target`}
                  title="Törlés"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              {appointment && canCancelAppointment({ ...appointment, startTime: slot.startTime }) && (
                <>
                  {!appointment.isRecallLinked && (
                  <button
                    onClick={() => {
                      setEditingAppointmentType({ appointmentId: appointment.id, currentType: appointment.appointmentType || null });
                      setNewAppointmentType(appointment.appointmentType || null);
                    }}
                    className={`${isPast ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200' : 'text-blue-600 dark:text-blue-300 hover:text-blue-900'} flex items-center gap-1 text-xs mobile-touch-target`}
                    title="Időpont típusa módosítása"
                  >
                    <Edit2 className="w-3 h-3" />
                    <span className="hidden sm:inline">Típus</span>
                  </button>
                  )}
                  {canMoveAppointment({ ...appointment, startTime: slot.startTime }) && (
                  <button
                    onClick={() => {
                      setModifyingAppointment({ appointmentId: appointment.id, timeSlotId: slot.id, startTime: slot.startTime });
                      setNewTimeSlotId('');
                    }}
                    className={`${isPast ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200' : 'text-amber-600 dark:text-amber-300 hover:text-amber-900'} flex items-center gap-1 mobile-touch-target`}
                    title="Időpont módosítása"
                  >
                    <Edit2 className="w-4 h-4" />
                    <span className="hidden sm:inline">Módosítás</span>
                  </button>
                  )}
                  <button
                    onClick={() => ts.cancelAppointment(appointment.id)}
                    className={`${isPast ? 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200' : 'text-red-600 dark:text-red-300 hover:text-red-900'} flex items-center gap-1 mobile-touch-target`}
                    title="Időpont lemondása"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span className="hidden sm:inline">Lemondás</span>
                  </button>
                </>
              )}
            </div>
          </td>
        </>
      );
    };

    const renderMobileCard = (slot: TimeSlot) => {
      const appointment = ts.appointments[slot.id];
      const statusBadge = (
        <span
          className={`px-2 py-1 text-xs font-medium rounded-full ${
            slot.status === 'available'
              ? isPast
                ? 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                : 'bg-green-100 dark:bg-green-950/50 text-green-800 dark:text-green-300'
              : isPast
                ? 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-400'
                : 'bg-red-100 dark:bg-red-950/50 text-red-800 dark:text-red-300'
          }`}
        >
          {slot.status === 'available' ? 'Szabad' : 'Lefoglalva'}
        </span>
      );

      return (
        <div className={`mobile-card ${isPast ? 'opacity-60' : ''} ${slot.status === 'booked' ? 'bg-red-50 dark:bg-red-950/40' : ''}`}>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <Clock className={`w-4 h-4 flex-shrink-0 ${isPast ? 'text-gray-400 dark:text-gray-500' : 'text-gray-400 dark:text-gray-500'}`} />
              <h3 className={`text-base font-semibold ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'} truncate`}>
                {appointmentDateLabel({ startTime: slot.startTime, timePrecision: appointment?.timePrecision, occurredOn: appointment?.occurredOn })}
              </h3>
            </div>
            <div className="flex-shrink-0 ml-2">
              {statusBadge}
            </div>
          </div>

          <div className="flex items-center gap-2 mb-3">
            <SlotPurposeBadge purpose={slot.slotPurpose} />
            <SlotSourceBadge source={slot.source} />
          </div>

          <MobileKeyValueGrid
            items={[
              { key: 'Cím', value: slot.cim || '1088 Budapest, Szentkirályi utca 47' },
              { key: 'Teremszám', value: slot.teremszam || '-' },
              { key: 'Fogpótlástanász', value: slot.dentistName || slot.userEmail || '-' },
            ]}
            className="mb-3"
          />

          {appointment && (
            <div className={`mb-3 p-3 bg-gray-50 dark:bg-gray-800/60 rounded-lg ${isPast ? 'text-gray-500 dark:text-gray-400' : ''}`}>
              <div className="text-sm space-y-2">
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Beteg:</span>
                  <div className={`font-medium mt-0.5 ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-900 dark:text-gray-100'}`}>
                    {appointment.patientName || 'Név nélküli beteg'}
                  </div>
                  {appointment.patientTaj && (
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      TAJ: {appointment.patientTaj}
                    </div>
                  )}
                </div>
                <div className="pt-1 border-t border-gray-200 dark:border-gray-800">
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Foglalta:</span>
                  <div className={`text-xs mt-0.5 ${isPast ? 'text-gray-500 dark:text-gray-400' : 'text-gray-700 dark:text-gray-300'}`}>
                    {appointment.bookedBy}
                  </div>
                </div>
                <SlotBookingDetails appointment={appointment} />
              </div>
            </div>
          )}

          <div className="pt-3 border-t border-gray-200 dark:border-gray-800 flex flex-col gap-2">
            {slot.status === 'available' && (
              <button
                onClick={() => ts.deleteTimeSlot(slot.id)}
                className={`w-full btn-secondary flex items-center justify-center gap-2 mobile-touch-target ${
                  isPast ? 'text-gray-500 dark:text-gray-400' : 'text-red-600 dark:text-red-300'
                }`}
              >
                <Trash2 className="w-4 h-4" />
                Törlés
              </button>
            )}
            {appointment && canCancelAppointment({ ...appointment, startTime: slot.startTime }) && (
              <>
                {!appointment.isRecallLinked && (
                <button
                  onClick={() => {
                    setEditingAppointmentType({ appointmentId: appointment.id, currentType: appointment.appointmentType || null });
                    setNewAppointmentType(appointment.appointmentType || null);
                  }}
                  className={`w-full btn-secondary flex items-center justify-center gap-2 mobile-touch-target ${
                    isPast ? 'text-gray-500 dark:text-gray-400' : 'text-blue-600 dark:text-blue-300'
                  }`}
                >
                  <Edit2 className="w-4 h-4" />
                  Típus módosítása
                </button>
                )}
                {canMoveAppointment({ ...appointment, startTime: slot.startTime }) && (
                <button
                  onClick={() => {
                    setModifyingAppointment({ appointmentId: appointment.id, timeSlotId: slot.id, startTime: slot.startTime });
                    setNewTimeSlotId('');
                  }}
                  className={`w-full btn-secondary flex items-center justify-center gap-2 mobile-touch-target ${
                    isPast ? 'text-gray-500 dark:text-gray-400' : 'text-amber-600 dark:text-amber-300'
                  }`}
                >
                  <Edit2 className="w-4 h-4" />
                  Időpont módosítása
                </button>
                )}
                <button
                  onClick={() => ts.cancelAppointment(appointment.id)}
                  className={`w-full btn-secondary flex items-center justify-center gap-2 mobile-touch-target ${
                    isPast ? 'text-gray-500 dark:text-gray-400' : 'text-red-600 dark:text-red-300'
                  }`}
                >
                  <Trash2 className="w-4 h-4" />
                  Lemondás
                </button>
              </>
            )}
          </div>
        </div>
      );
    };

    const getRowClassName = (slot: TimeSlot) => {
      return `${isPast ? 'opacity-60' : ''} ${slot.status === 'booked' ? 'bg-red-50 dark:bg-red-950/40' : ''}`;
    };

    return (
      <MobileTable
        items={slots}
        renderRow={renderTableRow}
        renderCard={renderMobileCard}
        keyExtractor={(slot) => slot.id}
        renderHeader={renderTableHeader}
        rowClassName={getRowClassName}
      />
    );
  };

  // ── Main render ───────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      {noticePanel}
      {/* Bulk Edit Modal */}
      {showBulkEditModal && (
        <SlotDialog title="Tömeges módosítás" busy={ts.isBulkUpdating} onClose={closeBulk}>
          <div className="space-y-4">
            <div>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                <strong>{ts.selectedAppointmentIds.size} időpont</strong> kijelölve
              </p>
            </div>
            <div>
              <label htmlFor="slot-bulk-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Időpont típusa
              </label>
              <select id="slot-bulk-type"
                value={bulkAppointmentType || ''}
                onChange={(e) => setBulkAppointmentType(e.target.value as AppointmentType || null)}
                className="form-input w-full"
              >
                <option value="">Nincs megadva</option>
                {APPOINTMENT_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap gap-2 justify-end">
              <button
                onClick={closeBulk}
                className="btn-secondary"
                disabled={ts.isBulkUpdating}
              >
                Mégse
              </button>
              <button
                onClick={handleBulkUpdateAppointmentType}
                disabled={ts.isBulkUpdating}
                className="btn-primary"
              >
                {ts.isBulkUpdating ? 'Módosítás...' : `Módosítás (${ts.selectedAppointmentIds.size})`}
              </button>
            </div>
          </div>
        </SlotDialog>
      )}
      {/* Appointment Type Edit Modal */}
      {editingAppointmentType && (
        <SlotDialog title="Időpont típusának módosítása" busy={savingEdit} onClose={closeType}>
          <div className="space-y-4">
            <div>
              <label htmlFor="slot-visit-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Időpont típusa
              </label>
              <select id="slot-visit-type"
                value={newAppointmentType || ''}
                onChange={(e) => setNewAppointmentType(e.target.value as AppointmentType || null)}
                className="form-input w-full"
              >
                <option value="">Nincs megadva</option>
                {APPOINTMENT_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap gap-2 justify-end">
              <button
                onClick={closeType}
                className="btn-secondary"
              >
                Mégse
              </button>
              <button
                onClick={handleSaveAppointmentType}
                className="btn-primary"
              >
                Mentés
              </button>
            </div>
          </div>
        </SlotDialog>
      )}
      {/* Modification Modal */}
      {modifyingAppointment && (
        <SlotDialog title="Időpont módosítása" busy={savingEdit} onClose={closeMove}>
          <div className="space-y-4">
            <div>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                <strong>Páciens:</strong> {oldVisit?.patientName || 'Név nélküli beteg'}<br />
                <strong>Jelenlegi időpont:</strong> {oldSlot ? slotDescription(oldSlot, oldVisit?.durationMinutes) : formatDateTime(modifyingAppointment.startTime)}
              </p>
            </div>
            <div>
              <label htmlFor="slot-replacement" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                Új időpont
              </label>
              <select id="slot-replacement"
                aria-label="Új időpont"
                value={newTimeSlotId}
                onChange={(e) => setNewTimeSlotId(e.target.value)}
                className="form-input w-full"
              >
                <option value="">Válasszon új időpontot...</option>
                {availableSlotsForModification.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slotDescription(slot)}
                  </option>
                ))}
              </select>
              {replacement && (
                <div className="mt-2 text-sm" role="status">
                  <strong>Új időpont:</strong> {slotDescription(replacement, oldVisit?.durationMinutes)}
                  {oldSlot?.userEmail !== replacement.userEmail && <p className="font-semibold">A kezelőorvos is változik.</p>}
                  {oldVisit?.durationMinutes && visitDuration(replacement.durationMinutes) !== oldVisit.durationMinutes && (
                    <p>Az idősáv {visitDuration(replacement.durationMinutes)} perces. A vizit időtartama változatlan.</p>
                  )}
                </div>
              )}
              {availableSlotsForModification.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">
                  Jelenleg nincs elérhető szabad időpont.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2 justify-end">
              <button
                onClick={closeMove}
                className="btn-secondary"
              >
                Mégse
              </button>
              <button
                onClick={handleSaveModification}
                disabled={!replacement || !oldVisit}
                className="btn-primary"
              >
                Módosítás mentése
              </button>
            </div>
          </div>
        </SlotDialog>
      )}
      <div className="flex justify-between items-center">
        <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">Szabad időpontok kezelése</h3>
        <button
          onClick={() => {
            setEditingSlot(null);
            setNewStartTime(null);
            setNewTeremszam('');
            setShowForm(!showForm);
          }}
          className="btn-primary flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          Új időpont
        </button>
      </div>

      {/* Szűrők */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <div>
          <label htmlFor="slot-address" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Cím
          </label>
          <select id="slot-address"
            value={ts.filterCim}
            onChange={(e) => ts.setFilterCim(e.target.value)}
            className="form-input w-full"
          >
            <option value="">Összes cím</option>
            {ts.uniqueCims.map(cim => (
              <option key={cim} value={cim}>{cim}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="slot-room" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Teremszám
          </label>
          <select id="slot-room"
            value={ts.filterTeremszam}
            onChange={(e) => ts.setFilterTeremszam(e.target.value)}
            className="form-input w-full"
          >
            <option value="">Összes terem</option>
            {ts.uniqueTeremszamok.map(terem => (
              <option key={terem} value={terem}>{terem}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="slot-dentist" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Fogpótlástanász
          </label>
          <select id="slot-dentist"
            value={ts.filterDentistName}
            onChange={(e) => ts.setFilterDentistName(e.target.value)}
            className="form-input w-full"
          >
            <option value="">Összes fogpótlástanász</option>
            {ts.uniqueDentists.map(dentist => (
              <option key={dentist} value={dentist}>{dentist}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="slot-status" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Státusz
          </label>
          <select id="slot-status"
            value={ts.filterStatus}
            onChange={(e) => ts.setFilterStatus(e.target.value as 'all' | 'available' | 'booked')}
            className="form-input w-full"
          >
            <option value="all">Összes</option>
            <option value="available">Szabad</option>
            <option value="booked">Lefoglalva</option>
          </select>
        </div>
        <div>
          <label htmlFor="slot-type" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
            Időpont típusa
          </label>
          <select id="slot-type"
            value={ts.filterAppointmentType === null ? 'null' : ts.filterAppointmentType}
            onChange={(e) => {
              const value = e.target.value;
              ts.setFilterAppointmentType(
                value === 'all' ? 'all' :
                value === 'null' ? null :
                value as AppointmentType
              );
            }}
            className="form-input w-full"
          >
            <option value="all">Összes típus</option>
            {APPOINTMENT_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            <option value="null">Nincs típus</option>
          </select>
        </div>
      </div>

      {/* Eredmények száma és törlés gomb */}
      <div className="flex justify-between items-center">
        <div className="text-sm text-gray-600 dark:text-gray-400">
          Összesen: {ts.filteredAndSortedSlots.length} időpont
          {ts.filteredAndSortedSlots.length !== ts.timeSlots.length && (
            <span> (szűrve: {ts.timeSlots.length} összesből)</span>
          )}
        </div>
        {ts.hasActiveFilters && (
          <button
            onClick={ts.clearFilters}
            className="text-sm text-blue-600 dark:text-blue-300 hover:text-blue-800"
          >
            Szűrők törlése
          </button>
        )}
      </div>

      {showForm && (
        <div className="card p-4">
          <h4 className="font-medium mb-4">
            {editingSlot ? 'Időpont szerkesztése' : 'Új időpont létrehozása'}
          </h4>
          <div className="space-y-4">
            {ts.userRole === 'admin' && (
              <div>
                <label htmlFor="slot-user" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Felhasználó
                </label>
                <select id="slot-user"
                  value={selectedUserId}
                  onChange={(e) => setSelectedUserId(e.target.value)}
                  className="form-input w-full"
                >
                  <option value="">Válasszon felhasználót...</option>
                  {ts.users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.email} ({user.role})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="space-y-4">
              <div className="flex gap-2">
                <div className="flex-1">
                  <label htmlFor="slot-start" className="form-label">Dátum és idő</label>
                  <DateTimePicker
                    id="slot-start"
                    selected={newStartTime}
                    onChange={(date: Date | null) => setNewStartTime(date)}
                    minDate={new Date()}
                    placeholder="Válasszon dátumot és időt"
                    className="form-input"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="slot-new-room" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Teremszám
                </label>
                <input id="slot-new-room"
                  type="text"
                  value={newTeremszam}
                  onChange={(e) => setNewTeremszam(digitsOnly(e.target.value))}
                  placeholder="Pl. 101"
                  className="form-input w-full"
                />
              </div>
              <div>
                <label htmlFor="slot-purpose" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Időpont célja
                </label>
                <select id="slot-purpose"
                  value={newSlotPurpose}
                  onChange={(e) => setNewSlotPurpose(e.target.value as SlotPurpose | '')}
                  className="form-input w-full"
                >
                  <option value="">Nincs megadva</option>
                  <option value="consult">Konzultáció</option>
                  <option value="work">Munkafázis</option>
                  <option value="control">Kontroll</option>
                  <option value="flexible">Rugalmas</option>
                </select>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={handleCreateTimeSlot}
                  className="btn-primary"
                >
                  Mentés
                </button>
                <button
                  onClick={() => {
                    setShowForm(false);
                    setNewStartTime(null);
                    setNewTeremszam('');
                    setSelectedUserId('');
                    setNewSlotPurpose('');
                    setEditingSlot(null);
                  }}
                  className="btn-secondary"
                >
                  Mégse
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Jövőbeli időpontok */}
      {ts.timeSlots.length > 0 && (ts.allFutureSlots.length > 0 || ts.allPastSlots.length === 0) && (
        <div className="card">
          <div className="flex justify-between items-center mb-4">
            <h4 className="text-lg font-semibold">Jövőbeli időpontok</h4>
            {ts.selectedAppointmentIds.size > 0 && (
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-600 dark:text-gray-400">
                  {ts.selectedAppointmentIds.size} időpont kijelölve
                </span>
                <button
                  onClick={() => {
                    setShowBulkEditModal(true);
                    setBulkAppointmentType(null);
                  }}
                  className="btn-primary flex items-center gap-2 text-sm"
                >
                  <Edit2 className="w-4 h-4" />
                  Kijelöltek módosítása
                </button>
                <button
                  onClick={ts.clearSelection}
                  className="btn-secondary text-sm"
                >
                  Kijelölés törlése
                </button>
              </div>
            )}
          </div>
          {ts.futureSlots.length === 0 ? (
            <div className="text-center py-8">
              <Calendar className="w-12 h-12 text-gray-400 dark:text-gray-500 mx-auto mb-4" />
              <p className="text-gray-500 dark:text-gray-400">Nincs jövőbeli időpont.</p>
            </div>
          ) : (
            <>
              {renderTimeSlotTable(ts.futureSlots, false)}
              <SlotPagination label="Jövőbeli időpontok" count={ts.allFutureSlots.length} page={ts.futurePage}
                total={ts.futureTotalPages} onPage={ts.setFuturePage} />
            </>
          )}
        </div>
      )}

      {/* Elmúlt időpontok */}
      {ts.allPastSlots.length > 0 && (
        <div className="card">
          <button
            onClick={() => ts.setShowPastSlots(!ts.showPastSlots)}
            className="flex items-center justify-between w-full mb-4 text-left"
          >
            <h4 className="text-lg font-semibold text-gray-600 dark:text-gray-400">
              Elmúlt időpontok ({ts.allPastSlots.length})
            </h4>
            {ts.showPastSlots ? (
              <ChevronUp className="w-5 h-5 text-gray-400 dark:text-gray-500" />
            ) : (
              <ChevronDown className="w-5 h-5 text-gray-400 dark:text-gray-500" />
            )}
          </button>
          {ts.showPastSlots && (
            <>
              {ts.pastSlots.length === 0 ? (
                <div className="text-center py-8">
                  <Calendar className="w-12 h-12 text-gray-400 dark:text-gray-500 mx-auto mb-4" />
                  <p className="text-gray-500 dark:text-gray-400">Nincs elmúlt időpont ezen az oldalon.</p>
                </div>
              ) : (
                renderTimeSlotTable(ts.pastSlots, true)
              )}
              <SlotPagination label="Elmúlt időpontok" count={ts.allPastSlots.length} page={ts.pastPage}
                total={ts.pastTotalPages} onPage={ts.setPastPage} />
            </>
          )}
        </div>
      )}

      {ts.timeSlots.length === 0 && (
        <div className="card">
          <div className="text-center py-8">
            <Calendar className="w-12 h-12 text-gray-400 dark:text-gray-500 mx-auto mb-4" />
            <p className="text-gray-500 dark:text-gray-400">Még nincs létrehozva időpont.</p>
          </div>
        </div>
      )}
    </div>
  );
}
