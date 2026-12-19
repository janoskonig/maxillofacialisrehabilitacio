'use client';

import { startOfWeek, endOfWeek, eachDayOfInterval, format, isSameDay } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarEvent, CalendarOpening } from './CalendarEvent';
import type { VirtualAppointmentItem } from './VirtualCalendarChip';
import { VirtualLane } from './VirtualLane';

import { clinicToday, groupCalendarHours, type CalendarAppointment as Appointment, type CalendarSlot } from '@/lib/calendar-view';

interface WeekViewProps {
  currentDate: Date;
  appointments?: Appointment[];
  appointmentsByDate: Record<string, Appointment[]>;
  slotsByDate?: Record<string, CalendarSlot[]>;
  virtualAppointmentsByDate?: Record<string, VirtualAppointmentItem[]>;
  includeVirtual?: boolean;
  onDateClick?: (date: Date) => void;
  onAppointmentClick?: (appointment: Appointment) => void;
}

export function WeekView({
  currentDate,
  appointmentsByDate,
  slotsByDate = {},
  virtualAppointmentsByDate = {},
  includeVirtual = false,
  onDateClick,
  onAppointmentClick,
}: WeekViewProps) {
  const todayDate = clinicToday();
  const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 }); // Monday
  const weekEnd = endOfWeek(currentDate, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: weekStart, end: weekEnd });

  // Collect all virtual items for the week
  const weekVirtualItems: VirtualAppointmentItem[] = [];
  if (includeVirtual) {
    const seen = new Set<string>();
    days.forEach((day) => {
      const dateKey = format(day, 'yyyy-MM-dd');
      (virtualAppointmentsByDate[dateKey] || []).forEach((v) => {
        if (!seen.has(v.virtualKey)) {
          seen.add(v.virtualKey);
          weekVirtualItems.push(v);
        }
      });
    });
  }

  const getAppointmentsForDate = (date: Date) => appointmentsByDate[format(date, 'yyyy-MM-dd')] || [];
  const columns = days.map(day => groupCalendarHours(getAppointmentsForDate(day)));
  const free = days.map(day => groupCalendarHours(slotsByDate[format(day, 'yyyy-MM-dd')] ?? []));
  const occupied = [...columns, ...free].flatMap(column => Array.from(column.keys()));
  const firstHour = Math.min(7, ...occupied);
  const lastHour = Math.max(17, ...occupied);
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, i) => i + firstHour);

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-x-auto">
      {/* On mobile, force a comfortable column width and scroll horizontally so the
          week stays readable instead of cramming 8 columns into the viewport. */}
      <div className="cf-week min-w-[760px]">
        {/* Virtual lane - top */}
        {includeVirtual && weekVirtualItems.length > 0 && (
          <VirtualLane items={weekVirtualItems} mode="week" weekDates={days} />
        )}

        {/* Day headers */}
        <div className="grid grid-cols-8 border-b border-gray-200 dark:border-gray-800 sticky top-0 bg-white dark:bg-gray-900 z-10">
          <div className="p-2 border-r border-gray-200 dark:border-gray-800"></div>
          {days.map((day) => {
            const isCurrentDay = isSameDay(day, todayDate);
            return (
              <div key={day.toISOString()} className="cf-date" data-today={isCurrentDay}>
                {onDateClick ? <button type="button" onClick={() => onDateClick(day)}
                  aria-label={format(day, 'yyyy. MMMM d., EEEE', { locale: hu })}>
                  <span>{format(day, 'EEE', { locale: hu })}</span><strong>{format(day, 'd')}</strong>
                </button> : format(day, 'EEEE, d.', { locale: hu })}
              </div>
            );
          })}
        </div>

        {/* Time slots */}
        {days.some(d=>getAppointmentsForDate(d).some(a=>a.timePrecision==='day'))&&<div className="grid grid-cols-8 border-b"><div className="p-2 text-xs">Pontos idő nélkül</div>{days.map(d=><div key={d.toISOString()} className="p-1 space-y-1 border-l">{getAppointmentsForDate(d).filter(a=>a.timePrecision==='day').map(a=><CalendarEvent key={a.id} appointment={a} compact onClick={()=>onAppointmentClick?.(a)}/>)}</div>)}</div>}
        {hours.map(hour => (
          <div key={hour} className="grid grid-cols-8 min-h-12 border-b border-gray-200 dark:border-gray-800">
            <div className="p-2 text-right text-xs text-gray-600 dark:text-gray-400">
              {String(hour).padStart(2, '0')}:00
            </div>
            {columns.map((column, i) => (
              <div
                key={i}
                className={`min-w-0 border-l border-gray-200 dark:border-gray-800 p-1 space-y-1 ${isSameDay(days[i], todayDate) ? 'cf-today' : ''}`}
              >
                {free[i].get(hour)?.map(slot => <CalendarOpening key={slot.id} slot={slot} />)}
                {column.get(hour)?.map(appointment => (
                  <CalendarEvent
                    key={appointment.id}
                    appointment={appointment}
                    onClick={() => onAppointmentClick?.(appointment)}
                    compact
                  />
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
