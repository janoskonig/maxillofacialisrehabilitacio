'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Calendar, Clock, User, MessageCircle, MapPin, Mail, FileText, ClipboardList } from 'lucide-react';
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
  appointmentStatus: string | null;
  approvalStatus: string | null;
  approvalToken?: string | null;
}

interface Patient {
  id: string;
  nev: string | null;
  taj: string | null;
  email: string | null;
  telefonszam: string | null;
  szuletesiDatum: string | null;
  nem: string | null;
  cim: string | null;
  varos: string | null;
  iranyitoszam: string | null;
}

export function PortalDashboard() {
  const { push } = useRouter();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [unreadMessageCount, setUnreadMessageCount] = useState<number | null>(null);
  const [ohipPending, setOhipPending] = useState<boolean | null>(null);
  const [ohipTimepointLabel, setOhipTimepointLabel] = useState<string | null>(null);
  const [openTaskCount, setOpenTaskCount] = useState<number | null>(null);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      setOhipPending(null);
      setOpenTaskCount(null);
      setUnreadMessageCount(null);

      const [patientRes, appointmentsRes] = await Promise.all([
        fetch('/api/patient-portal/patient', { credentials: 'include' }),
        fetch('/api/patient-portal/appointments', { credentials: 'include', cache: 'no-store' }),
      ]);

      if (patientRes.status === 401 || appointmentsRes.status === 401) {
        push('/patient-portal');
        return;
      }

      if (!patientRes.ok) {
        setLoadError('A páciens adatait most nem sikerült betölteni. Kérjük, próbálja újra.');
        return;
      }

      if (!appointmentsRes.ok) {
        setLoadError('Az időpontokat most nem sikerült betölteni. Kérjük, próbálja újra.');
        return;
      }

      const patientData = await patientRes.json();
      const appointmentsData = await appointmentsRes.json();

      setPatient(patientData.patient);
      setAppointments(appointmentsData.appointments || []);

      // Fetch OHIP status
      try {
        const [ohipRes, stagesRes] = await Promise.all([
          fetch('/api/patient-portal/ohip14', { credentials: 'include' }),
          fetch('/api/patient-portal/stages/current', { credentials: 'include' }),
        ]);
        if (ohipRes.ok && stagesRes.ok) {
          const ohipData = await ohipRes.json();
          const stagesData = await stagesRes.json();
          const cs = stagesData.currentStage;
          const stageCode = cs?.stageCode ?? null;
          const dd = cs?.deliveryDate ? new Date(cs.deliveryDate) : null;
          const completedTps = (ohipData.responses || []).map((r: any) => r.timepoint);

          const { getTimepointAvailability } = await import('@/lib/ohip14-timepoint-stage');
          const { ohip14TimepointOptions } = await import('@/lib/types');
          const pending = ohip14TimepointOptions.find((tp) => {
            const avail = getTimepointAvailability(tp.value, stageCode, dd);
            return avail.allowed && !completedTps.includes(tp.value);
          });
          setOhipPending(!!pending);
          setOhipTimepointLabel(pending ? `${pending.label} – ${pending.description}` : null);
        }
      } catch (error) {
        console.error('Error fetching OHIP status:', error);
      }

      try {
        const tasksRes = await fetch('/api/patient-portal/tasks', { credentials: 'include' });
        if (tasksRes.ok) {
          const tasksData = await tasksRes.json();
          setOpenTaskCount((tasksData.items || []).length);
        }
      } catch {
        setOpenTaskCount(null);
      }

      // Fetch unread message count
      if (patientData.patient?.id) {
        try {
          const messagesRes = await fetch(`/api/messages?patientId=${patientData.patient.id}`, {
            headers: { 'X-Chat-Portal': '1' },
            credentials: 'include',
          });
          if (messagesRes.ok) {
            const messagesData = await messagesRes.json();
            const unread = (messagesData.messages || []).filter(
              (m: any) => m.senderType === 'doctor' && !m.readAt
            ).length;
            setUnreadMessageCount(unread);
          }
        } catch (error) {
          console.error('Error fetching messages:', error);
        }
      }
    } catch (error) {
      console.error('Error fetching dashboard data:', error);
      setLoadError(
        'Az adatok betöltése nem sikerült. Kérjük, ellenőrizze az internetkapcsolatot, majd próbálja újra.'
      );
    } finally {
      setLoading(false);
    }
  }, [push]);

  useEffect(() => { void fetchData(); }, [fetchData]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-medical-primary"></div>
        <span className="ml-3 text-gray-600 dark:text-gray-400">Betöltés...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div role="alert" className="bg-white dark:bg-gray-900 rounded-lg border border-amber-200 dark:border-amber-800 p-4 sm:p-6">
        <h1 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-2">
          Az áttekintés nem tölthető be
        </h1>
        <p className="text-sm sm:text-base text-gray-700 dark:text-gray-300 mb-4">{loadError}</p>
        <button type="button" onClick={() => void fetchData()} className="btn-primary px-4 py-2.5">
          Újrapróbálás
        </button>
      </div>
    );
  }

  const nextAppointment = groupPatientAppointments(appointments).upcoming[0];

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Welcome */}
      <div>
        <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold text-gray-900 dark:text-gray-100">
          Üdvözöljük, {patient?.nev || 'Páciens'}!
        </h1>
        <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 mt-1 sm:mt-2">
          Itt találhatja az időpontjait, dokumentumait és egyéb információit.
        </p>
      </div>

      {/* Feladataim összefoglaló */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
              <ClipboardList className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
              Feladataim
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              {openTaskCount === null
                ? 'A nyitott feladatok száma nem érhető el.'
                : openTaskCount === 0
                  ? 'Jelenleg nincs nyitott feladat.'
                  : `${openTaskCount} nyitott feladat.`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => push('/patient-portal/tasks')}
            className="btn-primary text-sm sm:text-base px-4 py-2.5 w-full sm:w-auto"
          >
            Megnyitás
          </button>
        </div>
      </div>

      {/* Patient Basic Info */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4 flex items-center gap-2">
          <User className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
          Alapadatok
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1">Név</p>
            <p className="text-sm sm:text-base font-semibold text-gray-900 dark:text-gray-100">{patient?.nev || '-'}</p>
          </div>
          <div>
            <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1 flex items-center gap-1">
              <Mail className="w-3.5 h-3.5" />
              Email cím
            </p>
            <p className="text-sm sm:text-base font-semibold text-gray-900 dark:text-gray-100">{patient?.email || '-'}</p>
          </div>
          <div>
            <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-1">TAJ szám</p>
            <p className="text-sm sm:text-base font-semibold text-gray-900 dark:text-gray-100">{patient?.taj || '-'}</p>
          </div>
        </div>
      </div>

      {/* Next visit, including offers still awaiting the patient's response. */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
          <div className="flex flex-wrap gap-2 items-center justify-between mb-3 sm:mb-4">
            <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
              <Calendar className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
              Következő időpont
            </h2>
            <a
              href="/patient-portal/appointments"
              className="text-xs sm:text-sm text-medical-primary hover:underline whitespace-nowrap"
            >
              Összes megtekintése
            </a>
          </div>

          {!nextAppointment ? (
            <p className="text-sm text-gray-600 dark:text-gray-400">Nincs közelgő időpontja.</p>
          ) : <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
            <div className="flex items-start justify-between gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 sm:gap-2 mb-2 flex-wrap">
                  <Clock className="w-4 h-4 sm:w-5 sm:h-5 text-gray-500 dark:text-gray-400 flex-shrink-0" />
                  <span className="font-semibold text-base sm:text-lg text-gray-900 dark:text-gray-100">
                    <AppointmentDateTime appointment={nextAppointment} format="full" />
                  </span>
                  <PortalAppointmentBadge appointment={nextAppointment} />
                </div>
                {nextAppointment.dentistName && (
                  <p className="text-sm sm:text-base text-gray-700 dark:text-gray-300 mb-1">
                    <span className="font-medium">Orvos:</span> {nextAppointment.dentistName}
                  </p>
                )}
                {(nextAppointment.cim || nextAppointment.teremszam) && (
                  <div className="flex items-center gap-1 text-sm sm:text-base text-gray-600 dark:text-gray-400">
                    <MapPin className="w-4 h-4 flex-shrink-0" />
                    <span>
                      {[nextAppointment.cim, nextAppointment.teremszam && `${nextAppointment.teremszam}. terem`].filter(Boolean).join(' • ')}
                    </span>
                  </div>
                )}
                {nextAppointment.approvalStatus === 'pending' && (
                  <div className="mt-3 pt-3 border-t border-gray-300 dark:border-gray-700">
                    <PortalAppointmentDecision appointment={nextAppointment} onRefresh={fetchData} />
                  </div>
                )}
              </div>
            </div>
          </div>}
      </div>

      {/* Messages Card */}
      <div className="mobile-card">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <MessageCircle className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
            Üzenetek
          </h2>
          {unreadMessageCount !== null && unreadMessageCount > 0 && (
            <span className="px-2 py-1 text-xs font-semibold text-white bg-red-500 rounded-full">
              {unreadMessageCount}
            </span>
          )}
        </div>
        <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 mb-4">
          {unreadMessageCount === null ? 'Az olvasatlan üzenetek száma nem érhető el.' : unreadMessageCount > 0
            ? `${unreadMessageCount} olvasatlan üzenet`
            : 'Nincs olvasatlan üzenet'}
        </p>
        <button
          onClick={() => push('/patient-portal/messages')}
          className="btn-primary w-full sm:w-auto flex items-center gap-2 text-sm sm:text-base px-4 sm:px-6 py-2 sm:py-2.5 mobile-touch-target justify-center"
        >
          <MessageCircle className="w-4 h-4 sm:w-5 sm:h-5" />
          Üzenetek megtekintése
        </button>
      </div>

      {/* OHIP-14 Card */}
      <div className="mobile-card">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1 flex items-center gap-2">
              <ClipboardList className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
              OHIP-14 Kérdőív
            </h2>
            {ohipPending ? (
              <p className="text-sm sm:text-base text-amber-700 dark:text-amber-300 font-medium">
                Kitöltendő kérdőív: {ohipTimepointLabel}
              </p>
            ) : (
              <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400">
                {ohipPending === null ? 'A kérdőív állapota nem érhető el.' : 'Jelenleg nincs kitöltendő kérdőív'}
              </p>
            )}
          </div>
          {ohipPending && (
            <button
              onClick={() => push('/patient-portal/ohip14')}
              className="btn-primary flex items-center gap-2 text-sm sm:text-base px-4 sm:px-6 py-2 sm:py-2.5 w-full sm:w-auto mobile-touch-target justify-center"
            >
              <ClipboardList className="w-4 h-4 sm:w-5 sm:h-5" />
              Kérdőív kitöltése
            </button>
          )}
        </div>
      </div>

      {/* Document Upload Button */}
      <div className="mobile-card">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-1 flex items-center gap-2">
              <FileText className="w-4 h-4 sm:w-5 sm:h-5 text-medical-primary" />
              Dokumentumok
            </h2>
            <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400">
              Töltse fel a szükséges dokumentumokat (OP, önarckép, zárójelentés, ambuláns lap)
            </p>
          </div>
          <button
            onClick={() => push('/patient-portal/documents')}
            className="btn-primary flex items-center gap-2 text-sm sm:text-base px-4 sm:px-6 py-2 sm:py-2.5 w-full sm:w-auto mobile-touch-target justify-center"
          >
            <FileText className="w-4 h-4 sm:w-5 sm:h-5" />
            Dokumentumok feltöltése
          </button>
        </div>
      </div>
    </div>
  );
}
