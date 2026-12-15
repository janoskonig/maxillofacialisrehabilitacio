'use client';

import { visitLabel, visitTime } from '@/lib/appointment-navigation';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { calendarStatus, type CalendarAppointment } from '@/lib/calendar-view';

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
    <button type="button" onClick={e => { if (onClick) { e.stopPropagation(); onClick(); } }}
      title={[timeString, name, label, doctor, statusInfo.label].filter(Boolean).join(' · ')}
      className={`${statusInfo.bgColor} ${statusInfo.borderColor} w-full min-h-11 text-left rounded-r hover:shadow-md [overflow-wrap:anywhere] ${compact ? 'border-l-2 px-1.5 py-1 text-xs' : 'border-l-4 px-3 py-3 text-sm'}`}>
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
