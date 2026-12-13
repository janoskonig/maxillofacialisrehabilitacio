import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import MessagesPageClient from '@/app/messages/MessagesPageClient';
import StaffTasksPage from '@/app/tasks/page';

const { router, showToast } = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn() },
  showToast: vi.fn(),
}));
let params: URLSearchParams;
vi.mock('next/navigation', () => ({
  useSearchParams: () => params, useRouter: () => router, usePathname: () => '/messages',
}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'me', role: 'admin' }) }));
vi.mock('@/components/layout/AppShell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/hooks/useBreakpoint', () => ({ useBreakpoint: () => 'mobile' }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/contexts/SocketContext', () => ({ useSocket: () => ({ socket: null, isConnected: false }) }));
vi.mock('@/components/messaging/MessageComposer', () => ({ MessageComposer: () => null }));
vi.mock('@/components/messaging/MessageThread', () => ({ MessageThread: () => null }));
vi.mock('@/components/QuickTaskForm', () => ({
  QuickTaskForm: ({ onCreated }: { onCreated: (task: { id: string }) => void }) => <button onClick={() => onCreated({ id: 'new' })}>Létrehozás</button>,
}));

const messageId = '00000000-0000-4000-8000-000000000001';
const otherMessageId = '00000000-0000-4000-8000-000000000002';
const message = { id: messageId, message: 'Test', createdAt: '2025-01-01', readAt: null };
const tasks = [
  { id: 'first', title: 'Első', taskType: 'manual', createdAt: '2025-01-01' },
  { id: 'second', title: 'Második', taskType: 'ohip14', createdAt: '2025-01-02' },
];
const replies: Record<string, unknown> = {
  '/api/user-tasks': { tasks },
  '/api/messages/conversations': {
    conversations: [
      { patientId: 'p1', patientName: 'Első beteg' },
      { patientId: 'p2', patientName: 'Második beteg' },
    ],
  },
  '/api/messages?patientId=p2': { messages: [
    { ...message, patientId: 'p2', senderType: 'patient' },
    { ...message, id: otherMessageId, patientId: 'p1', senderType: 'patient' },
  ] },
  '/api/doctor-messages?conversations=true': {
    conversations: [
      { type: 'individual', doctorId: 'd', doctorName: 'Kolléga' },
      { type: 'group', groupId: 'g', groupName: 'Csoport' },
    ],
  },
  '/api/doctor-messages?recipientId=d': { messages: [{ ...message, id: otherMessageId, senderId: 'd', recipientId: 'me' }] },
  '/api/doctor-messages?groupId=g': { messages: [{ ...message, senderId: 'd', groupId: 'g' }] },
};

const fetchMock = vi.fn(async (url: string) => ({ ok: true, json: async () => replies[url] ?? {} }));
const requests = () => fetchMock.mock.calls.map(([url]) => url);
const reads = () => requests().filter(url => url.endsWith('/read'));
const changed = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  params = new URLSearchParams();
  window.addEventListener('staff-tasks-changed', changed);
});
afterEach(() => {
  cleanup();
  window.removeEventListener('staff-tasks-changed', changed);
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mobile message destinations', () => {
  it('opens the requested patient and only marks that thread read', async () => {
    params = new URLSearchParams('tab=doctor-patient&patientId=p2');
    render(<MessagesPageClient />);
    await screen.findByRole('button', { name: 'Vissza' });
    expect(screen.getByText('Második beteg')).toBeTruthy();
    await waitFor(() => expect(reads()).toEqual([`/api/messages/${messageId}/read`]));
    expect(requests()).not.toContain('/api/messages?patientId=p1');
    fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
    expect(router.replace).toHaveBeenCalledWith('/messages?tab=doctor-patient', { scroll: false });
  });

  it('opens a colleague thread and refreshes the badge after a single read', async () => {
    const refreshed = vi.fn();
    window.addEventListener('staff-inbox-changed', refreshed, { once: true });
    params = new URLSearchParams('tab=doctor-doctor&doctorId=d');
    render(<MessagesPageClient />);
    await screen.findByRole('heading', { name: 'Kolléga' });
    expect(requests().filter(url => url.includes('conversations=true'))).toHaveLength(1);
    await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
    expect(reads()).toEqual([`/api/doctor-messages/${otherMessageId}/read`]);
  });

  it('navigates within the same tab and cancels pending reads for a previous thread', async () => {
    params = new URLSearchParams('tab=doctor-doctor&doctorId=d');
    const page = render(<MessagesPageClient />);
    await screen.findByRole('heading', { name: 'Kolléga' });
    params = new URLSearchParams('tab=doctor-doctor&groupId=g');
    page.rerender(<MessagesPageClient />);
    await screen.findByRole('heading', { name: 'Csoport' });
    await waitFor(() => expect(reads()).toEqual([`/api/doctor-messages/${messageId}/read`]));
    expect(requests()).toContain('/api/doctor-messages?recipientId=d');
  });

  it.each([
    ['tab=doctor-patient&patientId=unknown', 'Betegek'],
    ['tab=doctor-doctor&groupId=unknown', 'Orvosok'],
    ['tab=doctor-doctor&doctorId=d&groupId=g', 'Orvosok'],
    ['tab=doctor-doctor&tab=doctor-patient&doctorId=d', 'Orvosok'],
  ])('does not open a missing or ambiguous thread (%s)', async (query, title) => {
    params = new URLSearchParams(query);
    render(<MessagesPageClient />);
    await screen.findByRole('heading', { name: title });
    expect(requests().filter(url => /[?](patientId|recipientId|groupId)=/.test(url))).toEqual([]);
    expect(reads()).toEqual([]);
  });
});

describe('task destinations', () => {
  it.each(['taskId=unknown', 'taskId=', 'taskId=first&taskId=second'])(
    'does not mark tasks viewed for an invalid target (%s)',
    async (query) => {
      params = new URLSearchParams(query);
      render(<StaffTasksPage />);
      await screen.findByText('Első');
      expect(requests().some(url => url.includes('mark-viewed'))).toBe(false);
      expect(changed).not.toHaveBeenCalled();
    },
  );

  it('overrides a saved filter, scrolls and highlights on same-page navigation, then refreshes counts', async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    localStorage.setItem('tasks-type-filter', 'manual');
    const page = render(<StaffTasksPage />);
    await screen.findByText('Első');
    expect(screen.queryByText('Második')).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(requests().some(url => url.includes('mark-viewed'))).toBe(false);
    params = new URLSearchParams('taskId=second');
    page.rerender(<StaffTasksPage />);
    const selected = (await screen.findByText('Második')).closest('li');
    expect(selected?.getAttribute('aria-current')).toBe('true');
    expect(scroll.mock.contexts).toContain(selected);
    expect(localStorage.getItem('tasks-type-filter')).toBe('manual');
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(requests().filter(url => url.includes('mark-viewed'))).toEqual([
      '/api/user-tasks/mark-viewed?taskId=second',
    ]);
    fireEvent.click(screen.getByText('Első'));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(requests()).toContain('/api/user-tasks/mark-viewed?taskId=first');
    fireEvent.click(screen.getByRole('button', { name: 'Kész' }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('Első')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Új feladat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Létrehozás' }));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(4));
  });
});
