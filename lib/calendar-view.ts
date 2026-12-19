import type { AppointmentStatus } from '@/lib/appointment-status';
import { APPOINTMENT_STATUS_VALUES } from '@/lib/appointment-status';
import type { AppointmentType } from '@/lib/appointment-constants';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { budapestHour, clinicDateKey } from '@/lib/datetime';

export interface CalendarAppointment {
  id: string;
  episodeId?: string | null;
  workPhaseId?: string | null;
  timeSlotId?: string;
  slotStatus?: string | null;
  providerId?: string;
  endTime?: string;
  startTime: string;
  timePrecision?: 'day' | 'exact' | null;
  previousStartTime?: string | null;
  phaseLabels?: string[];
  typeLabel?: string | null;
  durationMinutes?: number | null;
  recordedAt?: string | null;
  occurredOn?: string | null;
  patientId?: string;
  patientDeceased?: boolean;
  patientName: string | null;
  patientTaj: string | null;
  dentistEmail: string;
  dentistName?: string | null;
  appointmentStatus?: AppointmentStatus | null;
  approvalStatus?: string | null;
  isLate?: boolean;
  cim?: string | null;
  teremszam?: string | null;
  appointmentType?: AppointmentType | null;
}

export interface CalendarSlot {
  version?: string;
  hasHistory?: boolean;
  id: string;
  providerId: string;
  slotPurpose: string | null;
  cim?: string | null;
  startTime: string;
  durationMinutes: number | null;
  dentistName: string | null;
  dentistEmail: string | null;
  teremszam?: string | null;
}

const awaiting = {
  ...getAppointmentStatusDisplay(null, true),
  key: 'approval_pending',
  label: 'Válaszra vár',
};
const rejected = {
  ...getAppointmentStatusDisplay('cancelled_by_doctor'),
  key: 'rejected',
  label: 'Elutasítva',
};

export function calendarStatus(a: CalendarAppointment) {
  if (!a.appointmentStatus && a.approvalStatus === 'pending') return awaiting;
  if (!a.appointmentStatus && a.approvalStatus === 'rejected') return rejected;
  return getAppointmentStatusDisplay(a.appointmentStatus, a.isLate);
}

export const calendarStatuses = [
  { ...getAppointmentStatusDisplay(null), key: 'upcoming' },
  awaiting,
  rejected,
  getAppointmentStatusDisplay(null, true),
  ...APPOINTMENT_STATUS_VALUES.map(status => getAppointmentStatusDisplay(status)),
];

// The view navigates civil dates. Only appointment instants use a device-independent time zone.
export function clinicToday() {
  const civilDay = clinicDateKey(new Date());
  return new Date(civilDay + 'T12:00:00');
}

export function groupCalendarHours<T extends { startTime: string; timePrecision?: string | null }>(visits: T[]) {
  const byHour = new Map<number, T[]>();
  for (const visit of visits) {
    if (visit.timePrecision === 'day') continue;
    const hour = budapestHour(new Date(visit.startTime));
    if (!byHour.has(hour)) byHour.set(hour, []);
    byHour.get(hour)!.push(visit);
  }
  for (const list of Array.from(byHour.values())) {
    list.sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  }
  return byHour;
}
