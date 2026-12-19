'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { CalendarView } from '@/components/CalendarView';
import { AppShell } from '@/components/layout/AppShell';
import { ArrowRight, CalendarClock, CalendarDays, Download, ListTree, MapPin, Stethoscope, X } from 'lucide-react';
import { FlowNav } from '@/components/treatment-flow/FlowNav';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { appointmentManagementHref, appointmentChartHref, visitLabel, visitTime } from '@/lib/appointment-navigation';
import { appointmentDateLabel } from '@/lib/appointment-date-label';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { useToast } from '@/contexts/ToastContext';
import Link from 'next/link';
import { useModalA11y } from '@/hooks/useModalA11y';
import { canDownloadCalendar } from '@/lib/appointment-actions';

import { calendarStatus, type CalendarAppointment as Appointment } from '@/lib/calendar-view';

export default function CalendarPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    const checkAuth = async () => {
      const user = await getCurrentUser();
      if (!user) {
        router.push('/login');
        return;
      }
      setCurrentUser(user);
      setAuthorized(true);
      setLoading(false);
    };
    checkAuth();
  }, [router]);

  const select = (appointment: Appointment | null) => {
    setSelectedAppointment(appointment);
    const url = new URL(window.location.href);
    if (appointment) url.searchParams.set('appointmentId', appointment.id);
    else url.searchParams.delete('appointmentId');
    window.history.replaceState(window.history.state, '', url);
  };
  const dialog = useModalA11y({ active: Boolean(selectedAppointment), onClose: () => select(null) });

  const handleDownloadCalendar = async (appointmentId: string) => {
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
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        showToast('Naptár fájl letöltve', 'success');
      } else {
        showToast('Hiba történt a letöltés során', 'error');
      }
    } catch (error) {
      console.error('Error downloading calendar:', error);
      showToast('Hiba történt a letöltés során', 'error');
    }
  };

  if (loading || !authorized) return <p role="status" className="p-6">Naptár betöltése…</p>;
  const visit = selectedAppointment;
  const time = visit && visitTime(visit);
  const canManageSlots = currentUser?.role === 'admin' || currentUser?.role === 'fogpótlástanász';
  const canPlan = !currentUser?.restrictedView && (canManageSlots || currentUser?.role === 'beutalo_orvos');
  const patient = visit?.patientId;
  const close = () => select(null);

  return (
    <AppShell authenticatedUser={currentUser ?? undefined} title="Naptár" backTo="/" maxWidth="full">
      <FlowNav active="calendar" canManageSlots={canManageSlots} canPlan={canPlan} />
      <CalendarView onAppointmentClick={select} canManageSlots={canManageSlots} canPlan={canPlan} canSelectPatients={canManageSlots && canPlan} />
      {visit && (
        <div className="cf-workspace cf-overlay" onClick={close}>
          <div ref={dialog} tabIndex={-1} role="dialog" aria-labelledby="calendar-detail-heading"
            aria-modal="true" className="cf-module cf-detail" onClick={event => event.stopPropagation()}>
            <div className="cf-head">
              <span className="cf-symbol"><CalendarClock /></span>
              <div className="min-w-0 flex-1">
                <h2 id="calendar-detail-heading">{visit.patientName || 'Név nélküli beteg'}</h2>
                {visit.patientTaj && <p>TAJ ••• ••• {visit.patientTaj.slice(-3)}</p>}
              </div>
              <button type="button" className="cf-control" aria-label="Bezárás" onClick={close}><X size={18} /></button>
            </div>
            <div className="cf-details">
              <span className="cf-badge">{calendarStatus(visit).label}</span>
              <strong>{visitLabel(visit)}</strong>
              {visit.timePrecision !== 'day' && <PreviousAppointmentTime previousStartTime={visit.previousStartTime} startTime={visit.startTime} />}
              <p><CalendarDays />{appointmentDateLabel(visit)}{time?.until && ' – ' + time.until + ' · ' + visit.durationMinutes + ' perc'}</p>
              <p><Stethoscope />{visit.dentistName || visit.dentistEmail}</p>
              {(visit.cim || visit.teremszam) && <p><MapPin />
                {[visit.cim, visit.teremszam && visit.teremszam + '. terem'].filter(Boolean).join(' · ')}
              </p>}
            </div>
            <div className="cf-detail-actions">
              {patient && <Link className="cf-control cf-primary" href={appointmentChartHref({ ...visit, patientId: patient })}>
                <ArrowRight />Betegkarton megnyitása
              </Link>}
              {patient && canPlan && !visit.patientDeceased && (
                <Link prefetch={false} className="cf-control" href={appointmentManagementHref({ ...visit, patientId: patient })}>
                  <CalendarClock />Időpont kezelése
                </Link>
              )}
              {patient && canPlan && !visit.patientDeceased && (
                <Link className="cf-control" href={treatmentPlannerHref(patient, visit.episodeId, visit.workPhaseId)}>
                  <ListTree />Kezelési terv
                </Link>
              )}
              {canDownloadCalendar(visit) && <button type="button" className="cf-control" onClick={() => handleDownloadCalendar(visit.id)}>
                <Download />Naptár letöltése
              </button>}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
