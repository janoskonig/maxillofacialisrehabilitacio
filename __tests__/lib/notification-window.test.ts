import { describe, expect, it } from 'vitest';
import { isNotificationWindowOpen, notificationWindow } from '@/lib/notification-window';

describe('Europe/Budapest értesítési időablak', () => {
  it.each([
    ['2026-12-14T06:59:59.999Z', false],
    ['2026-12-14T07:00:00Z', true],
    ['2026-12-17T14:59:59.999Z', true],
    ['2026-12-17T15:00:00Z', false],
    ['2026-12-18T07:00:00Z', false],
    ['2026-12-24T11:00:00Z', false],
    ['2026-12-31T14:59:59Z', false],
    ['2027-01-01T11:00:00Z', false],
    ['2027-01-03T11:00:00Z', false],
    ['2027-01-04T06:59:59Z', false],
    ['2027-01-04T07:00:00Z', true],
    ['2027-01-08T14:59:59Z', true],
    ['2027-01-09T09:00:00Z', false],
    ['2027-01-10T09:00:00Z', false],
    ['2027-03-29T05:59:59Z', false],
    ['2027-03-29T06:00:00Z', true],
    ['2027-07-14T14:00:00Z', false],
    ['2027-12-20T08:00:00Z', true],
  ] as const)('%s → %s', (instant, expected) => {
    expect(isNotificationWindowOpen(new Date(instant))).toBe(expected);
  });

  it.each([
    ['2026-12-15', '07', '15'],
    ['2027-07-14', '06', '14'],
  ])('a pontos nyitás és zárás UTC-ben %s napján', (day, start, end) => {
    expect(notificationWindow(new Date(day + 'T09:34:56.123Z'))).toEqual({
      startsAt: Date.parse(day + 'T' + start + ':00:00Z'),
      expiresAt: Date.parse(day + 'T' + end + ':00:00Z'),
    });
  });
});
