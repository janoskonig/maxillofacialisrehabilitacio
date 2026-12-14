import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

import { EventEmitter } from 'node:events';

const socket = new EventEmitter();
const showToast = vi.fn();
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'doctor', role: 'admin' }) }));
const router = { push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/contexts/SocketContext', () => ({ useSocket: () => ({ socket, isConnected: false }) }));
import { PatientMessages } from '@/components/patient-portal/PatientMessages';
import { PatientMessages as ChartMessages } from '@/components/PatientMessages';
import { PatientMessagesList } from '@/components/PatientMessagesList';
import { MessageThread } from '@/components/messaging/MessageThread';
import { PatientInteractionCard, PendingInteractionShortcut } from '@/components/messaging/PatientInteractionCard';
import { usePatientThread } from '@/hooks/usePatientThread';
import type { PatientInteraction } from '@/lib/types/patient-interaction';

const offer: PatientInteraction = {
  kind: 'offer', title: 'Időpontajánlat', status: 'pending', action: 'decide',
  appointmentId: 'appt', offerId: 'offer', startTime: '2099-12-17T09:30:00Z', dentistName: 'Dr. Példa',
};
const message = {
  id: 'm1', senderId: 'doctor', patientId: 'patient-a', senderType: 'doctor' as const,
  message: 'Előnézet', createdAt: '2026-12-11T09:30:00Z', interaction: offer, isFromMe: false,
};
const ohip: PatientInteraction = {
  kind: 'ohip', title: 'OHIP-14 kérdőív', status: 'pending', action: 'questionnaire',
  actionLabel: 'Kérdőív kitöltése', href: '/patient-portal/ohip14?episodeId=ep&timepoint=T1',
};

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Patient interactions in a thread', () => {
  it('only allows decisions with both the patient controls and an authorized action', async () => {
    const refresh = vi.fn();
    const send = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, message: 'Elutasítva' }) });
    vi.stubGlobal('fetch', send);
    const { rerender } = render(<MessageThread messages={[message]} />);
    expect(screen.getByText('Időpontajánlat')).toBeTruthy();
    expect(screen.getByText(/Dr. Példa/)).toBeTruthy();
    expect(screen.queryByText('Előnézet')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<MessageThread messages={[{ ...message, interaction: { ...offer, action: undefined } }]}
      onInteractionRefresh={refresh} />);
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<MessageThread messages={[message]} onInteractionRefresh={refresh} />);
    expect(screen.getByText('Elfogadom')).toBeTruthy();
    fireEvent.click(screen.getByText('Elutasítom'));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Igen, elutasítom'));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith('/api/patient-portal/appointments/appt/reject',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ offerId: 'offer', channel: 'chat' }) }));
  });

  it.each([
    ['approved', 'Elfogadva'], ['rejected', 'Elutasítva'], ['withdrawn', 'Visszavonva'],
    ['expired', 'Lejárt'], ['cancelled', 'Lemondva'], ['rescheduled', 'Módosítva'],
  ] as const)('shows %s on a superseded offer without controls', (status, label) => {
    render(<PatientInteractionCard {...message} interaction={{ ...offer, status }} onRefresh={vi.fn()} />);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps task-specific query parameters, retires completed links and navigates to current tasks only', () => {
    const jump = vi.fn();
    const task = { ...message, interaction: ohip };
    const { rerender } = render(<>
      <PendingInteractionShortcut patient items={[task, { ...message, id: 'old', interaction: { ...offer, status: 'cancelled' } }]} onJump={jump} />
      <PatientInteractionCard {...task} onRefresh={vi.fn()} />
    </>);
    expect(screen.getByRole('link').getAttribute('href')).toBe(ohip.href);
    fireEvent.change(screen.getByRole('combobox', { name: /\(1\)/ }), { target: { value: task.id } });
    expect(jump).toHaveBeenCalledWith(task.id);
    rerender(<PatientInteractionCard {...task} />);
    expect(screen.queryByRole('link')).toBeNull();
    rerender(<PatientInteractionCard {...task} interaction={{ ...ohip, status: 'completed' }} onRefresh={vi.fn()} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('Kitöltve')).toBeTruthy();
    rerender(<PatientInteractionCard {...task} interaction={{ kind: 'document', title: 'Lelet', status: 'completed' }} />);
    expect(screen.getByText('Beérkezett')).toBeTruthy();
    expect(screen.queryByText(/Automatikus/)).toBeNull();
  });

  it('removes expired decisions and their shortcut without waiting for a poll', () => {
    vi.useFakeTimers();
    const task = { ...message, interaction: { ...offer, startTime: new Date(Date.now() + 1000).toISOString() } };
    render(<>
      <PendingInteractionShortcut patient items={[task]} onJump={vi.fn()} />
      <PatientInteractionCard {...task} onRefresh={vi.fn()} />
    </>);
    expect(screen.getByText('Elfogadom')).toBeTruthy();
    act(() => vi.advanceTimersByTime(1100));
    expect(screen.getByText('Lejárt')).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

it('refreshes only the current lane on a burst of socket changes and on the disconnected poll', async () => {
  vi.useFakeTimers();
  const get = vi.fn(async () => ({ ok: true, json: async () => ({ messages: [message] }) }));
  vi.stubGlobal('fetch', get);
  const { rerender } = renderHook((id: string) => usePatientThread({
    patientId: 'patient-a', viewerId: 'patient-a', portalDoctorId: id,
  }), { initialProps: 'doctor-1' });
  rerender('doctor-2');
  await act(async () => {
    socket.emit('patient-interactions-changed');
    socket.emit('patient-interactions-changed');
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(get).toHaveBeenCalledTimes(3);
  expect(get).toHaveBeenLastCalledWith('/api/messages?patientId=patient-a&doctorId=doctor-2',
    expect.objectContaining({ headers: { 'X-Chat-Page': 'latest', 'X-Chat-Portal': '1' } }));
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(get).toHaveBeenCalledTimes(4);
});

it('loads a task outside the latest page and retires it after a decision without losing loaded history', async () => {
  let decided = false;
  const ok = (payload: unknown) => ({ ok: true, json: async () => payload });
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/patient-portal/patient') return ok({ patient: { id: 'patient-a' } });
    if (url === '/api/patient-portal/recipients') return ok({ recipients: [] });
    if (url === '/api/patient-portal/conversations') return ok({
      conversations: [{ doctorId: 'doctor', doctorName: 'Dr. Példa', unreadCount: 0 }],
    });
    if (url === '/api/messages?patientId=patient-a&doctorId=doctor') {
      const mode = new Headers(init?.headers).get('X-Chat-Page') ?? '';
      calls.push(mode);
      if (mode === 'around/m1') return ok({ messages: [message] });
      return ok({
        messages: [{ ...message, id: 'latest', interaction: null, message: 'Legutóbbi üzenet' }],
        hasMore: true,
        interactions: [
          { ...message, interaction: decided ? { ...offer, status: 'rejected' } : offer },
          { ...message, id: 'foreign-patient', patientId: 'patient-b' },
          { ...message, id: 'foreign-doctor', senderId: 'doctor-2' },
        ],
      });
    }
    if (url === '/api/patient-portal/appointments/appt/reject') {
      decided = true;
      return ok({ success: true, message: 'Mentve' });
    }
    throw new Error('Unexpected request: ' + url);
  }));
  render(<PatientMessages />);
  fireEvent.click(await screen.findByText('Dr. Példa'));
  const shortcut = await screen.findByRole('combobox', { name: /Ugrás a teendőhöz ./ });
  expect(shortcut.getAttribute('aria-label')).toContain('(1)');
  expect(screen.queryByText('Elfogadom')).toBeNull();
  fireEvent.change(shortcut, { target: { value: 'm1' } });
  fireEvent.click(await screen.findByText('Elutasítom'));
  fireEvent.click(screen.getByText('Igen, elutasítom'));
  expect(await screen.findByText('Elutasítva')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByText('Elfogadom')).toBeNull();
  expect(screen.getByText('Legutóbbi üzenet')).toBeTruthy();
  expect(calls).toEqual(['latest', 'around/m1', 'latest']);
});

it('loads the patient thread, replaces a decided card and scopes portal searches to the same doctor', async () => {
  window.history.replaceState({}, '', '/patient-portal/messages');
  const calls: string[] = [];
  let decided = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/messages')) expect(new Headers(init?.headers).get('X-Chat-Portal')).toBe('1');
    calls.push(url);
    const ok = (payload: unknown) => ({ ok: true, json: async () => payload });
    if (url === '/api/patient-portal/patient') return ok({ patient: { id: 'patient-a', nev: 'Páciens' } });
    if (url === '/api/patient-portal/recipients') return ok({ recipients: [] });
    if (url === '/api/patient-portal/conversations') return ok({
      conversations: [{ doctorId: 'doctor', doctorName: 'Dr. Keresés', unreadCount: 0 }],
    });
    if (url === '/api/messages?patientId=patient-a&doctorId=doctor') {
      return ok({ messages: [{ ...message, interaction: decided ? { ...offer, status: 'approved' } : offer }] });
    }
    if (url === '/api/patient-portal/appointments/appt/approve') {
      decided = true;
      return ok({ success: true, message: 'Elfogadva' });
    }
    if (url.startsWith('/api/messages/search?')) return ok({ hits: [], total: 0 });
    throw new Error('Unexpected request: ' + url);
  }));
  render(<PatientMessages />);
  fireEvent.click(await screen.findByText('Dr. Keresés'));
  fireEvent.click(await screen.findByText('Elfogadom'));
  fireEvent.click(screen.getByText('Igen, elfogadom'));
  expect(await screen.findByText('Elfogadva')).toBeTruthy();
  expect(screen.queryByText('Elfogadom')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Üzenetek keresése/ }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'kontroll' } });
  await waitFor(() => expect(calls).toContain('/api/messages/search?q=kontroll&patientId=patient-a&doctorId=doctor&limit=25'));
});

