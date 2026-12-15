/**
 * Datetime formatter contract – Europe/Budapest.
 * Minden timestamp komponens ezt használja.
 */

const BUDAPEST_TZ = 'Europe/Budapest';

export function clinicDateKey(instant: Date) {
  return instant.toLocaleDateString('sv-SE', { timeZone: BUDAPEST_TZ });
}

export function clinicTime(instant: Date | string) {
  return new Date(instant).toLocaleTimeString('hu-HU', {
    timeZone: BUDAPEST_TZ, hour: '2-digit', minute: '2-digit',
  });
}

/**
 * Budapest start-of-day (00:00) ISO string – YYYY-MM-DD boundary.
 * A window end exclusive; window start inclusive.
 */
export function toBudapestStartOfDayISO(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Hour-of-day (0–23) of an instant in Europe/Budapest, DST-correct.
 * Use this instead of Date.getHours() (which is server-local) wherever the
 * clinic-local hour matters — e.g. no-show risk early-morning scoring.
 */
export function budapestHour(date: Date): number {
  const hh = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUDAPEST_TZ,
    hour: '2-digit',
    hour12: false,
  }).format(date);
  // 'en-GB' renders midnight as '24'; normalise to 0.
  const h = parseInt(hh, 10);
  return h === 24 ? 0 : h;
}

/**
 * Abszolút formátum: YYYY-MM-DD HH:mm (Europe/Budapest display).
 */
export function formatAbsDateTime(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return '';
  return d.toLocaleString('hu-HU', {
    timeZone: BUDAPEST_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Relatív formátum: „3 nap múlva" / „2 órája".
 */
export function formatRelDateTime(date: Date | string, now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return '';
  const diffMs = d.getTime() - now.getTime();
  const diffDays = Math.round(diffMs / (24 * 60 * 60 * 1000));
  const diffHours = Math.round(diffMs / (60 * 60 * 1000));
  const diffMins = Math.round(diffMs / (60 * 1000));

  if (diffDays > 0) {
    if (diffDays === 1) return '1 nap múlva';
    return `${diffDays} nap múlva`;
  }
  if (diffDays < 0) {
    if (diffDays === -1) return '1 napja';
    return `${Math.abs(diffDays)} napja`;
  }
  if (diffHours > 0) {
    if (diffHours === 1) return '1 óra múlva';
    return `${diffHours} óra múlva`;
  }
  if (diffHours < 0) {
    if (diffHours === -1) return '1 órája';
    return `${Math.abs(diffHours)} órája`;
  }
  if (diffMins > 0) return `${diffMins} perc múlva`;
  if (diffMins < 0) return `${Math.abs(diffMins)} perce`;
  return 'most';
}

/**
 * Rövid dátumtartomány: 02.14–03.07 (MM.DD) mindenhol.
 */
export function formatShortDateRange(startISO: string, endISO: string): string {
  const s = startISO.split('T')[0];
  const e = endISO.split('T')[0];
  if (!s || !e) return '';
  const [, sm, sd] = s.split('-');
  const [, em, ed] = e.split('-');
  return `${sm}.${sd}–${em}.${ed}`;
}
