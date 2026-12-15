'use client';

import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Calendar,
  Clock,
  Download,
  User,
  Trash2,
  Edit2,
  X,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Clock as ClockIcon,
} from 'lucide-react';
import { NotificationNotice, type NotificationNoticeData } from './appointments/NotificationNotice';
import { canCancelAppointment, canMoveAppointment, canDownloadCalendar } from '@/lib/appointment-actions';
import { Patient } from '@/lib/types';
import { formatDateTime } from '@/lib/dateUtils';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface TimeSlot {
  id: string;
  startTime: string;
  status: 'available' | 'booked';
  cim?: string | null;
  teremszam?: string | null;
  userEmail?: string;
  dentistName?: string | null;
}

interface Appointment {
  id: string;
  patientId: string;
  timeSlotId: string;
  startTime: string;
  previousStartTime?: string | null;
  patientName: string | null;
  patientTaj: string | null;
  dentistEmail: string;
  appointmentStatus?: 'cancelled_by_doctor' | 'cancelled_by_patient' | 'completed' | 'no_show' | null;
  completionNotes?: string | null;
  isLate?: boolean;
  appointmentType?: 'elso_konzultacio' | 'munkafazis' | 'kontroll' | null;
}

interface PaginationInfo {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface AppointmentBookingProps {
  patientId?: string | null;
  onBookingComplete?: () => void;
}

// ---------------------------------------------------------------------------
// Component
//
// Normál (azonnali) időpontfoglalás és a lefoglalt időpontok kezelése.
// A feltételes időpont-ajánlatok (korábban `mode === 'conditional'`) a
// ConditionalAppointmentOffers komponensbe kerültek (WP-1.4).
// ---------------------------------------------------------------------------

export function AppointmentBooking({
  patientId: propPatientId,
  onBookingComplete,
}: AppointmentBookingProps = {}) {
  // ---- Shared state ----
  const [availableSlots, setAvailableSlots] = useState<TimeSlot[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedPatient, setSelectedPatient] = useState<string>('');
  const [selectedSlot, setSelectedSlot] = useState<string>('');
  const isLoadingRef = useRef(false);
  const [notice, setNotice] = useState<NotificationNoticeData | null>(null);

  // ---- Appointments state ----
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [appointmentsPagination, setAppointmentsPagination] = useState<PaginationInfo | null>(null);
  const [appointmentsPage, setAppointmentsPage] = useState<number>(1);
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  const [newTimeSlotId, setNewTimeSlotId] = useState<string>('');
  const [editingStatus, setEditingStatus] = useState<Appointment | null>(null);
  const [statusForm, setStatusForm] = useState<{
    appointmentStatus: 'cancelled_by_doctor' | 'cancelled_by_patient' | 'completed' | 'no_show' | null;
    completionNotes: string;
    isLate: boolean;
  }>({
    appointmentStatus: null,
    completionNotes: '',
    isLate: false,
  });

  // =========================================================================
  // Data loading
  // =========================================================================

  const loadAvailableSlots = useCallback(async () => {
    try {
      let allSlots: TimeSlot[] = [];
      let page = 1;
      let hasMore = true;
      const limit = 100;
      const maxPages = 100;

      while (hasMore && page <= maxPages) {
        const response = await fetch(
          `/api/time-slots?page=${page}&limit=${limit}`,
          { credentials: 'include' },
        );
        if (response.ok) {
          const data = await response.json();
          const slots = data.timeSlots || [];
          allSlots = [...allSlots, ...slots];

          const pagination = data.pagination;
          if (pagination && page >= pagination.totalPages) {
            hasMore = false;
          } else if (slots.length < limit) {
            hasMore = false;
          } else {
            page++;
          }
        } else {
          hasMore = false;
        }
      }

      const now = new Date();
      const fourHoursFromNow = new Date(now.getTime() - 4 * 60 * 60 * 1000);
      const futureSlots = allSlots.filter(
        (slot: TimeSlot) => new Date(slot.startTime) >= fourHoursFromNow,
      );
      setAvailableSlots(futureSlots);
    } catch (error) {
      console.error('Error loading time slots:', error);
    }
  }, []);

  const loadPatients = useCallback(async () => {
    if (propPatientId) return;

    try {
      const response = await fetch('/api/patients', { credentials: 'include' });
      if (response.ok) {
        const data = await response.json();
        setPatients(data.patients || []);
      }
    } catch (error) {
      console.error('Error loading patients:', error);
    }
  }, [propPatientId]);

  // Load all appointments with pagination
  const loadAppointments = useCallback(
    async (page: number = 1) => {
      try {
        const response = await fetch(`/api/appointments?page=${page}&limit=50`, {
          credentials: 'include',
        });
        if (response.ok) {
          const data = await response.json();
          setAppointments(data.appointments || []);
          setAppointmentsPagination(data.pagination || null);
        }
      } catch (error) {
        console.error('Error loading appointments:', error);
      }
    },
    [],
  );

  const loadData = useCallback(async () => {
    if (isLoadingRef.current) return;

    try {
      isLoadingRef.current = true;
      setLoading(true);
      await Promise.all([loadAvailableSlots(), loadAppointments(appointmentsPage), loadPatients()]);
    } finally {
      setLoading(false);
      isLoadingRef.current = false;
    }
  }, [loadAvailableSlots, loadAppointments, loadPatients, appointmentsPage]);

  // =========================================================================
  // Effects
  // =========================================================================

  useEffect(() => {
    setNotice(null);
    if (propPatientId) setSelectedPatient(propPatientId);
  }, [propPatientId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    loadAppointments(appointmentsPage);
  }, [appointmentsPage, loadAppointments]);

  // =========================================================================
  // Handlers
  // =========================================================================

  const handleBookAppointment = useCallback(async () => {
    if (!selectedPatient || !selectedSlot) {
      alert('Kérjük, válasszon beteget és időpontot!');
      return;
    }
    if (!confirm('Biztosan le szeretné foglalni ezt az időpontot?')) return;

    try {
      const response = await fetch('/api/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          patientId: selectedPatient,
          timeSlotId: selectedSlot,
          createdVia: 'patient_form',
        }),
      });
      if (response.ok) {
        await loadData();
        setSelectedPatient('');
        setSelectedSlot('');
        onBookingComplete?.();
        alert('Időpont sikeresen lefoglalva!');
      } else {
        const data = await response.json();
        alert(data.error || 'Hiba történt az időpont foglalásakor');
      }
    } catch (error) {
      console.error('Error booking appointment:', error);
      alert('Hiba történt az időpont foglalásakor');
    }
  }, [selectedPatient, selectedSlot, loadData, onBookingComplete]);

  const handleDownloadCalendar = useCallback(async (appointmentId: string) => {
    try {
      const response = await fetch(`/api/appointments/${appointmentId}/calendar.ics`, {
        credentials: 'include',
      });
      if (response.ok) {
        const blob = await response.blob();
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `appointment-${appointmentId}.ics`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(url);
        document.body.removeChild(a);
      } else {
        alert('Hiba történt a naptár fájl letöltésekor');
      }
    } catch (error) {
      console.error('Error downloading calendar:', error);
      alert('Hiba történt a naptár fájl letöltésekor');
    }
  }, []);

  const handleCancelAppointment = useCallback(
    async (appointmentId: string, patientId: string) => {
      if (!confirm('Biztosan le szeretné mondani ezt az időpontot?')) return;

      try {
        const response = await fetch(`/api/appointments/${appointmentId}`, {
          method: 'DELETE',
          credentials: 'include',
        });
        if (response.ok) {
          await loadData();
          const { notifications } = await response.json().catch(() => ({}));
          setNotice({ patientId, result: 'Időpont lemondva.', notifications });
        } else {
          const data = await response.json();
          alert(data.error || 'Hiba történt az időpont lemondásakor');
        }
      } catch (error) {
        console.error('Error cancelling appointment:', error);
        alert('Hiba történt az időpont lemondásakor');
      }
    },
    [loadData],
  );

  const handleModifyAppointment = useCallback((appointment: Appointment) => {
    setEditingAppointment(appointment);
    setNewTimeSlotId('');
  }, []);

  const handleSaveModification = useCallback(async () => {
    if (!editingAppointment || !newTimeSlotId) {
      alert('Kérjük, válasszon új időpontot!');
      return;
    }
    if (!confirm('Biztosan módosítani szeretné ezt az időpontot?')) return;

    try {
      const response = await fetch(`/api/appointments/${editingAppointment.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ timeSlotId: newTimeSlotId }),
      });
      if (response.ok) {
        await loadData();
        setEditingAppointment(null);
        setNewTimeSlotId('');
        const { notifications } = await response.json().catch(() => ({}));
        setNotice({ patientId: editingAppointment.patientId, result: 'Időpont módosítva.', notifications });
      } else {
        const data = await response.json();
        alert(data.error || 'Hiba történt az időpont módosításakor');
      }
    } catch (error) {
      console.error('Error modifying appointment:', error);
      alert('Hiba történt az időpont módosításakor');
    }
  }, [editingAppointment, newTimeSlotId, loadData]);

  const handleEditStatus = useCallback((appointment: Appointment) => {
    setEditingStatus(appointment);
    setStatusForm({
      appointmentStatus: appointment.appointmentStatus || null,
      completionNotes: appointment.completionNotes || '',
      isLate: appointment.isLate || false,
    });
  }, []);

  const handleSaveStatus = useCallback(async () => {
    if (!editingStatus) return;

    if (statusForm.appointmentStatus === 'completed' && !statusForm.completionNotes.trim()) {
      alert('A "mi történt?" mező kitöltése kötelező sikeresen teljesült időpont esetén.');
      return;
    }

    try {
      const response = await fetch(`/api/appointments/${editingStatus.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          appointmentStatus: statusForm.appointmentStatus,
          completionNotes: statusForm.appointmentStatus === 'completed' ? statusForm.completionNotes : null,
          isLate: statusForm.isLate,
        }),
      });
      if (response.ok) {
        await loadData();
        setEditingStatus(null);
        setStatusForm({ appointmentStatus: null, completionNotes: '', isLate: false });
        alert('Időpont státusza sikeresen frissítve!');
      } else {
        const data = await response.json();
        alert(data.error || 'Hiba történt az időpont státuszának frissítésekor');
      }
    } catch (error) {
      console.error('Error updating appointment status:', error);
      alert('Hiba történt az időpont státuszának frissítésekor');
    }
  }, [editingStatus, statusForm, loadData]);

  const getStatusLabel = useCallback(
    (status: Appointment['appointmentStatus'], isLate?: boolean) => {
      if (isLate) {
        return { label: 'Késett', color: 'text-orange-600 dark:text-orange-300', bgColor: 'bg-orange-50 dark:bg-orange-950/40', icon: ClockIcon };
      }
      switch (status) {
        case 'cancelled_by_doctor':
          return { label: 'Lemondta az orvos', color: 'text-red-600 dark:text-red-300', bgColor: 'bg-red-50 dark:bg-red-950/40', icon: XCircle };
        case 'cancelled_by_patient':
          return { label: 'Lemondta a beteg', color: 'text-red-600 dark:text-red-300', bgColor: 'bg-red-50 dark:bg-red-950/40', icon: XCircle };
        case 'completed':
          return { label: 'Sikeresen teljesült', color: 'text-green-600 dark:text-green-300', bgColor: 'bg-green-50 dark:bg-green-950/40', icon: CheckCircle2 };
        case 'no_show':
          return { label: 'Nem jelent meg', color: 'text-red-600 dark:text-red-300', bgColor: 'bg-red-50 dark:bg-red-950/40', icon: AlertCircle };
        default:
          return null;
      }
    },
    [],
  );

  // =========================================================================
  // Derived / memoised values
  // =========================================================================

  const availableSlotsOnly = useMemo(
    () => availableSlots.filter((slot) => slot.status === 'available'),
    [availableSlots],
  );

  const availableSlotsForModification = useMemo(
    () => availableSlotsOnly.filter((slot) => !editingAppointment || slot.id !== editingAppointment.timeSlotId),
    [availableSlotsOnly, editingAppointment],
  );

  // =========================================================================
  // Loading state
  // =========================================================================

  const noticePanel = <NotificationNotice notice={notice} dismiss={() => setNotice(null)} />;
  if (loading) {
    return (
      <div className="card text-center py-8">
        {noticePanel}
        <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
      </div>
    );
  }

  // =========================================================================
  // JSX
  // =========================================================================

  return (
    <div className="space-y-6">
      {noticePanel}
      {/* ================================================================= */}
      {/* Modals                                              */}
      {/* ================================================================= */}

      {editingStatus && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 max-w-md w-full mx-4 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">Időpont státusz szerkesztése</h3>
              <button
                onClick={() => {
                  setEditingStatus(null);
                  setStatusForm({ appointmentStatus: null, completionNotes: '', isLate: false });
                }}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                  <strong>Beteg:</strong> {editingStatus.patientName || 'Név nélküli'}
                </p>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  <AppointmentDateTime appointment={editingStatus} label="Időpont:" />
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Státusz</label>
                <select
                  value={statusForm.appointmentStatus || ''}
                  onChange={(e) => {
                    const value = e.target.value || null;
                    setStatusForm({
                      ...statusForm,
                      appointmentStatus: value as any,
                      completionNotes: value === 'completed' ? statusForm.completionNotes : '',
                    });
                  }}
                  className="form-input w-full"
                >
                  <option value="">Nincs státusz (normál időpont)</option>
                  <option value="cancelled_by_doctor">Lemondta az orvos</option>
                  <option value="cancelled_by_patient">Lemondta a beteg</option>
                  <option value="completed">Sikeresen teljesült</option>
                  <option value="no_show">Nem jelent meg</option>
                </select>
              </div>
              {statusForm.appointmentStatus === 'completed' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                    Mi történt? <span className="text-red-600 dark:text-red-300">*</span>
                  </label>
                  <textarea
                    value={statusForm.completionNotes}
                    onChange={(e) => setStatusForm({ ...statusForm, completionNotes: e.target.value })}
                    className="form-input w-full"
                    rows={3}
                    placeholder="Rövid leírás arról, hogy mi történt az időpont során..."
                  />
                </div>
              )}
              <div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={statusForm.isLate}
                    onChange={(e) => setStatusForm({ ...statusForm, isLate: e.target.checked })}
                    className="form-checkbox"
                  />
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Késett a beteg</span>
                </label>
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => {
                    setEditingStatus(null);
                    setStatusForm({ appointmentStatus: null, completionNotes: '', isLate: false });
                  }}
                  className="btn-secondary"
                >
                  Mégse
                </button>
                <button onClick={handleSaveStatus} className="btn-primary">
                  Mentés
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {editingAppointment && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 max-w-md w-full mx-4">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100">Időpont módosítása</h3>
              <button
                onClick={() => {
                  setEditingAppointment(null);
                  setNewTimeSlotId('');
                }}
                className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
                  <strong>Beteg:</strong> {editingAppointment.patientName || 'Név nélküli'}
                </p>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  <AppointmentDateTime appointment={editingAppointment} label="Jelenlegi időpont:" />
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Új időpont</label>
                <select
                  value={newTimeSlotId}
                  onChange={(e) => setNewTimeSlotId(e.target.value)}
                  className="form-input w-full"
                >
                  <option value="">Válasszon új időpontot...</option>
                  {availableSlotsForModification.map((slot) => (
                    <option key={slot.id} value={slot.id}>
                      {formatDateTime(slot.startTime)}
                      {` - ${slot.cim || '1088 Budapest, Szentkirályi utca 47'}`}
                      {slot.teremszam ? ` (Terem: ${slot.teremszam})` : ''}
                    </option>
                  ))}
                </select>
                {availableSlotsForModification.length === 0 && (
                  <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">Jelenleg nincs elérhető szabad időpont.</p>
                )}
              </div>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => {
                    setEditingAppointment(null);
                    setNewTimeSlotId('');
                  }}
                  className="btn-secondary"
                >
                  Mégse
                </button>
                <button onClick={handleSaveModification} disabled={!newTimeSlotId} className="btn-primary">
                  Módosítás mentése
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* Booking form                                        */}
      {/* ================================================================= */}

      {(
        <div className="card p-6">
          <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4">Új időpont foglalása</h3>
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Beteg</label>
              <select
                value={selectedPatient}
                onChange={(e) => setSelectedPatient(e.target.value)}
                className="form-input w-full"
              >
                <option value="">Válasszon beteget...</option>
                {patients.map((patient) => (
                  <option key={patient.id} value={patient.id}>
                    {patient.nev || 'Név nélküli'} {patient.taj ? `(${patient.taj})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Szabad időpont</label>
              <select
                value={selectedSlot}
                onChange={(e) => setSelectedSlot(e.target.value)}
                className="form-input w-full"
              >
                <option value="">Válasszon időpontot...</option>
                {availableSlotsOnly.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {formatDateTime(slot.startTime)}
                    {slot.dentistName ? ` - ${slot.dentistName}` : ''}
                    {slot.cim ? ` - ${slot.cim}` : ''}
                    {slot.teremszam ? ` (Terem: ${slot.teremszam})` : ''}
                  </option>
                ))}
              </select>
              {availableSlotsOnly.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-2">Jelenleg nincs elérhető szabad időpont.</p>
              )}
            </div>
            <button
              onClick={handleBookAppointment}
              disabled={!selectedPatient || !selectedSlot}
              className="btn-primary w-full"
            >
              Időpont foglalása
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* Appointments table                                  */}
      {/* ================================================================= */}

      {(
        <div className="card">
          <h3 className="text-xl font-bold text-gray-900 dark:text-gray-100 mb-4">Lefoglalt időpontjaim</h3>
          {appointments.length === 0 ? (
            <div className="text-center py-8">
              <Calendar className="w-12 h-12 text-gray-400 dark:text-gray-500 mx-auto mb-4" />
              <p className="text-gray-500 dark:text-gray-400">Még nincs lefoglalt időpont.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
                <thead className="bg-gray-50 dark:bg-gray-800/60">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Beteg</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Időpont</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Fogpótlástanász</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Státusz</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Műveletek</th>
                  </tr>
                </thead>
                <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-800">
                  {appointments.map((appointment) => (
                    <tr key={appointment.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <User className="w-4 h-4 text-gray-400 dark:text-gray-500 mr-2" />
                          <div>
                            <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                              {appointment.patientName || 'Név nélküli'}
                            </div>
                            {appointment.patientTaj && (
                              <div className="text-sm text-gray-500 dark:text-gray-400">TAJ: {appointment.patientTaj}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center">
                          <Clock className="w-4 h-4 text-gray-400 dark:text-gray-500 mr-2" />
                          <span className="text-sm text-gray-900 dark:text-gray-100"><AppointmentDateTime appointment={appointment} /></span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span className="text-sm text-gray-500 dark:text-gray-400">{appointment.dentistEmail}</span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {(() => {
                          const statusInfo = getStatusLabel(appointment.appointmentStatus, appointment.isLate);
                          if (statusInfo) {
                            const StatusIcon = statusInfo.icon;
                            return (
                              <div className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md ${statusInfo.bgColor}`}>
                                <StatusIcon className={`w-4 h-4 ${statusInfo.color}`} />
                                <span className={`text-xs font-medium ${statusInfo.color}`}>{statusInfo.label}</span>
                              </div>
                            );
                          }
                          return <span className="text-xs text-gray-400 dark:text-gray-500">-</span>;
                        })()}
                        {appointment.appointmentStatus === 'completed' && appointment.completionNotes && (
                          <div className="text-xs text-gray-600 dark:text-gray-400 mt-1" title={appointment.completionNotes}>
                            {appointment.completionNotes.length > 50
                              ? `${appointment.completionNotes.substring(0, 50)}...`
                              : appointment.completionNotes}
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                        <div className="flex items-center justify-end gap-3">
                          {canDownloadCalendar(appointment) && (<button
                            onClick={() => handleDownloadCalendar(appointment.id)}
                            className="text-blue-600 dark:text-blue-300 hover:text-blue-900 flex items-center gap-1"
                            title="Naptár fájl letöltése"
                          >
                            <Download className="w-4 h-4" />
                            .ics
                          </button>)}
                          <button
                            onClick={() => handleEditStatus(appointment)}
                            className="text-purple-600 dark:text-purple-300 hover:text-purple-900 flex items-center gap-1"
                            title="Státusz szerkesztése"
                          >
                            <Edit2 className="w-4 h-4" />
                            Státusz
                          </button>
                          {canMoveAppointment(appointment) && (<button
                            onClick={() => handleModifyAppointment(appointment)}
                            className="text-amber-600 dark:text-amber-300 hover:text-amber-900 flex items-center gap-1"
                            title="Időpont módosítása"
                          >
                            <Edit2 className="w-4 h-4" />
                            Módosítás
                          </button>)}
                          {canCancelAppointment(appointment) && (<button
                            onClick={() => handleCancelAppointment(appointment.id, appointment.patientId)}
                            className="text-red-600 dark:text-red-300 hover:text-red-900 flex items-center gap-1"
                            title="Időpont lemondása"
                          >
                            <Trash2 className="w-4 h-4" />
                            Lemondás
                          </button>)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {appointmentsPagination && appointmentsPagination.totalPages > 1 && (
            <div className="mt-4 px-6 py-3 flex items-center justify-between border-t border-gray-200 dark:border-gray-800">
              <div className="text-sm text-gray-600 dark:text-gray-400">
                Oldal {appointmentsPagination.page} / {appointmentsPagination.totalPages} (összesen{' '}
                {appointmentsPagination.total} időpont)
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setAppointmentsPage((prev) => Math.max(1, prev - 1))}
                  disabled={appointmentsPagination.page === 1}
                  className={`px-3 py-2 rounded-md text-sm font-medium ${
                    appointmentsPagination.page === 1
                      ? 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                      : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50 border border-gray-300 dark:border-gray-700'
                  }`}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="flex items-center gap-1">
                  {Array.from({ length: Math.min(5, appointmentsPagination.totalPages) }, (_, i) => {
                    let pageNum: number;
                    if (appointmentsPagination.totalPages <= 5) {
                      pageNum = i + 1;
                    } else if (appointmentsPagination.page <= 3) {
                      pageNum = i + 1;
                    } else if (appointmentsPagination.page >= appointmentsPagination.totalPages - 2) {
                      pageNum = appointmentsPagination.totalPages - 4 + i;
                    } else {
                      pageNum = appointmentsPagination.page - 2 + i;
                    }
                    return (
                      <button
                        key={pageNum}
                        onClick={() => setAppointmentsPage(pageNum)}
                        className={`px-3 py-2 rounded-md text-sm font-medium ${
                          appointmentsPagination.page === pageNum
                            ? 'bg-blue-600 text-white'
                            : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50 border border-gray-300 dark:border-gray-700'
                        }`}
                      >
                        {pageNum}
                      </button>
                    );
                  })}
                </div>
                <button
                  onClick={() =>
                    setAppointmentsPage((prev) => Math.min(appointmentsPagination.totalPages, prev + 1))
                  }
                  disabled={appointmentsPagination.page === appointmentsPagination.totalPages}
                  className={`px-3 py-2 rounded-md text-sm font-medium ${
                    appointmentsPagination.page === appointmentsPagination.totalPages
                      ? 'bg-gray-100 dark:bg-gray-800 text-gray-400 dark:text-gray-500 cursor-not-allowed'
                      : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50 border border-gray-300 dark:border-gray-700'
                  }`}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
