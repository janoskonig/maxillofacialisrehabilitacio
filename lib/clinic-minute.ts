const timeZone = 'Europe/Budapest';
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = new Intl.DateTimeFormat('sv-SE', { timeZone });

export function localMinute(iso: string) {
  const d = new Date(iso);
  return day.format(d) + 'T' + clock.format(d);
}

// A datetime-local field carries no time zone. Round-trip each Budapest offset
// to detect both the missing spring hour and the repeated autumn hour.
export function toInstant(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const matches = ['+01:00', '+02:00'].map(offset => Date.parse(value + offset))
    .filter(ms => Number.isFinite(ms) && localMinute(new Date(ms).toISOString()) === value);
  return matches.length === 1 ? matches[0] : null;
}
