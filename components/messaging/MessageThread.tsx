'use client';

/**
 * MessageThread — közös, görgethető üzenetlista a chat felületekhez.
 *
 * Felelőssége (korábban inline duplikálva minden konténerben):
 *  - nap-elválasztók + egymást követő üzenet-csoportosítás (`decorateMessages`),
 *  - automatikus aljára-görgetés új üzenetnél (ha a felhasználó alul van),
 *  - felül-görgetéses régebbi-üzenet betöltés (`onLoadOlder`),
 *  - üres / betöltési állapot,
 *  - „gépel…” indikátor,
 *  - `role="log"` + `aria-live` az akadálymentességhez.
 *
 * A buborékot a meglévő `ChatMessageBubble` rendereli; a csatorna-specifikus
 * dolgokat (szövegrender, avatar, csoport-footer) a hívó adja callbackként.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Loader2 } from 'lucide-react';
import { ChatMessageBubble, type ChatBubbleMessage } from './ChatMessageBubble';
import { PatientInteractionCard } from './PatientInteractionCard';
import { decorateMessages } from '@/lib/messaging/group-messages';

interface MessageThreadProps {
  messages: ChatBubbleMessage[];
  onInteractionRefresh?: () => Promise<void>;
  loading?: boolean;
  /** Tartalom üres listánál (a hívó adja a kontextus-specifikus szöveget). */
  emptyState?: ReactNode;
  currentUserId?: string | null;

  renderText?: (text: string, message: ChatBubbleMessage) => ReactNode;
  onReply?: (message: ChatBubbleMessage) => void;
  onQuoteClick?: (messageId: string) => void;
  onRetry?: (message: ChatBubbleMessage) => void;
  onReplyThreadToggle?: (parentMessageId: string) => void;
  isThreadCollapsed?: (parentMessageId: string) => boolean;

  /**
   * Jogosultság a kontextus-linkek eltávolítására (staff felület). A gomb
   * ténylegesen csak a saját, nem-függő üzeneteknél jelenik meg.
   */
  canRemoveContextLinks?: boolean;
  onRemoveContextLink?: (messageId: string, linkId: string) => void;

  /** 064: egy kétértelmű beteg-említés feloldása az elküldött üzeneten. */
  onResolveMention?: (messageId: string, matchedText: string, patientId: string) => void;

  /** Feladó-név a buborék fölött (csak nem-saját). Csoportban hasznos; 1:1-ben kikapcsolható. */
  showSenderName?: boolean;

  /** Saját buborék színárnyalata (`green` a beteg-portálhoz). */
  ownTone?: 'primary' | 'green';

  /** Külső görgető-konténer ref (pl. keresés „ugorj az üzenethez” funkcióhoz). */
  containerRef?: RefObject<HTMLDivElement>;

  /** Avatar a nem-saját üzenetekhez (a blokk utolsó buborékján jelenik meg). */
  renderAvatar?: (message: ChatBubbleMessage) => ReactNode;
  /** Buborék-belső footer (pl. csoport „olvasták” lista). */
  renderBubbleFooter?: (message: ChatBubbleMessage) => ReactNode;

  /**
   * Ha változik, a lista azonnal az aljára görget (pl. beszélgetésváltáskor a
   * kiválasztott azonosító). Független az új-üzenet-görgetéstől.
   */
  scrollAnchorKey?: string | null;

  /** „gépel…” indikátor szövege, vagy `null`/`undefined` ha senki nem gépel. */
  typingLabel?: string | null;

  /** Felül-görgetéskor hívódik régebbi üzenetek betöltéséhez. */
  onLoadOlder?: () => void;
  hasMore?: boolean;
  gapAfter?: string;
  onFillGap?: () => void;
  loadingOlder?: boolean;

  className?: string;
}

const NEAR_BOTTOM_PX = 120;

