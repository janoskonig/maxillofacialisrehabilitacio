'use client';

import Link from 'next/link';
import { CalendarPlus } from 'lucide-react';
import { clinicDateKey, clinicTime } from '@/lib/datetime';
import { visitLabel, visitTime } from '@/lib/appointment-navigation';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { calendarStatus, type CalendarAppointment, type CalendarSlot } from '@/lib/calendar-view';

interface CalendarEventProps {
  appointment: CalendarAppointment;
  onClick?: () => void;
  compact?: boolean;
}

export function CalendarEvent({ appointment, onClick, compact = false }: CalendarEventProps) {
  const statusInfo = calendarStatus(appointment);
  const StatusIcon = statusInfo.Icon;
  const time = visitTime(appointment);
  const timeString = appointment.timePrecision === 'day' ? 'Pontos idő nem ismert' : time.from;
  const name = appointment.patientName || 'Név nélküli beteg';
  const label = visitLabel(appointment);
  const doctor = appointment.dentistName;
  return (
    <button type="button" data-status={statusInfo.key} onClick={e => { if (onClick) { e.stopPropagation(); onClick(); } }}
      title={[timeString, name, label, doctor, statusInfo.label].filter(Boolean).join(' · ')}
      className={`cf-event ${statusInfo.bgColor} ${statusInfo.borderColor} w-full min-h-11 text-left rounded-r hover:shadow-md [overflow-wrap:anywhere] ${compact ? 'border-l-2 px-1.5 py-1 text-xs' : 'border-l-4 px-3 py-3 text-sm'}`}>
      {appointment.timePrecision !== 'day' && (
        <PreviousAppointmentTime previousStartTime={appointment.previousStartTime} startTime={appointment.startTime} compact={compact} />
      )}
      <span className="flex flex-wrap gap-1 items-center font-semibold">
        {StatusIcon && <StatusIcon size={15} />}
        <span>{timeString}</span>
        {!compact && time.until && <span>– {time.until}</span>}
        <span className={compact ? 'sr-only' : 'ml-auto'}>{statusInfo.label}</span>
      </span>
      <span className="block font-semibold">{name}</span>
      {!compact && <span className="block">{label}</span>}
      {doctor && <span className={compact ? 'block truncate' : 'block'}>{doctor}</span>}
      {!compact && appointment.teremszam && <span>{appointment.teremszam}. terem</span>}
    </button>
  );
}

export function CalendarOpening({ slot }: { slot: CalendarSlot }) {
  const title = [clinicTime(slot.startTime), 'Szabad', slot.durationMinutes && slot.durationMinutes + ' perc',
    slot.dentistName || slot.dentistEmail, slot.teremszam && slot.teremszam + '. terem'].filter(Boolean).join(' · ');
  const search = new URLSearchParams({ slotId: slot.id, day: clinicDateKey(new Date(slot.startTime)) });
  return <Link href={'/time-slots?' + search} className="cf-opening"
    aria-label={title} title={title} prefetch={false}>
    <strong><CalendarPlus size={14} />{clinicTime(slot.startTime)}</strong>
    <span>Szabad{slot.durationMinutes && ' · ' + slot.durationMinutes + ' p'}</span>
    <span>{slot.dentistName || slot.dentistEmail}</span>
  </Link>;
}