it.each(['chart', 'inbox'])('shows a read-only offer on the staff %s and syncs changes on focus', async view => {
  let card = offer;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const ok = (payload: unknown) => ({ ok: true, json: async () => payload });
    if (url === '/api/auth/me') return ok({ user: { id: 'doctor', role: 'admin' } });
    if (url === '/api/messages/conversations') return ok({
      conversations: [{ patientId: 'patient-a', patientName: 'Teszt Páciens', unreadCount: 0 }],
    });
    if (url === '/api/messages?patientId=patient-a') return ok({ messages: [{ ...message, interaction: card }] });
    throw new Error('Unexpected request: ' + url);
  }));
  if (view === 'inbox') {
    render(<PatientMessagesList />);
    fireEvent.click(await screen.findByText('Teszt Páciens'));
  } else {
    render(<ChartMessages patientId="patient-a" patientName="Teszt Páciens" />);
  }
  expect(await screen.findByText('Időpontajánlat')).toBeTruthy();
  expect(screen.queryByText('Elfogadom')).toBeNull();
  expect(screen.queryByText('Elutasítom')).toBeNull();
  card = { ...offer, status: 'rescheduled' };
  fireEvent.focus(window);
  expect(await screen.findByText('Módosítva')).toBeTruthy();
  expect(screen.queryByText('Válaszra vár')).toBeNull();
});