export function MessageThread({
  messages,
  loading = false,
  emptyState,
  currentUserId,
  onInteractionRefresh,
  renderText,
  onReply,
  onQuoteClick,
  onRetry,
  onReplyThreadToggle,
  isThreadCollapsed,
  canRemoveContextLinks = false,
  onRemoveContextLink,
  onResolveMention,
  showSenderName = true,
  ownTone = 'primary',
  containerRef,
  renderAvatar,
  renderBubbleFooter,
  scrollAnchorKey,
  typingLabel,
  onLoadOlder,
  hasMore = false,
  loadingOlder = false,
  gapAfter, onFillGap,
  className = '',
}: MessageThreadProps) {
  const internalScrollRef = useRef<HTMLDivElement>(null);
  const scrollRef = containerRef ?? internalScrollRef;
  const content = useRef<HTMLDivElement>(null);
  const [unseen, setUnseen] = useState(false);
  const near = useRef(true);
  const previous = useRef<string | undefined>();
  const anchor = useRef<{ node: HTMLElement; top: number } | null>(null);
  const tail = messages[messages.length - 1]?.id;
  const decorated = useMemo(() => decorateMessages(messages), [messages]);

  const capture = () => {
    const el = scrollRef.current;
    if (!el || near.current) { anchor.current = null; return; }
    const top = el.getBoundingClientRect().top;
    // A lapozással hosszúra nőtt szálban is kevés méretmérés kell.
    const nodes = el.querySelectorAll<HTMLElement>('[data-message-id]');
    let low = 0;
    let high = nodes.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (nodes[mid].getBoundingClientRect().bottom > top) high = mid;
      else low = mid + 1;
    }
    const node = nodes[low];
    anchor.current = node ? { node, top: node.getBoundingClientRect().top - top } : null;
  };

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    near.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    if (near.current) setUnseen(false);
    capture();
    if (el.scrollTop <= 0 && !near.current && hasMore && !loadingOlder) onLoadOlder?.();
  };

  useLayoutEffect(() => {
    near.current = true;
    anchor.current = null;
    previous.current = undefined;
    setUnseen(false);
  }, [scrollAnchorKey]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const adjust = () => {
      if (near.current) el.scrollTop = el.scrollHeight;
      else if (anchor.current && el.contains(anchor.current.node)) {
        const { node, top } = anchor.current;
        el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - top;
      }
    };
    adjust();
    if (!near.current && previous.current && tail !== previous.current &&
        messages.some(m => m.id === previous.current)) setUnseen(true);
    previous.current = tail;
    // Keresés és idézet közvetlenül felülírhatja az automatikus pozíciót.
    const manual = () => { near.current = false; capture(); };
    el.addEventListener('chat-jump', manual);
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(adjust);
    resize?.observe(el);
    if (content.current) resize?.observe(content.current);
    return () => {
      el.removeEventListener('chat-jump', manual);
      resize?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollRef, scrollAnchorKey, messages, tail, loadingOlder, hasMore, typingLabel]);

  // A szülő minden leütéskor új eseménykezelőket adhat. A rajzolt
  // sorok maradnak, az esemény mindig a legfrissebb műveletet hívja.
  const actions = useRef({ onReply, onQuoteClick, onRetry, onReplyThreadToggle, onRemoveContextLink, onResolveMention, onFillGap });
  useLayoutEffect(() => {
    actions.current = { onReply, onQuoteClick, onRetry, onReplyThreadToggle, onRemoveContextLink, onResolveMention, onFillGap };
  });
  const rows = useMemo(() => decorated.map(({ message, showDaySeparator, dayLabel, isFirstInGroup, isLastInGroup }) => (
        <div key={message.id} className={isFirstInGroup ? 'mt-3 first:mt-0' : 'mt-0.5'}>
          {showDaySeparator && dayLabel && (
            <div className="flex justify-center my-3" role="separator" aria-label={dayLabel}>
              <span className="text-xs text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 px-3 py-1 rounded-full">
                {dayLabel}
              </span>
            </div>
          )}
          {message.interaction ? (
            <PatientInteractionCard id={message.id} interaction={message.interaction}
              createdAt={message.createdAt} onRefresh={onInteractionRefresh} />
          ) : (
            <ChatMessageBubble
              message={message}
              currentUserId={currentUserId}
              renderText={renderText}
              onReply={onReply ? (...args) => actions.current.onReply?.(...args) : undefined}
              onQuoteClick={onQuoteClick ? (...args) => actions.current.onQuoteClick?.(...args) : undefined}
              onRetry={onRetry ? (...args) => actions.current.onRetry?.(...args) : undefined}
              onReplyThreadToggle={onReplyThreadToggle ? (...args) => actions.current.onReplyThreadToggle?.(...args) : undefined}
              replyThreadCollapsed={isThreadCollapsed ? isThreadCollapsed(message.id) : false}
              showSenderLabel={showSenderName}
              ownTone={ownTone}
              canRemoveContextLinks={
                canRemoveContextLinks && message.isFromMe && message.deliveryStatus !== 'pending'
              }
              onRemoveContextLink={onRemoveContextLink ? (...args) => actions.current.onRemoveContextLink?.(...args) : undefined}
              onResolveMention={onResolveMention ? (...args) => actions.current.onResolveMention?.(...args) : undefined}
              isFirstInGroup={isFirstInGroup}
              isLastInGroup={isLastInGroup}
              avatarSlot={!message.isFromMe && renderAvatar ? renderAvatar(message) : undefined}
              bubbleFooter={renderBubbleFooter ? renderBubbleFooter(message) : undefined}
            />
          )}
          {message.id === gapAfter && (
            <button type="button" className="block mx-auto min-h-11 text-sm text-medical-primary underline"
              disabled={loadingOlder} onClick={() => actions.current.onFillGap?.()}>
              Köztes üzenetek betöltése
            </button>
          )}
        </div>
      )),
    // A renderelők a szál adatait olvassák. Új üzenet, jogosultság vagy
    // szálváltás új sorokat eredményez, a piszkozat gépelése nem.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [decorated, currentUserId, onInteractionRefresh, canRemoveContextLinks, showSenderName, ownTone, scrollAnchorKey, gapAfter, loadingOlder]);

  return (
    <div className="relative min-h-0 min-w-0 flex-1 flex flex-col">
      <div ref={scrollRef} onScroll={handleScroll} role="log" aria-live="polite" aria-label="Üzenetek"
        aria-busy={loading} style={{ overflowAnchor: 'none' }}
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-2 sm:px-4 py-2 ${className}`}>
        <div ref={content} className={messages.length ? 'flow-root' : 'h-full flex items-center justify-center text-sm text-gray-500'}>
          {!messages.length && (loading
            ? <Loader2 className="w-5 h-5 animate-spin" aria-label="Betöltés" />
            : emptyState ?? <p>Még nincs üzenet.</p>)}
          {hasMore && (
            <button type="button" onClick={onLoadOlder} disabled={loadingOlder}
              style={{ scrollMarginBlock: '0px' }}
              className="block mx-auto min-h-11 text-xs text-gray-500 dark:text-gray-400 hover:text-medical-primary underline">
              {loadingOlder ? 'Betöltés…' : 'Korábbi üzenetek'}
            </button>
          )}
          {rows}
          {typingLabel && (
            <div className="flex items-center gap-2 mt-3 pl-9" aria-live="polite">
              <span className="inline-flex gap-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl px-3 py-2">
                <Dot /> <Dot delay="150ms" /> <Dot delay="300ms" />
              </span>
              <span className="text-xs text-gray-400 dark:text-gray-500">{typingLabel}</span>
            </div>
          )}
        </div>
      </div>
      {unseen && (
        <button type="button" className="absolute bottom-2 left-1/2 -translate-x-1/2 min-h-11 rounded-full bg-medical-primary px-4 text-sm text-white shadow"
          onClick={() => {
            near.current = true;
            anchor.current = null;
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
            setUnseen(false);
          }}>Új üzenetek ↓</button>
      )}
    </div>
  );
}

function Dot({ delay = '0ms' }: { delay?: string }) {
  return (
    <span
      className="w-1.5 h-1.5 rounded-full bg-gray-400 dark:bg-gray-500 animate-bounce"
      style={{ animationDelay: delay }}
    />
  );
}
