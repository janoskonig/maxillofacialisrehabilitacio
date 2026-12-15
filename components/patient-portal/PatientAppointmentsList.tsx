'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar, Clock, MapPin, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { BookingModal } from './BookingModal';
import { CancellationModal } from './CancellationModal';
import { AppointmentDateTime } from '@/components/appointments/AppointmentDateTime';
import { PortalAppointmentDecision } from './PortalAppointmentDecision';
import { PortalAppointmentBadge } from './PortalAppointmentBadge';
import { groupPatientAppointments } from '@/lib/patient-appointment-groups';

interface Appointment {
  id: string;
  startTime: string;
  previousStartTime?: string | null;
  cim: string | null;
  teremszam: string | null;
  dentistName: string | null;
  dentistEmail: string | null;
  appointmentStatus: string | null;
  approvalStatus: string | null;
  timeSlotId?: string;
}

interface TimeSlot {
  id: string;
  startTime: string;
  cim: string | null;
  teremszam: string | null;
  dentistName: string | null;
  dentistEmail: string | null;
}

export function PatientAppointmentsList() {
  const { push } = useRouter();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [availableSlots, setAvailableSlots] = useState<TimeSlot[]>([]);
  const [doctors, setDoctors] = useState<{ email: string; name: string }[]>([]);
  const [selectedDoctorEmail, setSelectedDoctorEmail] = useState<string | null>(null);
  const [slotsPage, setSlotsPage] = useState(1);
  const [slotsPagination, setSlotsPagination] = useState<{ page: number; limit: number; total: number; totalPages: number } | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [slotsFailed, setSlotsFailed] = useState(false);
  const [appointmentsFailed, setAppointmentsFailed] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<TimeSlot | null>(null);
  const [bookingLoading, setBookingLoading] = useState(false);
  const [cancellingAppointment, setCancellingAppointment] = useState<Appointment | null>(null);
  const [cancellationLoading, setCancellationLoading] = useState(false);
  
  // Pagination for past appointments
  const [pastAppointmentsPage, setPastAppointmentsPage] = useState(1);
  const ITEMS_PER_PAGE = 5;

  const fetchAppointments = useCallback(async () => {
    try {
      setLoading(true);
      setAppointmentsFailed(false);
      const response = await fetch('/api/patient-portal/appointments', { credentials: 'include', cache: 'no-store' });
      if (response.status === 401) {
        push('/patient-portal');
        return;
      }
      if (!response.ok) throw new Error('Az időpontok nem tölthetők be.');
      const data = await response.json();
      setAppointments(data.appointments || []);
    } catch (error) {
      console.error('Hiba az időpontok betöltésekor:', error);
      setAppointmentsFailed(true);
    } finally {
      setLoading(false);
    }
  }, [push]);

  const latestSlotRequest = useRef(0);
  const fetchAvailableSlots = useCallback(async () => {
    const version = ++latestSlotRequest.current;
    try {
      setLoadingSlots(true);
      setSlotsFailed(false);
      setAvailableSlots([]);
      setSlotsPagination(null);
      setSelectedSlot(null);
      const params = new URLSearchParams();
      if (selectedDoctorEmail) params.set('dentistEmail', selectedDoctorEmail);
      params.set('page', String(slotsPage));
      params.set('limit', '50');
      const response = await fetch(`/api/patient-portal/time-slots?${params}`, {
        credentials: 'include',
      });

      if (version !== latestSlotRequest.current) return;
      if (response.status === 401) {
        push('/patient-portal');
        return;
      }
      if (!response.ok) throw new Error('A szabad időpontok betöltése sikertelen.');

      const data = await response.json();
      if (version !== latestSlotRequest.current) return;
      setAvailableSlots(data.timeSlots || []);
      if (!selectedDoctorEmail) setDoctors(data.doctors || []);
      setSlotsPagination(data.pagination || null);
    } catch (error) {
      if (version === latestSlotRequest.current) setSlotsFailed(true);
    } finally {
      if (version === latestSlotRequest.current) setLoadingSlots(false);
    }
  }, [selectedDoctorEmail, slotsPage, push]);

  useEffect(() => { void fetchAppointments(); }, [fetchAppointments]);
  useEffect(() => { void fetchAvailableSlots(); }, [fetchAvailableSlots]);

  const handleBookSlot = (slot: TimeSlot) => {
    setSelectedSlot(slot);
  };

  const handleConfirmBooking = async () => {
    if (!selectedSlot || loadingSlots || slotsFailed || !availableSlots.includes(selectedSlot)) return;

    setBookingLoading(true);
    try {
      const response = await fetch('/api/patient-portal/appointments', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          timeSlotId: selectedSlot.id,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Hiba történt az időpont foglalásakor');
      }

      showToast('Időpont sikeresen lefoglalva!', 'success');
      setSelectedSlot(null);
      // Refresh both appointments and available slots
      await fetchAppointments();
      await fetchAvailableSlots();
    } catch (error) {
      console.error('Hiba az időpont foglalásakor:', error);
      showToast(
        error instanceof Error ? error.message : 'Hiba történt az időpont foglalásakor',
        'error'
      );
    } finally {
      setBookingLoading(false);
    }
  };

  const handleCancelAppointment = (appointment: Appointment) => {
    setCancellingAppointment(appointment);
  };

  const handleConfirmCancellation = async (cancellationReason: string) => {
    if (!cancellingAppointment) return;

    setCancellationLoading(true);
    try {
      const response = await fetch(`/api/patient-portal/appointments/${cancellingAppointment.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          cancellationReason,
          timeSlotId: cancellingAppointment.timeSlotId,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 409) {
          setCancellingAppointment(null);
          await fetchAppointments();
        }
        throw new Error(data.error || 'Hiba történt az időpont lemondásakor');
      }

      showToast('Időpont sikeresen lemondva!', 'success');
      setCancellingAppointment(null);
      await Promise.all([fetchAppointments(), fetchAvailableSlots()]);
    } catch (error) {
      console.error('Hiba az időpont lemondásakor:', error);
      showToast(
        error instanceof Error ? error.message : 'Hiba történt az időpont lemondásakor',
        'error'
      );
    } finally {
      setCancellationLoading(false);
    }
  };

  const { upcoming, history, undocumented } = groupPatientAppointments(appointments);
  const activeGroups = [
    { title: 'Következő időpontok', rows: upcoming.filter(a => a.approvalStatus !== 'pending') },
    { title: 'Válaszra váró időpontok', rows: upcoming.filter(a => a.approvalStatus === 'pending') },
  ];
  const pastAppointments = [...history, ...undocumented].sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));

  // Pagination calculations for past appointments
  const totalPastPages = Math.ceil(pastAppointments.length / ITEMS_PER_PAGE);
  const startIndex = (pastAppointmentsPage - 1) * ITEMS_PER_PAGE;
  const endIndex = startIndex + ITEMS_PER_PAGE;
  const paginatedPastAppointments = pastAppointments.slice(startIndex, endIndex);
  
  // Reset to page 1 when past appointments change
  useEffect(() => {
    if (pastAppointmentsPage > totalPastPages && totalPastPages > 0) {
      setPastAppointmentsPage(1);
    }
  }, [pastAppointments.length, pastAppointmentsPage, totalPastPages]);

  const refreshAfterDecision = async () => {
    await Promise.all([fetchAppointments(), fetchAvailableSlots()]);
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-medical-primary"></div>
        <span className="ml-3 text-gray-600 dark:text-gray-400">Betöltés...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex-1 min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <Calendar className="w-5 h-5 sm:w-6 sm:h-6 lg:w-8 lg:h-8 text-medical-primary flex-shrink-0" />
            Időpontok
          </h1>
          <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 mt-1 sm:mt-2">
            Itt találhatja az összes időpontját és foglalhat új időpontot.
          </p>
        </div>
      </div>

      {/* Upcoming Appointments */}
      {appointmentsFailed && (
        <div role="alert" className="card p-4">
          Az időpontok betöltése nem sikerült. {appointments.length > 0 && 'A megjelenített adatok elavultak lehetnek.'}
          <button type="button" className="btn-secondary ml-2" onClick={fetchAppointments}>Újrapróbálás</button>
        </div>
      )}
      {activeGroups.map(({ title, rows }) => rows.length > 0 && (
        <div key={title} className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
          <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:mb-4">
            {title}
          </h2>
          <div className="space-y-2 sm:space-y-3">
            {rows.map((appointment) => {
              return (
                <div
                  key={appointment.id}
                  className="p-3 sm:p-4 rounded-lg border border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50"
                >
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 sm:gap-2 mb-1.5 sm:mb-2 flex-wrap">
                        <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-gray-500 dark:text-gray-400 flex-shrink-0" />
                        <span className="font-semibold text-sm sm:text-base text-gray-900 dark:text-gray-100">
                          <AppointmentDateTime appointment={appointment} format="full" />
                        </span>
                        <PortalAppointmentBadge appointment={appointment} />
                      </div>
                      {appointment.dentistName && (
                        <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1 truncate">
                          Orvos: {appointment.dentistName}
                        </p>
                      )}
                      {(appointment.cim || appointment.teremszam) && (
                        <div className="flex items-center gap-1 text-xs sm:text-sm text-gray-600 dark:text-gray-400">
                          <MapPin className="w-3 h-3 flex-shrink-0" />
                          <span className="break-words">
                            {[appointment.cim, appointment.teremszam && `${appointment.teremszam}. terem`].filter(Boolean).join(' • ')}
                          </span>
                        </div>
                      )}
                    </div>
                    {!appointmentsFailed && !appointment.appointmentStatus && appointment.approvalStatus !== 'pending' && appointment.approvalStatus !== 'rejected' && (
                      <button
                        onClick={() => handleCancelAppointment(appointment)}
                        className="bg-red-600 hover:bg-red-700 text-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 sm:gap-2 flex-shrink-0 w-full sm:w-auto justify-center"
                      >
                        <X className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                        <span className="hidden sm:inline">Lemondás</span>
                        <span className="sm:hidden">Lemond</span>
                      </button>
                    )}
                  </div>
                  {!appointmentsFailed && appointment.approvalStatus === 'pending' && !appointment.appointmentStatus && (
                    <div className="mt-3">
                      <PortalAppointmentDecision appointment={appointment} onRefresh={refreshAfterDecision} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      ))}

      {/* Past Appointments */}
      {pastAppointments.length > 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
          <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:mb-4">
            Korábbi és lezárt időpontok ({pastAppointments.length})
          </h2>
          <div className="space-y-2 sm:space-y-3">
            {paginatedPastAppointments.map((appointment) => {
              return (
                <div
                  key={appointment.id}
                  className="p-3 sm:p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60"
                >
                  <div className="flex items-start justify-between gap-2 sm:gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 sm:gap-2 mb-1.5 sm:mb-2 flex-wrap">
                        <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-gray-400 dark:text-gray-500 flex-shrink-0" />
                        <span className="font-semibold text-sm sm:text-base text-gray-700 dark:text-gray-300">
                          <AppointmentDateTime appointment={appointment} format="full" />
                        </span>
                        <PortalAppointmentBadge appointment={appointment} />
                      </div>
                      {appointment.dentistName && (
                        <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1 truncate">
                          Orvos: {appointment.dentistName}
                        </p>
                      )}
                      {(appointment.cim || appointment.teremszam) && (
                        <div className="flex items-center gap-1 text-xs sm:text-sm text-gray-600 dark:text-gray-400">
                          <MapPin className="w-3 h-3 flex-shrink-0" />
                          <span className="break-words">
                            {[appointment.cim, appointment.teremszam && `${appointment.teremszam}. terem`].filter(Boolean).join(' • ')}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          
          {/* Pagination */}
          {totalPastPages > 1 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-4 sm:mt-6 pt-3 sm:pt-4 border-t border-gray-200 dark:border-gray-800">
              <div className="text-xs sm:text-sm text-gray-600 dark:text-gray-400">
                {startIndex + 1}-{Math.min(endIndex, pastAppointments.length)} / {pastAppointments.length} időpont
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  aria-label="Előző oldal"
                  onClick={() => setPastAppointmentsPage(prev => Math.max(1, prev - 1))}
                  disabled={pastAppointmentsPage === 1}
                  className="px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  <span className="hidden xs:inline">Előző</span>
                </button>
                <div className="flex flex-wrap items-center gap-0.5 sm:gap-1">
                  {Array.from({ length: totalPastPages }, (_, i) => i + 1).map((page) => (
                    <button
                      key={page}
                      onClick={() => setPastAppointmentsPage(page)}
                      className={`px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium rounded-md ${
                        page === pastAppointmentsPage
                          ? 'bg-medical-primary text-white'
                          : 'text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/50'
                      }`}
                    >
                      {page}
                    </button>
                  ))}
                </div>
                <button
                  aria-label="Következő oldal"
                  onClick={() => setPastAppointmentsPage(prev => Math.min(totalPastPages, prev + 1))}
                  disabled={pastAppointmentsPage === totalPastPages}
                  className="px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
                >
                  <span className="hidden xs:inline">Következő</span>
                  <ChevronRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Empty State */}
      {!appointmentsFailed && appointments.length === 0 && (
        <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-8 sm:p-12 text-center">
          <Calendar className="w-12 h-12 sm:w-16 sm:h-16 mx-auto mb-3 sm:mb-4 text-gray-300" />
          <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
            Nincsenek időpontok
          </h3>
          <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400">
            Még nincs rögzített időpontja.
            {!loadingSlots && !slotsFailed && availableSlots.length > 0 && ' Foglaljon időpontot az alábbi szabad időpontok közül.'}
          </p>
        </div>
      )}

      {/* Available Time Slots Section - Last Section */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3 sm:mb-4">
          <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100">
            Szabad időpontok
          </h2>
          {doctors.length > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <span className="text-gray-600 dark:text-gray-400">Orvos:</span>
              <select
                value={selectedDoctorEmail ?? ''}
                onChange={(e) => {
                  setLoadingSlots(true);
                  setSlotsPage(1);
                  setSelectedDoctorEmail(e.target.value || null);
                }}
                className="border border-gray-300 dark:border-gray-700 rounded-md px-2 py-1.5 text-gray-900 dark:text-gray-100 bg-white dark:bg-gray-900 min-w-[160px]"
              >
                <option value="">Összes orvos</option>
                {doctors.map((d) => (
                  <option key={d.email} value={d.email}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {loadingSlots ? (
          <div className="flex items-center justify-center py-8">
            <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-medical-primary"></div>
            <span className="ml-3 text-gray-600 dark:text-gray-400">Betöltés...</span>
          </div>
        ) : slotsFailed ? (
          <div role="alert" className="flex flex-wrap gap-3 items-center">
            A szabad időpontok betöltése nem sikerült.
            <button type="button" className="btn-secondary" onClick={fetchAvailableSlots}>Újrapróbálás</button>
          </div>
        ) : availableSlots.length > 0 ? (
          <div className="space-y-2 sm:space-y-3">
            {availableSlots.map((slot) => {
              const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
              const displayCim = slot.cim || DEFAULT_CIM;
              return (
                <div
                  key={slot.id}
                  className="p-3 sm:p-4 rounded-lg border-l-4 border-green-500 bg-white dark:bg-gray-900 hover:bg-green-50 dark:hover:bg-green-950/40 transition-colors"
                >
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 sm:gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-1.5 sm:gap-2 mb-1.5 sm:mb-2 flex-wrap">
                        <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-green-600 dark:text-green-300 flex-shrink-0" />
                        <span className="font-semibold text-sm sm:text-base text-gray-900 dark:text-gray-100">
                          <AppointmentDateTime appointment={{ startTime: slot.startTime }} format="full" />
                        </span>
                      </div>
                      {slot.dentistName && (
                        <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1 truncate">
                          Orvos: {slot.dentistName}
                        </p>
                      )}
                      <div className="flex items-center gap-1 text-xs sm:text-sm text-gray-600 dark:text-gray-400">
                        <MapPin className="w-3 h-3 flex-shrink-0" />
                        <span className="break-words">
                          {displayCim}
                          {slot.teremszam && ` • ${slot.teremszam}. terem`}
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => handleBookSlot(slot)}
                      className="bg-green-600 hover:bg-green-700 text-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm font-medium transition-colors flex-shrink-0 w-full sm:w-auto justify-center"
                    >
                      Foglalás
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-6 sm:py-8">
            <Calendar className="w-10 h-10 sm:w-12 sm:h-12 mx-auto mb-2 sm:mb-3 text-gray-300" />
            <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400">
              Jelenleg nincs elérhető szabad időpont.{' '}
              {selectedDoctorEmail ? 'Válasszon másik orvost, vagy ' : ''}
              <a className="text-medical-primary underline" href="/patient-portal/messages">
                {selectedDoctorEmail ? 'írjon a rendelőnek' : 'Írjon a rendelőnek'}
              </a>.
            </p>
          </div>
        )}
        {!loadingSlots && !slotsFailed && slotsPagination && slotsPagination.totalPages > 1 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-4 sm:mt-6 pt-3 sm:pt-4 border-t border-gray-200 dark:border-gray-800">
            <div className="text-xs sm:text-sm text-gray-600 dark:text-gray-400">
              {(slotsPagination.page - 1) * slotsPagination.limit + 1}-
              {Math.min(slotsPagination.page * slotsPagination.limit, slotsPagination.total)} / {slotsPagination.total} időpont
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                aria-label="Előző oldal"
                onClick={() => setSlotsPage((prev) => Math.max(1, prev - 1))}
                disabled={slotsPagination.page === 1}
                className="px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
              >
                <ChevronLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                <span className="hidden xs:inline">Előző</span>
              </button>
              <div className="flex flex-wrap items-center gap-0.5 sm:gap-1">
                {Array.from({ length: slotsPagination.totalPages }, (_, i) => i + 1).map((page) => (
                  <button
                    key={page}
                    onClick={() => setSlotsPage(page)}
                    className={`px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium rounded-md ${
                      page === slotsPagination.page
                        ? 'bg-medical-primary text-white'
                        : 'text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/50'
                    }`}
                  >
                    {page}
                  </button>
                ))}
              </div>
              <button
                aria-label="Következő oldal"
                onClick={() => setSlotsPage((prev) => Math.min(slotsPagination.totalPages, prev + 1))}
                disabled={slotsPagination.page === slotsPagination.totalPages}
                className="px-2 sm:px-3 py-1 sm:py-1.5 text-xs sm:text-sm font-medium text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-700 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800/50 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1"
              >
                <span className="hidden xs:inline">Következő</span>
                <ChevronRight className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Booking Modal */}
      {selectedSlot && (
        <BookingModal
          timeSlot={selectedSlot}
          onConfirm={handleConfirmBooking}
          onCancel={() => setSelectedSlot(null)}
          loading={bookingLoading}
        />
      )}

      {/* Cancellation Modal */}
      {cancellingAppointment && (
        <CancellationModal
          appointment={cancellingAppointment}
          onConfirm={handleConfirmCancellation}
          onCancel={() => setCancellingAppointment(null)}
          loading={cancellationLoading}
        />
      )}
    </div>
  );
}
