import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { MessagesShell } from '@/components/mobile/MessagesShell';
import { MessageComposer } from '@/components/messaging/MessageComposer';
import { useChatViewport } from '@/hooks/useKeyboardInset';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.style.removeProperty('font-size');
});

function panelWidth(width: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, width, 360));
  return (next: number) => {
    width = next;
    fireEvent(window, new Event('resize'));
  };
}

it('uses actual panel width and the portal scale without remounting an open thread', () => {
  const resize = panelWidth(767);
  const onBack = vi.fn();
  render(
    <MessagesShell
      listTitle="Betegek" conversationsList={<span>Beszélgetések</span>}
      showDetail detailHeader={<h3>Partner</h3>} onBack={onBack}
      detailContent={<textarea aria-label="Piszkozat" />}
    />,
  );
  expect(screen.queryByText('Beszélgetések')).toBeNull();
  const field = screen.getByLabelText('Piszkozat');
  resize(768);
  expect(screen.getByText('Beszélgetések')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Vissza' })).toBeNull();
  document.documentElement.style.fontSize = '20px';
  resize(900);
  expect(screen.getByLabelText('Piszkozat')).toBe(field);
  fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
  expect(onBack).toHaveBeenCalledOnce();
});

function Attachment() {
  const [picked, setPicked] = useState(false);
  return (
    <>
      <button onClick={() => setPicked(true)}>Kép</button>
      {picked && <div role="dialog">Célhely</div>}
    </>
  );
}

it('keeps the picker and draft alive after the compact attachment menu closes', () => {
  const resize = panelWidth(559);
  render(<MessageComposer value="Teszt" onChange={vi.fn()} onSend={vi.fn()} attachSlot={<Attachment />} />);
  const trigger = screen.getByRole('button', { name: 'Csatolás' });
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Kép' }));
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  resize(560);
  expect(screen.queryByRole('button', { name: 'Csatolás' })).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByDisplayValue('Teszt')).toBeTruthy();
});

function ChatPage() {
  const viewport = useChatViewport(true);
  return (
    <div ref={viewport} data-testid="page">
      <MessageComposer autoFocusKey="a" value="" onChange={vi.fn()} onSend={vi.fn()} />
    </div>
  );
}

it('only enters keyboard mode during editing and restores the page on blur or pinch zoom', () => {
  const viewport = Object.assign(new EventTarget(), { height: 260, offsetTop: 18, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  render(<ChatPage />);
  const page = screen.getByTestId('page');
  const field = screen.getByRole('textbox');
  expect(document.activeElement).not.toBe(field);
  expect(page.dataset.keyboard).toBeUndefined();
  act(() => field.focus());
  expect(page.dataset.keyboard).toBe('open');
  expect(page.style.getPropertyValue('--chat-height')).toBe('260px');
  expect(page.style.getPropertyValue('--chat-top')).toBe('18px');
  act(() => field.blur());
  expect(page.dataset.keyboard).toBeUndefined();
  act(() => field.focus());
  viewport.scale = 2;
  viewport.dispatchEvent(new Event('resize'));
  expect(page.style.getPropertyValue('--chat-height')).toBe('');
  expect(page.dataset.keyboard).toBeUndefined();
});
