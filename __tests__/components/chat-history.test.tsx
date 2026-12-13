import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageThread } from '@/components/messaging/MessageThread';
import { reconcileRows, useChatRefresh, useChatRows } from '@/hooks/useChatState';

const { renderBubble } = vi.hoisted(() => ({ renderBubble: vi.fn() }));
vi.mock('@/components/messaging/ChatMessageBubble', () => ({
  ChatMessageBubble: ({ message, onReply }: { message: { id: string }; onReply: (m: unknown) => void }) => {
    renderBubble();
    return <button data-message-id={message.id} onClick={() => onReply(message)}>{message.id}</button>;
  },
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const row = (n: number) => ({
  id: String(n), senderId: 'doctor', isFromMe: false, message: 'Test', createdAt: new Date(n * 1000),
});
describe('chat history and typing', () => {
  it.each([50, 250, 1000])('retains the rendered %i rows while the editor changes', count => {
    const messages = Array.from({ length: count }, (_, n) => row(n));
    const onReply = vi.fn();
    const profile = vi.fn();
    const view = (draft: string) => (
      <Profiler id="thread" onRender={profile}>
        <input readOnly value={draft} />
        <MessageThread messages={messages} onReply={() => onReply(draft)} />
      </Profiler>
    );
    const tree = render(view('first'));
    expect(renderBubble).toHaveBeenCalledTimes(count);
    tree.rerender(view('second'));
    tree.rerender(view('third'));
    expect(profile.mock.calls.length).toBeGreaterThan(1);
    expect(renderBubble).toHaveBeenCalledTimes(count);
    fireEvent.click(screen.getByText('0'));
    expect(onReply).toHaveBeenCalledWith('third');
  });

  it('keeps the first visible message in place when using the history button near the top', () => {
    const load = vi.fn();
    const tree = render(<MessageThread messages={[row(2)]} hasMore onLoadOlder={load} />);
    const list = screen.getByRole('log');
    const first = screen.getByText('2');
    const button = screen.getByRole('button', { name: 'Korábbi üzenetek' });
    // The global staff focus margin would scroll the list before the click.
    expect(button.style.scrollMarginBlock).toBe('0px');
    Object.defineProperties(list, { clientHeight: { value: 300 }, scrollHeight: { value: 1200 } });
    let position = 100;
    first.getBoundingClientRect = () => new DOMRect(0, position - list.scrollTop, 200, 30);
    list.scrollTop = 8;
    fireEvent.scroll(list);
    fireEvent.click(button);
    expect(load).toHaveBeenCalledOnce();
    position += 70;
    tree.rerender(<MessageThread messages={[row(1), row(2)]} hasMore onLoadOlder={load} />);
    expect(first.getBoundingClientRect().top).toBe(92);
  });

  it('does not pull a reader down and provides a jump within the log', () => {
    const tree = render(<MessageThread messages={[row(1)]} />);
    const list = screen.getByRole('log');
    Object.defineProperties(list, { clientHeight: { value: 300 }, scrollHeight: { value: 1200 } });
    list.scrollTop = 320;
    fireEvent.scroll(list);
    tree.rerender(<MessageThread messages={[row(1), row(2)]} />);
    expect(list.scrollTop).toBe(320);
    fireEvent.click(screen.getByRole('button', { name: /Új üzenetek/ }));
    expect(list.scrollTop).toBe(1200);
  });

  it('preserves incoming messages across an older page and fills a gap at a search hit', async () => {
    const pages = vi.fn().mockResolvedValueOnce(Response.json({ messages: [row(3), row(4)], hasMore: true }))
      .mockResolvedValueOnce(Response.json({ messages: [row(1)], hasMore: false }))
      .mockResolvedValueOnce(Response.json({ messages: [row(2), row(3)], hasMore: true }));
    vi.stubGlobal('fetch', pages);
    const { result } = renderHook(() => useChatRows<ReturnType<typeof row>>('test', { url: '/api/doctor-messages' }));
    act(() => result.current.replaceLoaded([row(5)], true));
    await act(async () => {
      result.current.history.onLoadOlder();
      result.current.receive(row(6));
    });
    expect(result.current.messages.map(m => m.id)).toEqual(['3', '4', '5', '6']);
    await act(async () => { await result.current.loadTarget('1'); });
    expect(result.current.history.gapAfter).toBe('1');
    await act(async () => { result.current.history.onFillGap(); });
    expect(result.current.history.gapAfter).toBeUndefined();
    expect(result.current.messages.map(m => m.id)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(pages.mock.calls.map(args => args[1].headers['X-Chat-Page'])).toEqual(['before/5', 'around/1', 'after/1']);
  });

  it('keeps sender identity, monotone delivery, and individual retries distinct', () => {
    const first = { ...row(1), clientMessageId: 'first', deliveryStatus: 'read' };
    const second = { ...row(2), clientMessageId: 'second', deliveryStatus: 'sent' };
    const third = { ...row(3), clientMessageId: 'first', senderId: 'other', deliveryStatus: 'sent' };
    const next = reconcileRows([first], [{ ...first, deliveryStatus: 'sent' }, second, third]);
    expect(next).toEqual([{ ...first, pending: false }, second, third]);
  });

  it('aborts superseded loads and counts the parent only once for a socket echo', () => {
    const { result } = renderHook(() => useChatRows<ReturnType<typeof row> & { replyCount?: number }>('a'));
    const first = result.current.startLoad();
    const second = result.current.startLoad();
    expect(first.signal.aborted).toBe(true);
    expect(first.isCurrent()).toBe(false);
    expect(second.isCurrent()).toBe(true);
    const reply = { ...row(2), replyToMessageId: '1', clientMessageId: 'pending-2' };
    act(() => {
      result.current.replaceLoaded([row(1)]);
      result.current.receive(reply);
      result.current.acceptSaved('pending-2', reply);
    });
    expect(result.current.messages[0].replyCount).toBe(1);
    expect(result.current.messages).toHaveLength(2);
  });

  it('coalesces focus and reconnect, and only polls the latest selection offline', () => {
    vi.useFakeTimers();
    const sync = vi.fn();
    const { rerender } = renderHook(({ connected, key }) => useChatRefresh(connected, () => sync(key)), {
      initialProps: { connected: false, key: 'a' },
    });
    rerender({ connected: false, key: 'b' });
    vi.advanceTimersByTime(15000);
    expect(sync).toHaveBeenCalledWith('b');
    vi.advanceTimersByTime(1000);
    rerender({ connected: true, key: 'b' });
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(30000);
    expect(sync).toHaveBeenCalledTimes(2);
  });
});
