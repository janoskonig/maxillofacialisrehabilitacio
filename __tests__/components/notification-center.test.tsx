import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import NotificationCenter from '@/components/staff/NotificationCenter';
import { getCurrentUser, logout } from '@/lib/auth';

const { router, guard } = vi.hoisted(() => ({ router: { push: vi.fn() }, guard: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/hooks/useUnsavedNavigation', () => ({ canNavigateAway: guard }));

const get = vi.fn();
const onClose = vi.fn();
const sample = {
  items: [
    { id: 'p', kind: 'patient', title: 'Teszt páciens', count: 2 },
    { id: 'group:a', kind: 'doctor', title: 'Munkacsoport' },
    { id: 'doc', kind: 'doctor', title: 'Kolléga' },
    { id: 't', kind: 'task', title: 'Megtekintett teendő', unread: false, dueAt: '2021-01-03T00:00:00Z' },
  ].map(item => ({ count: 1, unread: true, createdAt: '2026-03-30T12:30:00Z', ...item })),
  more: { task: true, patient: false, doctor: false },
};
function mount() {
  render(<NotificationCenter unread={4} onClose={onClose} />);
}
beforeEach(() => {
  vi.stubGlobal('fetch', get);
  guard.mockResolvedValue(true);
  get.mockImplementation(async () => Response.json(sample));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('filters grouped unread messages and open tasks without marking any as read', async () => {
  mount();
  await screen.findByText('2 olvasatlan üzenet');
  expect(screen.getAllByRole('listitem')).toHaveLength(4);
  expect(screen.getByText(/Lejárt/)).toBeTruthy();
  const filters = within(screen.getByRole('group'));
  fireEvent.click(filters.getByText('Új'));
  expect(screen.queryByText('Megtekintett teendő')).toBeNull();
  fireEvent.click(filters.getByText('Üzenetek'));
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.queryByText(/teljes listát/)).toBeNull();
  fireEvent.click(filters.getByText('Feladatok'));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByText(/teljes listát/)).toBeTruthy();
  expect(get).toHaveBeenCalledTimes(1);
  expect(get.mock.calls[0][0]).toBe('/api/notifications');
  expect(get.mock.calls[0][1].method ?? 'GET').toBe('GET');
});

it.each([
  ['Teszt páciens', '/messages?tab=doctor-patient&patientId=p'],
  ['Kolléga', '/messages?tab=doctor-doctor&doctorId=doc'],
  ['Munkacsoport', '/messages?tab=doctor-doctor&groupId=a'],
  ['Megtekintett teendő', '/tasks?taskId=t'],
])('opens the destination for %s', async (title, href) => {
  mount();
  fireEvent.click(await screen.findByText(title));
  await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith(href));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('closes before the draft guard and keeps the editor on cancellation', async () => {
  guard.mockImplementationOnce(async () => {
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector('dialog')?.open).toBe(false);
    return false;
  });
  mount();
  fireEvent.click(await screen.findByText('Teszt páciens'));
  expect(guard).toHaveBeenCalledTimes(1);
  expect(router.push).not.toHaveBeenCalled();
});

it('provides retry after a failed fetch and an empty state when caught up', async () => {
  get.mockResolvedValueOnce(new Response(null, {status: 503})).mockResolvedValueOnce(Response.json({items: [], more: {}}));
  mount();
  fireEvent.click(await screen.findByText('Újrapróbálás'));
  expect(await screen.findByText('Nincs értesítés.')).toBeTruthy();
});

it('shares only pending user checks and ignores stale responses after logout', async () => {
  let complete!: (r: Response) => void;
  get.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const first = getCurrentUser();
  const second = getCurrentUser();
  expect(get).toHaveBeenCalledTimes(1);
  await logout();
  complete(Response.json({ user: { id: 'old' } }));
  expect(await Promise.all([first,second])).toEqual([null, null]);
  get.mockResolvedValueOnce(Response.json({user: {id: 'new'}}));
  expect(await getCurrentUser()).toEqual({id:'new'});
  get.mockResolvedValueOnce(new Response(null, {status: 401}));
  expect(await getCurrentUser()).toBeNull();
});

it('separates calendar events from messages and refreshes the bell after acknowledgment', async () => {
  const item = { id: 'event', kind: 'appointment', eventType: 'booked', title: 'Minta foglalás',
    appointmentId: 'appt', count: 1, unread: true, startTime: '2027-01-21T08:30:00Z', createdAt: '2026-03-30T12:30:00Z' };
  const changed = vi.fn();
  window.addEventListener('staff-inbox-changed', changed);
  try {
    get.mockResolvedValueOnce(Response.json({items:[...sample.items, item],more:sample.more}))
      .mockResolvedValueOnce(Response.json({success:true}))
      .mockResolvedValueOnce(Response.json({items:[{...item, unread:false}],more:sample.more}));
    mount();
    await screen.findByText('Minta foglalás');
    const filters = within(screen.getByRole('group'));
    fireEvent.click(filters.getByText('Üzenetek'));
    expect(screen.queryByText('Minta foglalás')).toBeNull();
    fireEvent.click(filters.getByText('Időpontok'));
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'Láttam'}));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(screen.queryByRole('button',{name:'Láttam'})).toBeNull());
    expect(get.mock.calls[1][0]).toBe('/api/notifications/appointments/event');
    expect(get.mock.calls[2][0]).toBe('/api/notifications');
  } finally { window.removeEventListener('staff-inbox-changed', changed); }
});
