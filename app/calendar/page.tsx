'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { CalendarView } from '@/components/CalendarView';
import { AppShell } from '@/components/layout/AppShell';
import { Download, X, Calendar, ArrowRight, Plus } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { useModalA11y } from '@/hooks/useModalA11y';
import { visitLabel, appointmentChartHref, visitTime } from '@/lib/appointment-navigation';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import Link from 'next/link';

interface Appointment {
  id: string;
  startTime: string;
  previousStartTime?: string | null;
  timePrecision?:'day'|'exact'|null;
  occurredOn?:string|null;
  patientName: string | null;
  patientTaj: string | null;
  dentistEmail: string;
  dentistName?: string | null;
  appointmentStatus?: 'cancelled_by_doctor' | 'cancelled_by_patient' | 'completed' | 'no_show' | null;
  isLate?: boolean;
  cim?: string | null;
  teremszam?: string | null;
  patientId?: string;
  episodeId?: string | null;
  typeLabel?: string | null;
  appointmentType?: string | null;
  durationMinutes?: number | null;
  phaseLabels?: string[];
}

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
  const canBook = currentUser && currentUser.role !== 'technikus';
  return (
    <AppShell title="Naptár" maxWidth="xl" actions={<>
      {(currentUser?.role === 'admin' || currentUser?.role === 'fogpótlástanász') && <Link href="/time-slots" className="btn-secondary px-3 inline-flex gap-2 items-center"><Calendar size={16}/>Szabad sávok</Link>}
      {canBook && <button className="btn-primary px-3 inline-flex items-center gap-2" onClick={() => window.dispatchEvent(new Event('maxrehab:book'))}><Plus size={16}/>Új időpont</button>}
    </>}>
      <CalendarView onAppointmentClick={select}/>
      {visit && time && (
        <div className="fixed inset-0 z-[80] flex justify-end items-end sm:items-stretch bg-slate-950/40" onClick={e => { if (e.target === e.currentTarget) select(null); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="selected-appointment-title" ref={dialog} tabIndex={-1}
            className="w-full sm:max-w-md max-h-[92dvh] sm:max-h-[100dvh] bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-none p-5 sm:p-7 pb-[max(1.5rem,env(safe-area-inset-bottom))] overflow-auto shadow-xl [overflow-wrap:anywhere]">
            <div className="flex items-center justify-between mb-5">
              <h2 id="selected-appointment-title" className="font-semibold">Időpont részletei</h2>
              <button aria-label="Bezárás" className="mobile-touch-target grid place-items-center" onClick={() => select(null)}><X size={20}/></button>
            </div>
            <h3 className="text-xl font-bold">{visit.patientName || 'Név nélküli beteg'}</h3>
            {visit.patientTaj && <p className="text-sm mt-1">TAJ ••• ••• {visit.patientTaj.slice(-3)}</p>}
            <section className="p-4 my-5 bg-[#e7f6f1] text-[#00574e] dark:bg-teal-950 dark:text-teal-100 rounded-xl">
              {visit.timePrecision !== 'day' && (
                <PreviousAppointmentTime previousStartTime={visit.previousStartTime} startTime={visit.startTime} />
              )}
              <p>{visit.occurredOn || new Date(visit.startTime).toLocaleDateString('hu-HU',{timeZone:'Europe/Budapest', dateStyle:'long'})}</p>
              <p className="font-bold text-lg">{visit.timePrecision === 'day' ? 'Pontos idő nem ismert' : time.from + (time.until ? ' – ' + time.until + ' · ' + visit.durationMinutes + ' perc' : '')}</p>
              <p className="text-sm">{getAppointmentStatusDisplay(visit.appointmentStatus, visit.isLate).label}</p>
            </section>
            <p className="font-semibold">{visitLabel(visit)}</p>
            <p className="text-sm my-2">{[visit.dentistName || visit.dentistEmail, visit.cim, visit.teremszam && visit.teremszam + '. terem'].filter(Boolean).join(' · ')}</p>
            <div className="grid gap-3 mt-6">
              {visit.patientId && <Link href={appointmentChartHref({ ...visit, patientId:visit.patientId })} className="btn-primary flex items-center justify-center gap-2"><ArrowRight size={17}/>Betegkarton megnyitása</Link>}
              {canBook && visit.patientId && <Link href={`/patients/${visit.patientId}/stages?statusAppointmentId=${encodeURIComponent(visit.id)}${visit.episodeId ? '&episodeId=' + encodeURIComponent(visit.episodeId) : ''}#gyors-foglalas`} className="btn-secondary text-center">Időpont kezelése</Link>}
              <button onClick={() => handleDownloadCalendar(visit.id)} className="btn-secondary flex items-center gap-2 justify-center"><Download size={17}/>Naptárfájl letöltése</button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
