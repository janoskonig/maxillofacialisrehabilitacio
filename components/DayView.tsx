'use client';

import { format, isToday, startOfWeek, endOfWeek, eachDayOfInterval } from 'date-fns';
import { hu } from 'date-fns/locale';
import { budapestHour } from '@/lib/datetime';
import { CalendarEvent } from './CalendarEvent';
import { VirtualLane } from './VirtualLane';

interface Appointment {
  id: string;
  startTime: string;
  previousStartTime?: string | null;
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

interface DayViewProps {
  currentDate: Date;
  appointments: Appointment[];
  appointmentsByDate: Record<string, Appointment[]>;
  virtualAppointmentsByDate?: Record<string, any[]>;
  includeVirtual?: boolean;
  onAppointmentClick?: (appointment: Appointment) => void;
}

export function DayView({
  currentDate,
  appointments,
  appointmentsByDate,
  virtualAppointmentsByDate = {},
  includeVirtual = false,
  onAppointmentClick,
}: DayViewProps) {
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const dateKey = format(currentDate, 'yyyy-MM-dd');
  const dayAppointments = appointmentsByDate[dateKey] || [];
  const dayVirtualItems = includeVirtual ? (virtualAppointmentsByDate[dateKey] || []) : [];
  const isCurrentDay = isToday(currentDate);

  // Group appointments by hour
  const appointmentsByHour: Record<number, Appointment[]> = {};
  dayAppointments.forEach((appointment) => {
    if(appointment.timePrecision==='day')return;
    const hour = budapestHour(new Date(appointment.startTime));
    if (!appointmentsByHour[hour]) {
      appointmentsByHour[hour] = [];
    }
    appointmentsByHour[hour].push(appointment);
  });

  // Sort appointments within each hour by minute
  Object.keys(appointmentsByHour).forEach((hour) => {
    appointmentsByHour[parseInt(hour)].sort((a, b) => {
      const aMinute = new Date(a.startTime).getMinutes();
      const bMinute = new Date(b.startTime).getMinutes();
      return aMinute - bMinute;
    });
  });

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800">
      {/* Virtual lane - top */}
      {includeVirtual && dayVirtualItems.length > 0 && (
        <VirtualLane items={dayVirtualItems} mode="day" dateKey={dateKey} />
      )}

      {/* Day header */}
      <div className={`p-3 sm:p-4 border-b border-gray-200 dark:border-gray-800 ${isCurrentDay ? 'bg-blue-50 dark:bg-blue-950/40' : 'bg-gray-50 dark:bg-gray-800/60'}`}>
        <div className="text-base sm:text-lg font-bold text-gray-900 dark:text-gray-100">
          {format(currentDate, 'EEEE, yyyy. MMMM d.', { locale: hu })}
        </div>
        <div className="text-sm text-gray-600 dark:text-gray-400 mt-1">
          {dayAppointments.length} időpont
        </div>
      </div>

      {/* Time slots */}
      {dayAppointments.some(a=>a.timePrecision==='day')&&<div className="p-3 space-y-2 border-b"><p className="text-sm font-medium">Megtörtént, pontos idő nélkül</p>{dayAppointments.filter(a=>a.timePrecision==='day').map(a=><CalendarEvent key={a.id} appointment={a} onClick={()=>onAppointmentClick?.(a)}/>)}</div>}
      <div className="divide-y divide-gray-200 dark:divide-gray-800">
        {hours.filter(hour => appointmentsByHour[hour]?.length).map((hour) => {
          const hourAppointments = appointmentsByHour[hour] || [];
          return (
            <div key={hour} className="sm:grid sm:grid-cols-12 gap-2 sm:gap-4 p-2 sm:p-3 hover:bg-gray-50 dark:hover:bg-gray-800/50">
              <div className="hidden sm:block sm:col-span-2 text-sm font-medium text-gray-600 dark:text-gray-400 text-right pr-2 sm:pr-4">
                {hour.toString().padStart(2, '0')}:00
              </div>
              <div className="col-span-9 sm:col-span-10">
                {hourAppointments.length > 0 ? (
                  <div className="space-y-2">
                    {hourAppointments.map((appointment) => (
                      <CalendarEvent
                        key={appointment.id}
                        appointment={appointment}
                        onClick={() => onAppointmentClick?.(appointment)}
                      />
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-gray-400 dark:text-gray-600">Nincs időpont</div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {dayAppointments.length === 0 && (
        <div className="p-8 text-center text-gray-500 dark:text-gray-400">
          Nincs időpont erre a napra
        </div>
      )}
    </div>
  );
}
