'use client';

import { useState } from 'react';
import { format, isSameDay } from 'date-fns';
import { hu } from 'date-fns/locale';
import { CalendarEvent, CalendarOpening } from './CalendarEvent';
import type { VirtualAppointmentItem } from './VirtualCalendarChip';
import { VirtualLane } from './VirtualLane';

import { clinicToday, groupCalendarHours, type CalendarAppointment as Appointment, type CalendarSlot } from '@/lib/calendar-view';

interface DayViewProps {
  currentDate: Date;
  appointments?: Appointment[];
  appointmentsByDate: Record<string, Appointment[]>;
  slotsByDate?: Record<string, CalendarSlot[]>;
  virtualAppointmentsByDate?: Record<string, VirtualAppointmentItem[]>;
  includeVirtual?: boolean;
  onAppointmentClick?: (appointment: Appointment) => void;
}

export function DayView({
  currentDate,
  appointmentsByDate,
  slotsByDate = {},
  virtualAppointmentsByDate = {},
  includeVirtual = false,
  onAppointmentClick,
}: DayViewProps) {
  const todayDate = clinicToday();
  const [fullDay, setFullDay] = useState(false);
  const dateKey = format(currentDate, 'yyyy-MM-dd');
  const dayAppointments = appointmentsByDate[dateKey] || [];
  const dayVirtualItems = includeVirtual ? (virtualAppointmentsByDate[dateKey] || []) : [];
  const isCurrentDay = isSameDay(currentDate, todayDate);

  const appointmentsByHour = groupCalendarHours(dayAppointments);
  const free = slotsByDate[dateKey] ?? [];
  const slotsByHour = groupCalendarHours(free);
  const visibleHours = Array.from(new Set([...Array.from(appointmentsByHour.keys()), ...Array.from(slotsByHour.keys())]));
  const hours = fullDay && visibleHours.length > 0
    ? Array.from({ length: 24 }, (_, i) => i)
    : visibleHours.sort((a, b) => a - b);

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800">
      {/* Virtual lane - top */}
      {includeVirtual && dayVirtualItems.length > 0 && (
        <VirtualLane items={dayVirtualItems} mode="day" dateKey={dateKey} />
      )}

      {/* Day header */}
      <div className={`p-3 sm:p-4 border-b border-gray-200 dark:border-gray-800 ${isCurrentDay ? 'cf-today' : 'bg-gray-50 dark:bg-gray-800/60'}`}>
        <div className="text-base sm:text-lg font-bold text-gray-900 dark:text-gray-100">
          {format(currentDate, 'EEEE, yyyy. MMMM d.', { locale: hu })}
        </div>
        {(dayAppointments.length > 0 || free.length > 0) && (
          <div className="text-sm text-gray-600 dark:text-gray-400 mt-1 flex flex-wrap items-center justify-between gap-2">
            {dayAppointments.length} időpont{free.length > 0 && ' · ' + free.length + ' szabad idősáv'}
            {visibleHours.length > 0 && (
              <button type="button" className="underline min-h-9" aria-pressed={fullDay} onClick={() => setFullDay(!fullDay)}>
                {fullDay ? 'Csak foglalt órák' : 'Teljes nap'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Time slots */}
      {dayAppointments.some(a=>a.timePrecision==='day')&&<div className="p-3 space-y-2 border-b"><p className="text-sm font-medium">Megtörtént, pontos idő nélkül</p>{dayAppointments.filter(a=>a.timePrecision==='day').map(a=><CalendarEvent key={a.id} appointment={a} onClick={()=>onAppointmentClick?.(a)}/>)}</div>}
      <div className="divide-y divide-gray-200 dark:divide-gray-800">
        {hours.map((hour) => {
          const hourAppointments = appointmentsByHour.get(hour) || [];
          return (
            <div key={hour} className="grid grid-cols-12 gap-2 sm:gap-4 p-2 sm:p-3 hover:bg-gray-50 dark:hover:bg-gray-800/50">
              <div className="col-span-3 sm:col-span-2 text-sm font-medium text-gray-600 dark:text-gray-400 text-right pr-2 sm:pr-4">
                {hour.toString().padStart(2, '0')}:00
              </div>
              <div className="col-span-9 sm:col-span-10">
                {slotsByHour.get(hour)?.map(slot => <CalendarOpening key={slot.id} slot={slot} />)}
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
                  null
                )}
              </div>
            </div>
          );
        })}
      </div>

      {dayAppointments.length === 0 && free.length === 0 && (
        <div className="p-8 text-center text-gray-500 dark:text-gray-400">
          {dayVirtualItems.length ? 'Erre a napra még nincs foglalás.' : 'Nincs időpont erre a napra.'}
        </div>
      )}
    </div>
  );
}
