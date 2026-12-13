import { appointmentDateLabel, type AppointmentDateFormat } from '@/lib/appointment-date-label';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';

interface AppointmentDateTimeProps {
  appointment: {
    startTime: string;
    previousStartTime?: string | null;
    timePrecision?: 'day' | 'exact' | null;
    occurredOn?: string | null;
  };
  label?: string;
  format?: AppointmentDateFormat;
}

/** A lefoglalt időpont és az utolsó átidőzítés a listákban és a hozzájuk tartozó párbeszédablakokban. */
export function AppointmentDateTime({ appointment, label, format }: AppointmentDateTimeProps) {
  const dayOnly = appointment.timePrecision === 'day';
  return (
    <>
      {!dayOnly && (
        <PreviousAppointmentTime
          previousStartTime={appointment.previousStartTime}
          startTime={appointment.startTime}
          compact={format === 'compact' || format === 'time'}
        />
      )}
      {label && <strong>{label} </strong>}
      <time dateTime={dayOnly ? appointment.occurredOn ?? undefined : appointment.startTime}>
        {appointmentDateLabel(appointment, format)}
      </time>
    </>
  );
}

export function WorklistAppointmentTime({ item, label, format = 'compact' }: {
  item: Pick<WorklistItemBackend, 'bookedAppointmentStartTime' | 'bookedAppointmentPreviousStartTime'>;
  label?: string;
  format?: AppointmentDateFormat;
}) {
  if (!item.bookedAppointmentStartTime) return null;
  return (
    <AppointmentDateTime
      appointment={{
        startTime: item.bookedAppointmentStartTime,
        previousStartTime: item.bookedAppointmentPreviousStartTime,
      }}
      format={format}
      label={label}
    />
  );
}
