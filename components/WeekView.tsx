'use client';

import { startOfWeek, endOfWeek, eachDayOfInterval, format, isSameDay } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarEvent } from './CalendarEvent';
import { VirtualLane } from './VirtualLane';

import { clinicToday, groupCalendarHours, type CalendarAppointment as Appointment } from '@/lib/calendar-view';

interface WeekViewProps {
  currentDate: Date;
  appointments: Appointment[];
  appointmentsByDate: Record<string, Appointment[]>;
  virtualAppointmentsByDate?: Record<string, any[]>;
  includeVirtual?: boolean;
  onAppointmentClick?: (appointment: Appointment) => void;
}

export function WeekView({
  currentDate,
  appointments,
  appointmentsByDate,
  virtualAppointmentsByDate = {},
  includeVirtual = false,
  onAppointmentClick,
}: WeekViewProps) {
  const todayDate = clinicToday();
  const weekStart = startOfWeek(currentDate, { weekStartsOn: 1 }); // Monday
  const weekEnd = endOfWeek(currentDate, { weekStartsOn: 1 });
  const days = eachDayOfInterval({ start: weekStart, end: weekEnd });

  // Collect all virtual items for the week
  const weekVirtualItems: any[] = [];
  if (includeVirtual) {
    const seen = new Set<string>();
    days.forEach((day) => {
      const dateKey = format(day, 'yyyy-MM-dd');
      (virtualAppointmentsByDate[dateKey] || []).forEach((v: any) => {
        if (!seen.has(v.virtualKey)) {
          seen.add(v.virtualKey);
          weekVirtualItems.push(v);
        }
      });
    });
  }

  const getAppointmentsForDate = (date: Date) => appointmentsByDate[format(date, 'yyyy-MM-dd')] || [];
  const columns = days.map(day => groupCalendarHours(getAppointmentsForDate(day)));
  const occupied = columns.flatMap(column => Array.from(column.keys()));
  const firstHour = Math.min(7, ...occupied);
  const lastHour = Math.max(17, ...occupied);
  const hours = Array.from({ length: lastHour - firstHour + 1 }, (_, i) => i + firstHour);

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 overflow-x-auto">
      {/* On mobile, force a comfortable column width and scroll horizontally so the
          week stays readable instead of cramming 8 columns into the viewport. */}
      <div className="min-w-[760px]">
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
              <div
                key={day.toISOString()}
                className={`p-2 text-center border-r border-gray-200 dark:border-gray-800 ${
                  isCurrentDay ? 'bg-blue-50 dark:bg-blue-950/40' : 'bg-gray-50 dark:bg-gray-800/60'
                }`}
              >
                <div className="text-xs font-medium text-gray-600 dark:text-gray-400">
                  {format(day, 'EEEE', { locale: hu })}
                </div>
                <div
                  className={`text-lg font-bold ${
                    isCurrentDay ? 'text-blue-600 dark:text-blue-400' : 'text-gray-900 dark:text-gray-100'
                  }`}
                >
                  {format(day, 'd')}
                </div>
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {format(day, 'MMM', { locale: hu })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Time slots */}
        {days.some(d=>getAppointmentsForDate(d).some(a=>a.timePrecision==='day'))&&<div className="grid grid-cols-8 border-b"><div className="p-2 text-xs">Pontos idő nélkül</div>{days.map(d=><div key={d.toISOString()} className="p-1 space-y-1 border-l">{getAppointmentsForDate(d).filter(a=>a.timePrecision==='day').map(a=><CalendarEvent key={a.id} appointment={a} compact onClick={()=>onAppointmentClick?.(a)}/>)}</div>)}</div>}
        {hours.map(hour => (
          <div key={hour} className="grid grid-cols-8 min-h-16 border-b border-gray-200 dark:border-gray-800">
            <div className="p-2 text-right text-xs text-gray-600 dark:text-gray-400">
              {String(hour).padStart(2, '0')}:00
            </div>
            {columns.map((column, i) => (
              <div
                key={i}
                className={`min-w-0 border-l border-gray-200 dark:border-gray-800 p-1 space-y-1 ${isSameDay(days[i], todayDate) ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''}`}
              >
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
