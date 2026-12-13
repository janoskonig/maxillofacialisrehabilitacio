import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AppointmentNotificationEntry } from '@/components/staff/AppointmentNotificationEntry';
import type { AppointmentNotification } from '@/lib/staff-notifications';

const post = vi.fn();
const onOpen = vi.fn();
const onChanged = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-03T08:30:00Z'));
  vi.stubGlobal('fetch', post);
  post.mockImplementation(async () => Response.json({ success: true }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function mount(changes: Partial<AppointmentNotification> = {}) {
  const item: AppointmentNotification = {
    id: 'notice-1', title: 'Teszt Elek', kind: 'appointment', count: 1, unread: true, dueAt: null,
    createdAt: '2026-01-03T08:15:00Z', appointmentId: 'appt-1', eventType: 'booked',
    startTime: '2026-01-05T23:15:00Z', previousStartTime: null, remindAt: null, seenAt: null,
    ...changes,
  };
  return render(<ul><AppointmentNotificationEntry item={item} onOpen={onOpen} onChanged={onChanged} /></ul>);
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

function enterReminder(value: string) {
  fireEvent.click(button('Emlékeztető'));
  const input = screen.getByLabelText('Másik időpont (budapesti idő)');
  fireEvent.change(input, { target: { value } });
  fireEvent.click(button('Emlékeztető mentése'));
}

async function saved(body: object) {
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  expect(post).toHaveBeenLastCalledWith('/api/notifications/appointments/notice-1', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(onOpen).not.toHaveBeenCalled();
}

it('links a new booking to its Budapest day without marking it seen', () => {
  mount();
  fireEvent.click(screen.getByText('Új foglalás'));
  expect(onOpen).toHaveBeenCalledWith('/calendar?view=day&date=2026-01-06&appointmentId=appt-1');
  expect(post).not.toHaveBeenCalled();
});

it('shows the old and new times for a rescheduled booking', () => {
  mount({ eventType: 'changed', previousStartTime: '2026-01-05T14:00:00Z' });
  expect(screen.getByText(/15:00/).tagName).toBe('S');
  expect(screen.getByText(/00:15/).tagName).toBe('TIME');
});

it.each([
  { eventType: 'cancelled' as const },
  { appointmentId: null },
])('links a cancelled or obsolete booking to the day only', changes => {
  mount(changes);
  fireEvent.click(screen.getByText('Teszt Elek'));
  expect(onOpen).toHaveBeenCalledWith('/calendar?view=day&date=2026-01-06');
});

it('acknowledges a due reminder without opening the appointment', async () => {
  mount({ remindAt: '2026-01-03T08:29:00Z', seenAt: '2026-01-03T08:18:00Z' });
  expect(screen.getByText(/Emlékeztető esedékes/)).toBeTruthy();
  fireEvent.click(button('Láttam'));
  await saved({ action: 'seen' });
});

it.each([
  ['15 perc múlva', '2026-01-03T08:45:00.000Z'],
  ['1 óra múlva', '2026-01-03T09:30:00.000Z'],
])('schedules a reminder using the %s shortcut', async (label, iso) => {
  mount();
  fireEvent.click(button('Emlékeztető'));
  fireEvent.click(button(label));
  await saved({ action: 'remind', remindAt: iso });
  expect(button('Emlékeztető').getAttribute('aria-expanded')).toBe('false');
});

it.each([
  ['2026-01-07T00:15', '2026-01-06T23:15:00.000Z'],
  ['2026-07-07T00:15', '2026-07-06T22:15:00.000Z'],
])('saves %s in Budapest time, independent of the device time zone', async (value, iso) => {
  mount();
  enterReminder(value);
  await saved({ action: 'remind', remindAt: iso });
});

it.each([
  ['2026-01-03T09:30', 'jövőbeli'],
  ['2026-03-29T02:30', 'óraátállítás'],
  ['2026-10-25T02:30', 'óraátállítás'],
])('rejects expired, nonexistent or ambiguous time %s', (value, message) => {
  mount();
  enterReminder(value);
  expect(screen.getByRole('alert').textContent).toContain(message);
  expect(post).not.toHaveBeenCalled();
});

it('preloads an existing reminder for editing and allows removal', async () => {
  mount({ remindAt: '2026-06-07T08:00:00Z', unread: false, seenAt: '2026-01-03T08:18:00Z' });
  expect(screen.queryByRole('button', { name: 'Láttam' })).toBeNull();
  fireEvent.click(button('Emlékeztető'));
  expect((screen.getByLabelText(/budapesti idő/) as HTMLInputElement).value).toBe('2026-06-07T10:00');
  fireEvent.click(button('Emlékeztető törlése'));
  await saved({ action: 'clear' });
});

it('blocks duplicate submissions, preserves the selected time on failure and permits retry', async () => {
  let finish!: (value: Response) => void;
  post.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { container } = mount();
  enterReminder('2026-02-01T10:45');
  fireEvent.click(button('Láttam'));
  fireEvent.click(button('Emlékeztető mentése'));
  expect(post).toHaveBeenCalledTimes(1);
  expect(container.querySelector('button:not([type="button"])')).toBeNull();
  await act(async () => finish(new Response(null, { status: 503 })));
  expect(screen.getByRole('alert').textContent).toContain('Próbálja újra');
  expect(onChanged).not.toHaveBeenCalled();
  fireEvent.click(button('Emlékeztető mentése'));
  await saved({ action: 'remind', remindAt: '2026-02-01T09:45:00.000Z' });
});
