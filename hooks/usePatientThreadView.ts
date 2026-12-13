'use client';

import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { usePatientThread } from '@/hooks/usePatientThread';
import { useReplyThreadCollapse } from '@/components/messaging/useReplyThreadCollapse';
import { filterMessagesByThreadCollapse } from '@/lib/messaging/reply-thread-visibility';
import { buildQuotedMessagePreview } from '@/lib/message-reply';
import { highlightMessageElement, scrollToMessageWithRetry } from '@/lib/messaging/search-navigation';
import type { ChatBubbleMessage } from '@/components/messaging/ChatMessageBubble';
import type { MessageSearchHit } from '@/lib/types/messaging';
import { useRegisterMessageSearch } from '@/hooks/useRegisterMessageSearch';
import { useTouchDevice } from '@/hooks/useTouchDevice';

type Options = Parameters<typeof usePatientThread>[0] & {
  name?: string | null;
  searchId: string;
  prepareHit?: (hit: MessageSearchHit) => Promise<void>;
}

/** Shared display and interaction rules for both sides of a patient thread. */
export function usePatientThreadView(options: Options) {
  const thread = usePatientThread(options);
  const { key, messages, replyState, loadTarget, history, retryFailedMessage } = thread;
  const { viewerId, name, patientId, portalDoctorId, searchId, prepareHit } = options;
  const portal = portalDoctorId !== undefined;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const touch = useTouchDevice();
  const { collapsedRoots, isCollapsed, toggleThread, resetThreads } = useReplyThreadCollapse();
  useLayoutEffect(resetThreads, [key, resetThreads]);

  const scrollToMessage = useCallback((id: string) => {
    const container = messagesContainerRef.current;
    return !!container && highlightMessageElement(id, container);
  }, []);

  const loadAndReveal = useCallback(async (id: string) => {
    resetThreads();
    await loadTarget(id);
  }, [loadTarget, resetThreads]);

  useRegisterMessageSearch({
    id: searchId,
    channel: 'patient',
    scope: { patientId: patientId ?? undefined, doctorId: portalDoctorId ?? undefined },
    messagesContainerRef,
    scrollToMessage,
    focusComposer: () => { if (!touch) textareaRef.current?.focus({ preventScroll: true }); },
    prepareHit: prepareHit ?? (async () => {}),
    loadTarget: loadAndReveal,
  });

  const messageById = useMemo(() => new Map(messages.map(row => [row.id, row])), [messages]);
  const bubbleMessages = useMemo<ChatBubbleMessage[]>(() =>
    filterMessagesByThreadCollapse(messages, collapsedRoots).map(row => {
      const isFromMe = row.senderType === (portal ? 'patient' : 'doctor') && row.senderId === viewerId;
      return {
        ...row,
        isFromMe,
        senderName: isFromMe ? 'Én' : row.senderType === 'doctor' && !portal
          ? row.senderEmail || 'Orvos' : name || (portal ? 'Orvos' : 'Beteg'),
        deliveryStatus: row.pending ? 'pending' : row.deliveryStatus ?? (row.readAt ? 'read' : 'sent'),
      };
    }), [messages, collapsedRoots, portal, viewerId, name]);

  const threadProps = {
    ...history,
    containerRef: messagesContainerRef,
    messages: bubbleMessages,
    currentUserId: viewerId,
    loading: thread.loading,
    scrollAnchorKey: key,
    showSenderName: false,
    onReply: (bubble: ChatBubbleMessage) => {
      const row = messageById.get(bubble.id);
      if (!row || row.pending || row.deliveryStatus === 'failed') return;
      replyState.setReplyTarget(buildQuotedMessagePreview({
        id: row.id, channel: 'patient', senderId: row.senderId, senderName: bubble.senderName ?? null,
        message: row.message, createdAt: row.createdAt,
      }));
      textareaRef.current?.focus();
    },
    onQuoteClick: async (id: string) => {
      if (scrollToMessage(id)) return;
      await loadAndReveal(id);
      await scrollToMessageWithRetry(scrollToMessage, id);
    },
    onReplyThreadToggle: (id: string) => {
      const first = isCollapsed(id) && messages.find(row => row.replyToMessageId === id);
      toggleThread(id);
      if (first) requestAnimationFrame(() => scrollToMessage(first.id));
    },
    isThreadCollapsed: isCollapsed,
    onRetry: (bubble: ChatBubbleMessage) => {
      const row = messageById.get(bubble.id);
      if (row) void retryFailedMessage(row);
    },
  };
  return { ...thread, threadProps, textareaRef, autoFocusKey: touch ? null : key };
}
