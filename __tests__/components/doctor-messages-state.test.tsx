import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { EventEmitter } from 'node:events';
import type { Socket } from 'socket.io-client';
import { useDoctorMessages } from '@/hooks/useDoctorMessages';
import { ChatMemory, createChatMemory } from '@/hooks/useChatState';
import { DoctorMessages } from '@/components/DoctorMessages';

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'me', role: 'admin' }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/contexts/SocketContext', () => ({ useSocket: () => ({ socket: null, isConnected: false }) }));
vi.mock('@/hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('@/components/mobile/MessagesShell', () => ({
  MessagesShell: ({ conversationsList, detailContent }: { conversationsList: ReactNode; detailContent: ReactNode }) =>
    <>{conversationsList}{detailContent}</>,
}));
vi.mock('@/components/messaging/MessageThread', () => ({
  MessageThread: ({ messages }: { messages: { id: string; message: string }[] }) =>
    <div role="log">{messages.map((m) => <span key={m.id}>{m.message}</span>)}</div>,
}));

const peers = ['A', 'B'].map((doctorId) => ({
  type: 'individual', doctorId, doctorName: 'Dr. ' + doctorId, unreadCount: 0,
}));
const incoming = (senderId: string, id = senderId) => ({
  id, senderId, recipientId: 'me', message: id, createdAt: '2026-01-02T10:00:00Z',
});
const response = (data: unknown) => Response.json(data);
const fetchMock = vi.fn(async (url: string, _init?: RequestInit): Promise<Response> => {
  if (url.endsWith('?conversations=true')) return response({ conversations: peers });
  return response({ messages: [], count: 0, participants: [], doctors: [] });
});
function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}
const posted = () => fetchMock.mock.calls.filter(([url, opts]) =>
  url === '/api/doctor-messages' && opts?.method === 'POST',
).map(([, opts]) => JSON.parse(opts?.body as string));

