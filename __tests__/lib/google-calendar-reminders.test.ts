import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGoogleCalendarEvent, updateGoogleCalendarEvent } from '@/lib/google-calendar/api';
import { syncTimeSlotsFromGoogleCalendar } from '@/lib/google-calendar/sync';
import { NOTIFICATION_OWNER_EMAIL } from '@/lib/notification-window';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  events: { get: vi.fn(), insert: vi.fn(), update: vi.fn(), list: vi.fn(), patch: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: mocks.query }) }));
vi.mock('googleapis', () => ({ google: { calendar: () => ({ events: mocks.events }) } }));
vi.mock('@/lib/google-calendar/auth', () => ({
  GOOGLE_CLIENT_ID: 'test',
  GOOGLE_CLIENT_SECRET: 'test',
  getOAuth2Client: () => ({ setCredentials: vi.fn() }),
  refreshAccessTokenIfNeeded: async () => 'test',
  callGoogleCalendar: (_: string, run: (token: string) => unknown) => run('test'),
  GoogleReconnectRequiredError: class extends Error {},
}));

const email = { method: 'email', minutes: 1440 };
const popup = { method: 'popup', minutes: 60 };
const custom = { method: 'popup', minutes: 5 };
const eventData = (start: string) => ({
  summary: 'Betegfogadás', description: '', calendarId: 'primary',
  startTime: new Date(start), endTime: new Date(Date.parse(start) + 1_800_000),
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-15T09:00:00Z'));
  mocks.events.insert.mockResolvedValue({ data: { id: 'new' } });
  mocks.query.mockImplementation(async (sql: string, [id]: string[] = []) => {
    if (sql.includes('FROM users')) return { rows: [{
      email: id === 'other' ? 'other@example.org' : NOTIFICATION_OWNER_EMAIL,
      google_calendar_target_calendar_id: id === 'separate' ? 'clinic@example.org' : 'primary',
    }] };
    if (sql.includes('FROM appointments')) return { rows: ['linked', 'past', 'defaults'].map(
      google_calendar_event_id => ({ google_calendar_event_id })
    ) };
    return { rows: [] };
  });
});
afterEach(() => { vi.useRealTimers(); });

describe('app-scheduled Google reminders', () => {
  it.each([
    ['owner', '2026-12-18T10:00:00+01:00', [email]], // Dec 17 email, first day of break popup
    ['owner', '2026-12-28T10:00:00+01:00', []],
    ['owner', '2027-01-04T08:30:00+01:00', []], // Sunday email, 07:30 popup
    ['owner', '2027-01-04T09:00:00+01:00', [popup]],
    ['owner', '2027-01-05T11:00:00+01:00', [email, popup]],
    ['other', '2026-12-28T10:00:00+01:00', [email, popup]],
  ] as const)('checks the actual alert times for %s at %s', async (id, start, expected) => {
    expect(await createGoogleCalendarEvent(id, eventData(start))).toBe('new');
    expect(mocks.events.insert.mock.calls[0][0].requestBody.reminders)
      .toEqual({ useDefault: false, overrides: expected });
  });

  it('uses the new time on update and retains custom reminders', async () => {
    mocks.events.get.mockResolvedValue({ data: { reminders: { useDefault: false, overrides: [email, popup, custom] } } });
    await updateGoogleCalendarEvent('owner', 'event', eventData('2027-01-04T09:00:00+01:00'));
    expect(mocks.events.update.mock.calls[0][0].requestBody.reminders.overrides).toEqual([popup, custom]);
  });

  it('respects a concurrent Google edit while reconciling other linked appointments', async () => {
    const appointment = {
      etag: '"first"', start: { dateTime: '2026-12-28T10:00:00+01:00' },
      reminders: { useDefault: false, overrides: [email, popup] },
    };
    mocks.events.list.mockResolvedValueOnce({ data: { items: [
      { ...appointment, id: 'linked' }, { ...appointment, id: 'defaults' },
    ] } });
    mocks.events.patch.mockRejectedValueOnce({ response: { status: 412 } });
    expect((await syncTimeSlotsFromGoogleCalendar('concurrent')).errors).toEqual([]);
    expect(mocks.events.patch.mock.calls.map(([request]) => request.eventId)).toEqual(['linked', 'defaults']);
  });

  it.each(['owner', 'separate', 'other'])('limits patches to linked future appointments for %s', async id => {
    const linked = {
      id: 'linked', etag: '"version"', start: { dateTime: '2026-12-28T10:00:00+01:00' },
      reminders: { useDefault: false, overrides: [email, popup, custom] },
    };
    mocks.events.list.mockResolvedValue({ data: { items: [
      linked,
      { ...linked, id: 'unrelated' },
      { ...linked, id: 'past', start: { dateTime: '2026-12-13T10:00:00+01:00' } },
      { ...linked, id: 'defaults', reminders: { useDefault: true } },
    ] } });
    for (let i = 0; i < 2; i++) {
      expect((await syncTimeSlotsFromGoogleCalendar(id)).errors).toEqual([]);
    }
    expect(mocks.events.list).toHaveBeenCalledTimes(id === 'separate' ? 3 : 2);
    expect(mocks.events.patch).toHaveBeenCalledTimes(id === 'other' ? 0 : 1);
    if (id !== 'other') expect(mocks.events.patch).toHaveBeenCalledWith({
      calendarId: id === 'separate' ? 'clinic@example.org' : 'primary',
      eventId: 'linked', sendUpdates: 'none',
      requestBody: { reminders: { useDefault: false, overrides: [custom] } },
    }, { headers: { 'If-Match': linked.etag } });
  });
});
