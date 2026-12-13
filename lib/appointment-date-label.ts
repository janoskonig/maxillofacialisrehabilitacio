function formatter(date: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('hu-HU', {
    timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    ...date,
  });
}

const formats = {
  full: formatter({ year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }),
  long: formatter({ year: 'numeric', month: 'long', day: 'numeric' }),
  compact: formatter({ month: 'short', day: 'numeric' }),
  time: formatter({}),
};

export type AppointmentDateFormat = keyof typeof formats;

export function appointmentDateLabel(
  appointment: { startTime: string; timePrecision?: string | null; occurredOn?: string | null },
  format: AppointmentDateFormat = 'long',
) {
  if (appointment.timePrecision === 'day') return (appointment.occurredOn || '') + ' · pontos idő nem ismert';
  const date = new Date(appointment.startTime);
  return Number.isFinite(date.getTime()) ? formats[format].format(date) : appointment.startTime;
}
