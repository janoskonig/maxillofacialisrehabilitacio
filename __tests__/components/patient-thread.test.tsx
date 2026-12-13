import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { EventEmitter } from 'node:events';
import { usePatientThread } from '@/hooks/usePatientThread';
import { usePatientChatSearch } from '@/hooks/usePatientChatSearch';
import { ChatMemory, createChatMemory } from '@/hooks/useChatState';
import type { ReactNode } from 'react';

const { showToast, joinRoom, leaveRoom } = vi.hoisted(() => ({
  showToast: vi.fn(), joinRoom: vi.fn(), leaveRoom: vi.fn(),
}));
const socket = new EventEmitter();
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/contexts/SocketContext', () => ({
  useSocket: () => ({ socket, isConnected: true, joinRoom, leaveRoom }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const staff = (id: string) => ({ patientId: id, viewerId: 'doctor' });
const portal = (id: string) => ({ patientId: 'patient', viewerId: 'patient', portalDoctorId: id });
const row = (id: string, patientId = 'a') => ({
  id, patientId, senderType: 'patient', senderId: patientId, recipientDoctorId: 'doctor',
  readAt: null, createdAt: '2025-01-02T03:04:05.000Z', message: id,
});
const posted = () => fetchMock.mock.calls.filter(([url]) => url === '/api/messages')
  .map(([, init]) => JSON.parse(init!.body as string));

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset().mockImplementation(async () => response({ messages: [] }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  socket.removeAllListeners();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('patient thread identity', () => {
  it.each(['staff', 'portal'])('guards A → B → A, aborted results and drafts (%s)', async kind => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const last = deferred<Response>();
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(last.promise);
    const select = kind === 'portal' ? portal : staff;
    const message = (id: string, key: string) => kind === 'portal'
      ? { ...row(id, 'patient'), senderType: 'doctor', senderId: key }
      : row(id, key);
    const { result, rerender } = renderHook((id: string) => usePatientThread(select(id)), { initialProps: 'a' });
    act(() => {
      result.current.setNewMessage('draft A');
      result.current.setPendingContextLinks([{ entityType: 'patient', entityId: 'a', label: 'Dokumentum' }]);
      result.current.replyState.setReplyTarget({
        id: 'quote', senderId: 'peer', channel: 'patient', senderName: null, message: 'A', createdAt: new Date(),
      });
    });
    rerender('a');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender('b');
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(result.current.newMessage).toBe('');
    expect(result.current.pendingContextLinks).toHaveLength(0);
    expect(result.current.replyState.isReplying).toBe(false);
    act(() => result.current.setNewMessage('draft B'));
    rerender('a');
    expect(result.current.newMessage).toBe('draft A');
    expect(result.current.loading).toBe(true);
    expect(result.current.messages).toEqual([]);
    await act(async () => {
      second.resolve(response({ messages: [message('B', 'b')] }));
      first.resolve(response({ messages: [message('old A', 'a')] }));
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.messages).toEqual([]);
    await act(async () => {
      last.resolve(response({ messages: [message('new A', 'a'), message('alien', 'b')] }));
    });
    expect(result.current.messages.map(m => m.id)).toEqual(['new A']);
    expect(result.current.loading).toBe(false);
    if (kind === 'portal') {
      expect(joinRoom).not.toHaveBeenCalled();
      expect(leaveRoom).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ 'X-Chat-Portal': '1' });
    }
  });

  it.each(['socket-first', 'post-first'])('matches own echo and POST once and keeps new text (%s)', async order => {
    const ack = deferred<Response>();
    const { result } = renderHook(() => usePatientThread(staff('a')));
    await waitFor(() => expect(result.current.loading).toBe(false));
    fetchMock.mockReturnValueOnce(ack.promise);
    act(() => result.current.setNewMessage('first'));
    let sent!: Promise<void>;
    act(() => { sent = result.current.handleSendMessage(); });
    expect(result.current.newMessage).toBe('');
    expect(result.current.messages[0].pending).toBe(true);
    act(() => result.current.setNewMessage('next'));
    const message = { ...row('saved'), ...posted()[0], senderId: 'doctor', senderType: 'doctor' };
    const echo = () => socket.emit('new-message', { patientId: 'a', message });
    if (order === 'socket-first') act(() => { echo(); });
    expect(result.current.messages).toHaveLength(1);
    await act(async () => { ack.resolve(response({ message })); await sent; });
    act(() => {
      echo();
      socket.emit('new-message', { patientId: 'a', message: { ...row('other'), recipientDoctorId: 'other' } });
    });
    expect(result.current.messages.map(m => m.id)).toEqual(['saved']);
    expect(result.current.newMessage).toBe('next');
    expect(result.current.sending).toBe(false);
  });

  it('keeps the portal recipient and new draft when the previous POST finishes', async () => {
    const ack = deferred<Response>();
    const { result, rerender } = renderHook((id: string) => usePatientThread(portal(id)), { initialProps: 'one' });
    await waitFor(() => expect(result.current.loading).toBe(false));
    fetchMock.mockReturnValueOnce(ack.promise);
    act(() => result.current.setNewMessage('original'));
    let sent!: Promise<void>;
    act(() => { sent = result.current.handleSendMessage(); });
    expect(posted()[0].recipientDoctorId).toBe('one');
    rerender('two');
    act(() => result.current.setNewMessage('different draft'));
    const message = { ...row('confirmed', 'patient'), ...posted()[0] };
    await act(async () => {
      socket.emit('new-message', { patientId: 'patient', message });
      ack.resolve(response({ message }));
      await sent;
    });
    expect(result.current.newMessage).toBe('different draft');
    expect(result.current.messages).toHaveLength(0);
  });

  it.each(['network', '429'])('retries %s with the same key and metadata after remount', async kind => {
    const memory = createChatMemory();
    const wrapper = ({ children }: { children: ReactNode }) => <ChatMemory.Provider value={memory}>{children}</ChatMemory.Provider>;
    const first = renderHook(() => usePatientThread(staff('a')), { wrapper });
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    act(() => {
      first.result.current.setNewMessage('same');
      first.result.current.setPendingContextLinks([{ entityType: 'episode', entityId: 'E', label: 'Epizód' }]);
      first.result.current.replyState.setReplyTarget({
        id: 'quote', senderId: 'peer', channel: 'patient', senderName: null, message: 'A', createdAt: new Date(),
      });
    });
    if (kind === 'network') fetchMock.mockRejectedValueOnce(new Error('offline'));
    else fetchMock.mockResolvedValueOnce(response({ error: 'várjon' }, 429));
    await act(async () => first.result.current.handleSendMessage());
    expect(first.result.current.messages[0].deliveryStatus).toBe('failed');
    first.unmount();
    const { result } = renderHook(() => usePatientThread(staff('a')), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setNewMessage('next'));
    const message = { ...row('confirmed'), ...posted()[0], senderType: 'doctor', senderId: 'doctor' };
    fetchMock.mockResolvedValueOnce(response({ message }))
      .mockResolvedValueOnce(response({ link: { id: 'link' } }));
    await act(async () => result.current.retryFailedMessage(result.current.messages[0]));
    expect(posted()).toHaveLength(2);
    expect(posted()[1]).toEqual(posted()[0]);
    expect(posted()[1].replyToMessageId).toBe('quote');
    expect(result.current.messages[0].contextLinks).toEqual([{ id: 'link' }]);
    expect(result.current.newMessage).toBe('next');
  });

  it('retries skipped reads after a tab becomes visible even when the IDs are unchanged', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const id = '00000000-0000-4000-8000-000000000022';
    fetchMock.mockResolvedValueOnce(response({ messages: [row(id)] }))
      .mockResolvedValueOnce(response({ messages: [row(id)] }))
      .mockResolvedValueOnce(response({ success: true }));
    const { result } = renderHook(() => usePatientThread(staff('a')));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(result.current.unreadCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    expect(fetchMock.mock.calls[2][0]).toBe('/api/messages/' + id + '/read');
    expect(result.current.unreadCount).toBe(0);
  });

  it('batches only eligible rows, cancelling the previous selection’s delayed read', async () => {
    vi.useFakeTimers();
    const ids = Array.from({ length: 20 }, (_, i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0'));
    fetchMock.mockResolvedValueOnce(response({ messages: [row(ids[0])] }))
      .mockResolvedValueOnce(response({ messages: [...ids.map(id => row(id, 'b')), row('20000000-0000-4000-8000-000000000022')] }))
      .mockResolvedValueOnce(response({ ids }));
    const { rerender, result } = renderHook((id: string) => usePatientThread(staff(id)), { initialProps: 'a' });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    rerender('b');
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const read = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(read).toHaveLength(1);
    expect(read[0][0]).toBe('/api/messages/read');
    expect(JSON.parse(read[0][1]?.body as string)).toMatchObject({ patientId: 'b', ids: [...ids].reverse() });
    expect(result.current.unreadCount).toBe(0);
  });
});

it('cancels stale patient searches, hides previous names and requests the next page', async () => {
  vi.useFakeTimers();
  const first = deferred<Response>();
  fetchMock.mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(response({ patients: [{ id: 'new' }], hasMore: true }))
    .mockResolvedValueOnce(response({ patients: [{ id: 'second' }], hasMore: false }));
  const { result, rerender } = renderHook(q => usePatientChatSearch(true, q), { initialProps: 'one' });
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  rerender('two');
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => { first.resolve(response({ patients: [{ id: 'old' }] })); });
  expect(result.current.patients.map(p => p.id)).toEqual(['new']);
  act(() => result.current.more());
  await act(async () => { await vi.advanceTimersByTimeAsync(5); });
  expect(fetchMock.mock.calls[2][0]).toBe('/api/messages/patients?q=two&offset=1');
  expect(result.current.patients.map(p => p.id)).toEqual(['new', 'second']);
  rerender('third');
  expect(result.current.patients).toEqual([]);
  fetchMock.mockResolvedValueOnce(response({ patients: [{ id: 'new' }], hasMore: true }));
  rerender('two');
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  expect(fetchMock.mock.calls[3][0]).toBe('/api/messages/patients?q=two&offset=0');
  expect(result.current.patients.map(p => p.id)).toEqual(['new']);
});

it('retains the uploaded document marker across retries, without overwriting a new caption', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
  const { result } = renderHook(() => usePatientThread(staff('a')));
  await waitFor(() => expect(result.current.loading).toBe(false));
  const image = new File(['mock'], 'test.jpg', { type: 'image/jpeg' });
  const doc = '00000000-0000-4000-8000-000000000022';
  act(() => {
    result.current.handleImagesSelected([image]);
    result.current.setNewMessage('caption');
  });
  fetchMock.mockResolvedValueOnce(response({ document: { id: doc } }))
    .mockRejectedValueOnce(new Error('offline'));
  await act(async () => result.current.handleSendMessage());
  expect(revoke).toHaveBeenCalledWith('blob:preview');
  expect(result.current.pendingImages.images).toEqual([]);
  expect(result.current.messages[0].deliveryStatus).toBe('failed');
  expect(posted()[0].message).toBe(`caption\n[DOCUMENT_UPLOADED:chat::${doc}]`);
  act(() => result.current.setNewMessage('next text'));
  const message = { ...row('saved'), ...posted()[0], senderId: 'doctor', senderType: 'doctor' };
  fetchMock.mockResolvedValueOnce(response({ message }));
  await act(async () => result.current.retryFailedMessage(result.current.messages[0]));
  expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/documents'))).toHaveLength(1);
  expect(posted()[1]).toEqual(posted()[0]);
  expect(result.current.newMessage).toBe('next text');
});

it('does not retarget an upload in flight or remove the next patient’s image', async () => {
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
  const { result, rerender } = renderHook(id => usePatientThread(staff(id)), { initialProps: 'a' });
  await waitFor(() => expect(result.current.loading).toBe(false));
  const uploaded = deferred<Response>();
  const file = (name: string) => new File(['mock'], name, { type: 'image/jpeg' });
  act(() => result.current.handleImagesSelected([file('first.jpg')]));
  fetchMock.mockReturnValueOnce(uploaded.promise);
  let sent!: Promise<void>;
  act(() => { sent = result.current.handleSendMessage(); });
  rerender('b');
  act(() => result.current.handleImagesSelected([file('second.jpg')]));
  fetchMock.mockImplementationOnce(async () => response({
    message: { ...row('saved'), ...posted()[0], senderId: 'doctor', senderType: 'doctor' },
  }));
  await act(async () => {
    uploaded.resolve(response({ document: { id: '00000000-0000-4000-8000-000000000022' } }));
    await sent;
  });
  expect(posted()[0].patientId).toBe('a');
  expect(result.current.messages).toEqual([]);
  expect(result.current.pendingImages.images.map(img => img.file.name)).toEqual(['second.jpg']);
});

it('retries failed context attachment without resending the message or previous links', async () => {
  const { result, rerender } = renderHook((id: string) => usePatientThread(staff(id)), { initialProps: 'a' });
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => {
    result.current.setNewMessage('text');
    result.current.setPendingContextLinks([
      { entityType: 'episode', entityId: 'E', label: 'Epizód' },
      { entityType: 'appointment', entityId: 'T', label: 'Időpont' },
    ]);
  });
  fetchMock.mockImplementationOnce(async () => response({
    message: { ...row('saved'), ...posted()[0], senderId: 'doctor', senderType: 'doctor' },
  })).mockResolvedValueOnce(response({ link: { id: 'one' } }))
    .mockResolvedValueOnce(response({ error: 'failed' }, 500));
  await act(async () => result.current.handleSendMessage());
  expect(result.current.messages[0].deliveryStatus).toBe('failed');
  const confirmed = { ...row('saved'), ...posted()[0], senderId: 'doctor', senderType: 'doctor' };
  rerender('b');
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.messages).toEqual([]);
  fetchMock.mockResolvedValueOnce(response({ messages: [confirmed] }));
  rerender('a');
  await waitFor(() => expect(result.current.loading).toBe(false));
  act(() => {
    socket.emit('message-read', { messageId: 'saved', patientId: 'a' });
    socket.emit('new-message', { patientId: 'a', message: confirmed });
  });
  expect(result.current.messages[0].deliveryStatus).toBe('failed');
  act(() => result.current.setPendingContextLinks([{ entityType: 'task', entityId: 'N', label: 'Feladat' }]));
  fetchMock.mockResolvedValueOnce(response({ link: { id: 'two' } }));
  await act(async () => result.current.retryFailedMessage(result.current.messages[0]));
  expect(posted()).toHaveLength(1);
  expect(result.current.messages[0].contextLinks?.map(link => link.id)).toEqual(['one', 'two']);
  expect(result.current.pendingContextLinks[0].entityId).toBe('N');
});
