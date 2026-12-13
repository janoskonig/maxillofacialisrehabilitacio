'use client';

/**
 * MessageComposer — közös, „pill” stílusú üzenetszerkesztő a chat felületekhez.
 *
 * Vezérelt (controlled): a szöveget a hívó tartja, hogy a csatorna-specifikus
 * csatolás-gombok (dokumentum / kontextus-link) ugyanazt a szöveget olvashassák
 * és módosíthassák. A komponens kezeli: az auto-növekvő textarea-t, az
 * Enter-küldést (Shift+Enter = új sor), a fókuszt (megnyitáskor), és a
 * küldés/letiltás állapotot. A reply-csík, a függő-linkek csík és a
 * csatolás-gombok slotként érkeznek, hogy egy komponens szolgálja ki a staff és
 * a portál felületet is.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Plus, Send, X } from 'lucide-react';
import { useChatWidth } from './useChatWidth';

interface MessageComposerProps {
  value: string;
  onChange: (value: string) => void;
  /** A hívó küldi az üzenetet (kiolvassa az értéket, POST-ol, törli a mezőt). */
  onSend: () => void;
  sending?: boolean;
  disabled?: boolean;
  placeholder?: string;

  /** Reply-mód csík a beviteli sor fölött (pl. `<ReplyComposerBar/>`). */
  replyBar?: ReactNode;
  /** Függő kontextus-linkek csíkja (pl. `<PendingContextLinksBar/>`). */
  pendingBar?: ReactNode;
  /** Vezető csatolás-gombok (dokumentum / kontextus-link). */
  attachSlot?: ReactNode;

  /** Enter küldjön (Shift+Enter mindig új sor). Mobilon érdemes `false`. Alap: true. */
  sendOnEnter?: boolean;
  /** Esc lenyomása a mezőben (pl. reply-mód lemondása). */
  onEscape?: () => void;
  /**
   * Ha változik, a textarea automatikusan fókuszt kap (pl. beszélgetésváltáskor
   * a kiválasztott azonosító). `null` → nincs auto-fókusz.
   */
  autoFocusKey?: string | null;

  /** Külső textarea-ref (pl. @mention dropdown-pozícionáláshoz). */
  textareaRef?: RefObject<HTMLTextAreaElement>;
  /** Kurzorpozíció-változás jelentése (pl. @mention kiváltásához). */
  onCursorChange?: (position: number) => void;
  /** Gépelés jelzése (typing indicator) — minden beírásnál hívódik. */
  onTyping?: () => void;
  /** Overlay a beviteli mező fölött (pl. `<PatientMention/>` dropdown). */
  overlay?: ReactNode;
  /**
   * Van küldésre váró csatolmány (pl. kép) — ilyenkor üres szöveggel is
   * engedélyezett a küldés.
   */
  hasAttachments?: boolean;
  /** Vágólapról beillesztett fájlok (pl. kép Ctrl+V-vel). */
  onPasteFiles?: (files: File[]) => void;
}

function ComposerAttachments({ compact, children, disabled }: {
  compact: boolean;
  children: ReactNode;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!compact || disabled) setOpen(false);
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [compact, disabled, open]);

  return (
    <div ref={root} className="relative shrink-0 self-end">
      {compact && (
        <button
          type="button"
          ref={trigger}
          disabled={disabled}
          aria-label="Csatolás"
          aria-expanded={open}
          aria-controls={id}
          className="mobile-touch-target grid place-items-center rounded-full bg-white dark:bg-gray-700 text-medical-primary dark:text-blue-200"
          onClick={() => setOpen(!open)}
        >
          {open ? <X size={20} /> : <Plus size={22} />}
        </button>
      )}
      {/* Keep the slot mounted. Its pickers and native file inputs must
          remain available after the originating button closes the menu. */}
      <div
        id={id}
        data-mode={!compact ? 'inline' : open ? 'open' : 'closed'}
        className="chat-attachments"
        onClick={(event) => {
          if (open && (event.target as Element).closest('button')) setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}

export function MessageComposer({
  value,
  onChange,
  onSend,
  sending = false,
  disabled = false,
  placeholder = 'Írj üzenetet…',
  replyBar,
  pendingBar,
  attachSlot,
  sendOnEnter = true,
  onEscape,
  autoFocusKey,
  textareaRef: externalRef,
  onCursorChange,
  onTyping,
  overlay,
  hasAttachments = false,
  onPasteFiles,
}: MessageComposerProps) {
  const internalRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = externalRef ?? internalRef;
  const { ref, wide } = useChatWidth(35);
  const hint = useId();
  const label = hasAttachments ? placeholder : 'Üzenet…';

  // Reflow on pane width changes and text edits, including pasted drafts.
  const fit = useCallback(() => {
    const field = textareaRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }, [textareaRef]);
  useLayoutEffect(fit, [fit, value, label]);
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field || typeof ResizeObserver === 'undefined') return;
    let width = field.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (width === field.clientWidth) return;
      width = field.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    });
    observer.observe(field);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [fit, textareaRef]);

  useEffect(() => {
    if (autoFocusKey && !window.matchMedia?.('(any-pointer: coarse), (hover: none)').matches) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [autoFocusKey, textareaRef]);

  const canSend = (value.trim().length > 0 || hasAttachments) && !sending && !disabled;

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onPasteFiles) return;
    const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0) return;
    e.preventDefault();
    onPasteFiles(files);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') {
      onEscape?.();
      return;
    }
    if (sendOnEnter && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) onSend();
    }
  };

  return (
    <div ref={ref} className="chat-composer flex flex-col min-h-0 min-w-0 border-t border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900">
      <div className="chat-previews min-h-0 overflow-y-auto overscroll-contain">
        {replyBar}
        {pendingBar}
      </div>
      <div className="shrink-0 p-1.5 sm:p-2">
        <div className="flex items-end gap-1.5 bg-gray-100 dark:bg-gray-800 rounded-3xl px-1 py-1">
          {attachSlot && (
            <ComposerAttachments compact={!wide} disabled={disabled || sending}>
              {attachSlot}
            </ComposerAttachments>
          )}
          <div className="chat-field flex-1 relative min-w-0 self-center">
            <span className="sr-only" id={hint}>{placeholder}</span>
            <textarea
              ref={textareaRef}
              value={value}
              onChange={(e) => {
                onChange(e.target.value);
                onCursorChange?.(e.target.selectionStart);
                if (e.target.value.trim()) onTyping?.();
              }}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              onSelect={(e) => onCursorChange?.((e.target as HTMLTextAreaElement).selectionStart)}
              rows={1}
              disabled={disabled}
              placeholder={label}
              aria-describedby={hint}
              title={placeholder}
              aria-label="Üzenet szövege"
              className="block w-full resize-none overflow-y-auto bg-transparent border-0 focus:ring-0 focus:outline-none text-sm text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 py-2 max-h-[140px]"
            />
            {overlay}
          </div>
          <button
            type="button"
            onClick={onSend}
            disabled={!canSend}
            aria-label="Küldés"
            onMouseDown={(e) => e.preventDefault()}
            className="mobile-touch-target flex-shrink-0 w-11 h-11 rounded-full bg-medical-primary text-white flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed enabled:hover:bg-medical-primary-dark transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-medical-primary focus-visible:ring-offset-2"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
