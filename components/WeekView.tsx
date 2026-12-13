'use client';

import { startOfWeek, endOfWeek, eachDayOfInterval, format, isToday } from 'date-fns';
import { hu } from 'date-fns/locale';
import { budapestHour } from '@/lib/datetime';
import { CalendarEvent } from './CalendarEvent';
import { VirtualLane } from './VirtualLane';

interface Appointment {
  id: string;
  startTime: string;
  timePrecision?: 'day'|'exact'|null;
  patientName: string | null;
  patientTaj: string | null;
  dentistEmail: string;
  dentistName?: string | null;
  appointmentStatus?: 'cancelled_by_doctor' | 'cancelled_by_patient' | 'completed' | 'no_show' | null;
  isLate?: boolean;
  cim?: string | null;
  teremszam?: string | null;
}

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

  const bookedHours = appointments.filter(a => a.timePrecision !== 'day').map(a => budapestHour(new Date(a.startTime)));
  const startHour = Math.min(7, ...bookedHours);
  const hours = Array.from({ length: Math.max(17, ...bookedHours) - startHour + 1 }, (_, i) => i + startHour);

  const getAppointmentsForDate = (date: Date): Appointment[] => {
    const dateKey = format(date, 'yyyy-MM-dd');
    return appointmentsByDate[dateKey] || [];
  };

  const getAppointmentsForHour = (date: Date, hour: number): Appointment[] => {
    const dayAppointments = getAppointmentsForDate(date);
    return dayAppointments.filter((apt) => {
      if(apt.timePrecision==='day')return false;
      const aptDate = new Date(apt.startTime);
      return budapestHour(aptDate) === hour;
    });
  };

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
            const isCurrentDay = isToday(day);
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
        <div className="grid grid-cols-8">
          {/* Hour labels */}
          <div className="border-r border-gray-200 dark:border-gray-800">
            {hours.map((hour) => (
              <div
                key={hour}
                className="h-16 border-b border-gray-200 dark:border-gray-800 p-1 text-xs text-gray-500 dark:text-gray-400 text-right pr-2"
              >
                {hour.toString().padStart(2, '0')}:00
              </div>
            ))}
          </div>

          {/* Day columns */}
          {days.map((day) => {
            const isCurrentDay = isToday(day);
            return (
              <div
                key={day.toISOString()}
                className={`border-r border-gray-200 dark:border-gray-800 ${
                  isCurrentDay ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                }`}
              >
                {hours.map((hour) => {
                  const hourAppointments = getAppointmentsForHour(day, hour);
                  return (
                    <div
                      key={`${day.toISOString()}-${hour}`}
                      className="h-16 border-b border-gray-200 dark:border-gray-800 p-1 space-y-0.5"
                    >
                      {hourAppointments.map((appointment) => (
                        <CalendarEvent
                          key={appointment.id}
                          appointment={appointment}
                          onClick={() => onAppointmentClick?.(appointment)}
                          compact
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
