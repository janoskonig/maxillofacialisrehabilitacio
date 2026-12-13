import { clinicDay } from '@/lib/appointment-navigation';

interface PreviousAppointmentTimeProps {
  previousStartTime?: string | Date | null;
  startTime: string | Date;
  compact?: boolean;
}

const clock = new Intl.DateTimeFormat('hu-HU', {
  timeZone: 'Europe/Budapest', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const shortDate = new Intl.DateTimeFormat('hu-HU', {
  timeZone: 'Europe/Budapest', month: 'short', day: 'numeric',
});

export function PreviousAppointmentTime({ previousStartTime, startTime, compact }: PreviousAppointmentTimeProps) {
  if (!previousStartTime || !startTime) return null;
  const previous = new Date(previousStartTime);
  const current = new Date(startTime);
  if (!Number.isFinite(previous.getTime()) || !Number.isFinite(current.getTime())) return null;

  const day = clinicDay(previous);
  const currentDay = clinicDay(current);
  const time = clock.format(previous);
  if (day === currentDay && time === clock.format(current)) return null;

  const year = day.slice(0, 4) === currentDay.slice(0, 4) ? '' : day.slice(0, 4) + '. ';
  const date = compact ? day.slice(5).replace('-', '.') + '.' : shortDate.format(previous);
  const prefix = compact && day === currentDay ? '' : year + date + ' ';

  return (
    <span className="block whitespace-normal text-xs font-normal tabular-nums text-slate-600 dark:text-gray-300">
      <span className="sr-only">Korábban </span>
      <s><time dateTime={previous.toISOString()}>{prefix}{time}</time></s>
      <span className="sr-only">, új időpont </span>
    </span>
  );
}