async function mount(memory = createChatMemory()) {
  const events = new EventEmitter();
  const socket = events as unknown as Socket;
  const { result, unmount } = renderHook(() => useDoctorMessages({ socket, isConnected: true }), {
    wrapper: ({ children }) => <ChatMemory.Provider value={memory}>{children}</ChatMemory.Provider>,
  });
  await act(async () => {});
  return { result, events, unmount };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('doctor conversation state', () => {
  it('discards late results for A → B → A including the earlier A, without locking the list', async () => {
    const { result } = await mount();
    const [a, b, next] = [deferred(), deferred(), deferred()];
    fetchMock.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(next.promise);
    act(() => result.current.selectDoctor('A', 'Dr. A'));
    act(() => result.current.selectDoctor('B', 'Dr. B'));
    act(() => result.current.selectDoctor('A', 'Dr. A'));
    expect(result.current.loading).toBe(false);
    expect(result.current.threadLoading).toBe(true);
    await act(async () => b.resolve(response({ messages: [incoming('B')] })));
    expect(result.current.messages).toEqual([]);
    expect(result.current.threadLoading).toBe(true);
    await act(async () => next.resolve(response({ messages: [incoming('A', 'fresh')] })));
    await act(async () => a.resolve(response({ messages: [incoming('A', 'old')] })));
    const calls = fetchMock.mock.calls.length;
    act(() => result.current.selectDoctor('A', 'Dr. A'));
    expect(result.current.messages.map(m => m.id)).toEqual(['fresh']);
    expect(result.current.threadLoading).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    const signals = fetchMock.mock.calls.filter(([url]) => url.includes('?recipientId=')).map(([, options]) => options?.signal?.aborted);
    expect(signals).toEqual([true, true, false]);
  });

  it('isolates text drafts and keeps the new text on late POST success in a different thread', async () => {
    render(<ChatMemory.Provider value={createChatMemory()}><DoctorMessages /></ChatMemory.Provider>);
    const input = () => screen.getByLabelText('Üzenet szövege') as HTMLTextAreaElement;
    const type = (value: string) => fireEvent.change(input(), { target: { value } });
    const select = async (id: string) => {
      const row = await screen.findByRole('option', { name: new RegExp('Dr. ' + id) });
      await act(async () => { fireEvent.click(row); });
    };
    await select('A');
    type('First message');
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Küldés' }));
    expect(input().value).toBe('');
    type('A draft');
    await select('B');
    expect(input().value).toBe('');
    type('B draft');
    const sent = { ...posted()[0], id: 'saved', senderId: 'me', createdAt: new Date() };
    await act(async () => pending.resolve(response({ message: sent })));
    expect(input().value).toBe('B draft');
    expect(screen.getByRole('log').textContent).not.toContain('First message');
    await select('A');
    expect(input().value).toBe('A draft');
    await select('B');
    expect(input().value).toBe('B draft');
  });

  it.each(['socket', 'POST'])('deduplicates an own echo with %s first without merging distinct identical texts', async (first) => {
    const { result, events } = await mount();
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    for (const id of ['one', 'two']) {
      const pending = deferred();
      fetchMock.mockReturnValueOnce(pending.promise);
      act(() => { void result.current.sendMessage('same'); });
      const sent = { ...posted().at(-1), id, senderId: 'me', createdAt: new Date() };
      const socket = () => act(() => { events.emit('new-doctor-message', { message: sent, groupId: null }); });
      const http = () => act(async () => pending.resolve(response({ message: sent })));
      if (first === 'socket') { socket(); await http(); } else { await http(); socket(); }
    }
    expect(result.current.messages.map(m => m.id)).toEqual(['one', 'two']);
    expect(result.current.messages.every(m => !m.pending)).toBe(true);
  });

  it.each(['429', 'offline'])('retries %s with the original recipient, quote, links and client ID', async (failure) => {
    const { result } = await mount();
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    if (failure === 'offline') fetchMock.mockRejectedValueOnce(new TypeError('network'));
    else fetchMock.mockResolvedValueOnce(Response.json({}, { status: 429 }));
    await act(async () => {
      await result.current.sendMessage('hello', ['patient'], [{ entityType: 'task', entityId: 'task', label: 'Task' }],
        { id: 'quoted', senderId: 'A', channel: 'doctor', senderName: 'Dr. A', message: 'Old', createdAt: new Date('2026-01-01') });
    });
    const failed = result.current.messages[0];
    expect(failed.deliveryStatus).toBe('failed');
    await act(async () => result.current.selectDoctor('B', 'Dr. B'));
    expect(await result.current.retryMessage(failed)).toBe(false);
    expect(result.current.messages).toHaveLength(0);
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    const request = posted()[0];
    fetchMock.mockResolvedValueOnce(response({ message: { ...request, id: 'ok', senderId: 'me', createdAt: new Date() } }));
    fetchMock.mockResolvedValueOnce(response({ link: { id: 'attached' } }));
    await act(async () => { await result.current.retryMessage(result.current.messages[0]); });
    expect(posted()).toEqual([request, request]);
    expect(request).toMatchObject({ recipientId: 'A', confirmedPatientIds: ['patient'], replyToMessageId: 'quoted' });
    expect(result.current.messages[0]).toMatchObject({ id: 'ok', contextLinks: [{ id: 'attached' }] });
  });

  it.each(['lost POST', 'failed link'])('retries only the missing link on an acknowledged message after %s', async (failure) => {
    const { result, events } = await mount();
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    const pending = deferred();
    fetchMock.mockReturnValueOnce(pending.promise);
    act(() => {
      void result.current.sendMessage('hello', [], [{ entityType: 'task', entityId: 'task', label: 'Task' }]);
    });
    const saved = { ...posted()[0], id: 'ok', senderId: 'me', createdAt: new Date(), deliveryStatus: 'sent' };
    act(() => { events.emit('new-doctor-message', { message: saved }); });
    if (failure === 'lost POST') {
      await act(async () => pending.resolve(Response.json({}, { status: 503 })));
    } else {
      fetchMock.mockResolvedValueOnce(Response.json({}, { status: 503 }));
      await act(async () => pending.resolve(response({ message: saved })));
    }
    await act(async () => result.current.selectDoctor('B', 'Dr. B'));
    fetchMock.mockResolvedValueOnce(response({ messages: [saved] }));
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    expect(result.current.messages[0]).toMatchObject({ id: 'ok', deliveryStatus: 'failed' });
    fetchMock.mockResolvedValueOnce(response({ link: { id: 'attached' } }));
    await act(async () => { await result.current.retryMessage(result.current.messages[0]); });
    expect(posted()).toHaveLength(1);
    expect(result.current.messages[0]).toMatchObject({
      id: 'ok', deliveryStatus: 'sent', contextLinks: [{ id: 'attached' }],
    });
  });

  it('retains a failed context link when its POST finishes after leaving the doctor tab', async () => {
    const memory = createChatMemory();
    const before = await mount(memory);
    await act(async () => before.result.current.selectDoctor('A', 'Dr. A'));
    const link = deferred();
    const message = { id: 'ok', message: 'hello', recipientId: 'A', senderId: 'me', createdAt: new Date() };
    fetchMock.mockResolvedValueOnce(response({ message })).mockReturnValueOnce(link.promise);
    await act(async () => {
      void before.result.current.sendMessage('hello', [], [{ entityType: 'task', entityId: 'task', label: 'Task' }]);
    });
    before.unmount();
    await act(async () => link.resolve(Response.json({}, { status: 503 })));
    const after = await mount(memory);
    const saved = { ...message, clientMessageId: posted()[0].clientMessageId };
    fetchMock.mockResolvedValueOnce(response({ messages: [saved] }));
    await act(async () => after.result.current.selectDoctor('A', 'Dr. A'));
    expect(after.result.current.messages[0]).toMatchObject({ id: 'ok', deliveryStatus: 'failed' });
    fetchMock.mockResolvedValueOnce(response({ link: { id: 'attached' } }));
    await act(async () => { await after.result.current.retryMessage(after.result.current.messages[0]); });
    expect(posted()).toHaveLength(1);
    expect(after.result.current.messages[0].contextLinks).toEqual([{ id: 'attached' }]);
  });

  it('reuses an uploaded image marker and client ID when only the message POST failed', async () => {
    const { result } = await mount();
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    const attachmentId = '00000000-0000-4000-8000-000000000001';
    fetchMock.mockResolvedValueOnce(response({ attachment: { id: attachmentId } }))
      .mockRejectedValueOnce(new TypeError('network'));
    await act(async () => {
      await result.current.sendMessage('caption', [], [], null, {
        file: new File(['mock'], 'test.jpg', { type: 'image/jpeg' }),
        target: { kind: 'doctor-attachment' },
      });
    });
    const request = posted()[0];
    expect(request.message).toContain('caption');
    expect(request.message).toContain('[CHAT_IMAGE:' + attachmentId + ']');
    const failed = result.current.messages[0];
    expect(failed.deliveryStatus).toBe('failed');
    fetchMock.mockResolvedValueOnce(response({ message: { ...request, id: 'ok', senderId: 'me', createdAt: new Date() } }));
    await act(async () => { await result.current.retryMessage(failed); });
    expect(posted()).toEqual([request, request]);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/attachments'))).toHaveLength(1);
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].id).toBe('ok');
  });

  it('retries an unacknowledged read after a focus refresh without a tight retry loop', async () => {
    vi.useFakeTimers();
    const { result } = await mount();
    const messages = [incoming('A', '00000000-0000-4000-8000-000000000001')];
    fetchMock.mockResolvedValueOnce(response({ messages }));
    await act(async () => result.current.selectDoctor('A', 'Dr. A'));
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    const readCount = () => fetchMock.mock.calls.filter(([url]) => url.endsWith('/read')).length;
    expect(readCount()).toBe(1);
    expect(result.current.messages[0].readAt).toBeFalsy();
    fetchMock.mockResolvedValueOnce(response({ conversations: peers }))
      .mockResolvedValueOnce(response({ count: 1 }))
      .mockResolvedValueOnce(response({ messages }));
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(readCount()).toBe(2);
    expect(result.current.messages[0].readAt).toBeTruthy();
  });

  it('marks 20 group messages with one PUT and no thread reload', async () => {
    vi.useFakeTimers();
    const { result } = await mount();
    const rows = Array.from({ length: 20 }, (_, i) => ({
      ...incoming('peer', '00000000-0000-4000-8000-' + String(i).padStart(12, '0')), groupId: 'g',
    }));
    fetchMock.mockResolvedValueOnce(response({ messages: rows }));
    await act(async () => result.current.selectGroup('g', 'Group'));
    fetchMock.mockResolvedValueOnce(response({ ids: rows.map(m => m.id) }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    const calls = fetchMock.mock.calls;
    expect(calls.filter(([url]) => url.includes('?groupId='))).toHaveLength(1);
    expect(calls.filter(([url]) => url.endsWith('/read'))).toHaveLength(1);
    expect(result.current.messages.every(m => m.readBy?.some(r => r.userId === 'me'))).toBe(true);
  });
});
