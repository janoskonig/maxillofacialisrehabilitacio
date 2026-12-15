// The same account receives admin copies, clinician notifications and web push.
export const NOTIFICATION_OWNER_EMAIL = 'konig.janos@semmelweis.hu';

export function isNotificationOwner(email: string | null | undefined): boolean {
  return email?.trim().toLowerCase() === NOTIFICATION_OWNER_EMAIL;
}

const budapest = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Budapest',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

/** The current open interval, in Unix milliseconds. The winter break is one-off. */
export function notificationWindow(now = new Date()): { startsAt: number; expiresAt: number } | null {
  const parts = Object.fromEntries(budapest.formatToParts(now).map(({ type, value }) => [type, value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  const hour = Number(parts.hour);
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun' || hour < 8 || hour >= 16) return null;
  if (day >= '2026-12-18' && day <= '2027-01-03') return null;

  // Budapest's offset is a whole number of hours and never changes during 08–16.
  const hourMs = 3_600_000;
  const startsAt = Math.floor(now.getTime() / hourMs) * hourMs - (hour - 8) * hourMs;
  return { startsAt, expiresAt: startsAt + 8 * hourMs };
}

export function isNotificationWindowOpen(now = new Date()): boolean {
  return notificationWindow(now) !== null;
}
