'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSocket } from '@/contexts/SocketContext';
import { useToast } from '@/contexts/ToastContext';
import { useMessageContextActions } from '@/hooks/useMessageContextActions';
import { usePendingChatImages } from '@/hooks/usePendingChatImages';
import { useReplyState } from '@/components/messaging/useReplyState';
import type { PendingContextLink } from '@/components/messaging/ContextLinkAttachPicker';
import type { Message } from '@/lib/communication';
import type { MessageDeliveryStatusEvent } from '@/lib/types/messaging';
import { uploadChatImage } from '@/lib/messaging/chat-image-upload';
import { insertDocumentLinkIntoMessage, isUuid } from '@/lib/messaging/document-link-marker';
import { applyDeliveryStatusUpdate, isPatientChannelDeliveryEvent } from '@/components/messaging/delivery-status-socket';
import { usePatientInteractionRefresh } from '@/hooks/usePatientInteractionRefresh';
import { useChatRows, useChatDraft, markChatRead } from '@/hooks/useChatState';

export interface PatientThreadMessage extends Message {
  recipientDoctorId?: string | null;
  clientMessageId?: string | null;
  pending?: boolean;
  retry?: SendJob;
}

interface Options {
  patientId: string | null;
  viewerId: string | null;
  /** Only the portal selects a doctor. Staff views select a patient. */
  portalDoctorId?: string | null;
  isAdmin?: boolean;
  onSaved?: (message: PatientThreadMessage) => void;
  onRead?: (count: number) => void;
  onSessionExpired?: () => void;
}

function normalize(row: PatientThreadMessage): PatientThreadMessage {
  return {
    ...row,
    createdAt: new Date(row.createdAt),
    readAt: row.readAt ? new Date(row.readAt) : null,
    pending: false,
  };
}

interface SendJob {
  row: PatientThreadMessage;
  file?: File;
  links: PendingContextLink[];
  saved?: PatientThreadMessage;
  sending?: boolean;
}

/**
 * Used by the staff inbox, patient record and portal. A read belongs to one
 * selection. A write belongs to its original recipient even after a switch.
 */
export function usePatientThread({
  patientId, viewerId, portalDoctorId, isAdmin = false, onSaved, onRead, onSessionExpired,
}: Options) {
  const { socket, isConnected, joinRoom, leaveRoom } = useSocket();
  const { showToast } = useToast();
  const portal = portalDoctorId !== undefined;
  const key = patientId && viewerId && (!portal || portalDoctorId)
    ? portal ? `portal:${patientId}:${portalDoctorId}` : `staff:${viewerId}:patient:${patientId}`
    : null;
  const senderType = portal ? 'patient' : 'doctor';
  const url = useMemo(() => {
    const params = new URLSearchParams({ patientId: patientId ?? '' });
    if (portalDoctorId) params.set('doctorId', portalDoctorId);
    return `/api/messages?${params}`;
  }, [patientId, portalDoctorId]);
  const {
    messages: loadedRows, setMessages: updateRows, startLoad, isActive, acceptSaved, receive,
    replaceLoaded, history, loadTarget,
  } = useChatRows<PatientThreadMessage>(key, { url, portal, descending: true });
  const jobs = useRef(new Map<string, SendJob>()).current;
  useLayoutEffect(() => { jobs.clear(); }, [jobs, viewerId]);
  // A fresh completion re-arms skipped reads when a hidden tab becomes visible.
  const [loaded, setLoaded] = useState<{ key: string; interactions?: PatientThreadMessage[] } | null>(null);
  const loading = !!key && key !== loaded?.key;
  useLayoutEffect(() => { setLoaded(null); }, [key]);

  const callbacks = useRef({ onSessionExpired, showToast });
  useLayoutEffect(() => {
    callbacks.current = { onSessionExpired, showToast };
  });
  const belongsHere = useCallback((row: PatientThreadMessage) => {
    if (!key || row.patientId !== patientId) return false;
    if (portal) {
      return row.senderType === 'doctor'
        ? row.senderId === portalDoctorId
        : row.senderId === patientId && (row.recipientDoctorId === undefined || row.recipientDoctorId === portalDoctorId);
    }
    if (isAdmin) return true;
    return row.senderType === 'doctor'
      ? row.senderId === viewerId
      : !row.recipientDoctorId || row.recipientDoctorId === viewerId;
  }, [key, patientId, portal, portalDoctorId, isAdmin, viewerId]);

  // Older tasks remain discoverable without inserting them into an unrelated
  // history page. Overlay server updates on a row only once its page is loaded.
  const cards = useMemo(() => {
    const current = loaded && loaded.key === key ? loaded.interactions : undefined;
    return current && new Map(current.map(item => [item.id, item]));
  }, [loaded, key]);
  const messages = useMemo(() => loadedRows.filter(belongsHere).map(row => {
    const latest = cards?.get(row.id);
    if (!latest) return row;
    return { ...row, interaction: latest.interaction, message: latest.message,
      readAt: latest.readAt ?? row.readAt };
  }), [loadedRows, belongsHere, cards]);
  const interactions = useMemo(() => cards ? Array.from(cards.values()) : messages.filter(m => m.interaction),
    [cards, messages]);
  const unreadIds = useMemo(() => messages.filter(row =>
    row.senderType !== senderType && !row.pending && !row.readAt && row.deliveryStatus !== 'read' && isUuid(row.id),
  ).map(row => row.id), [messages, senderType]);

  const refresh = useCallback(async () => {
    if (!key || !patientId || !isActive()) return;
    const load = startLoad();
    try {
      const res = await fetch(url, {
        credentials: 'include', signal: load.signal,
        headers: { 'X-Chat-Page': 'latest', 'X-Chat-Portal': portal ? '1' : '0' },
      });
      if (!load.isCurrent()) return;
      if (res.status === 401) callbacks.current.onSessionExpired?.();
      if (!res.ok) throw new Error();
      const data: { messages?: PatientThreadMessage[]; interactions?: PatientThreadMessage[]; hasMore?: boolean } = await res.json();
      if (!load.isCurrent()) return;
      const rows = (data.messages ?? []).filter(belongsHere).map(normalize).reverse();
      replaceLoaded(rows, data.hasMore ?? false);
      setLoaded({ key, interactions: data.interactions?.filter(row => row.interaction && belongsHere(row)).map(normalize) });
    } catch {
      if (load.isCurrent()) {
        callbacks.current.showToast('Hiba az üzenetek betöltésekor', 'error');
        setLoaded(prev => prev?.key === key ? prev : { key });
      }
    }
  }, [key, patientId, portal, url, belongsHere, startLoad, isActive, replaceLoaded]);

  useEffect(() => { void refresh(); }, [refresh]);
  usePatientInteractionRefresh(refresh);

  useEffect(() => {
    // Patients auto-join their own room on connect. Only staff can rejoin it.
    if (!key || !patientId || portal || !isConnected) return;
    joinRoom(patientId);
    return () => leaveRoom(patientId);
  }, [key, patientId, portal, isConnected, joinRoom, leaveRoom]);

  useEffect(() => {
    if (!socket || !key || !patientId) return;
    const incoming = (data: { patientId: string; message: PatientThreadMessage }) => {
      if (!isActive() || data.patientId !== patientId || !data.message?.id) return;
      const row = normalize(data.message);
      if (portal && row.senderType === 'patient' && !row.recipientDoctorId) return;
      if (!belongsHere(row)) return;
      const job = row.clientMessageId && jobs.get(row.clientMessageId);
      if (job && row.senderId === viewerId && row.senderType === senderType) job.saved = row;
      receive(row);
    };
    const read = (data: { messageId: string; patientId: string }) => {
      if (data.patientId !== patientId) return;
      updateRows(prev => prev.map(row => row.id === data.messageId && !row.readAt
        ? { ...row, readAt: new Date(), deliveryStatus: row.retry?.saved ? 'failed' : 'read' } : row));
    };
    const delivery = (event: MessageDeliveryStatusEvent) => {
      if (isPatientChannelDeliveryEvent(event, patientId)) {
        updateRows(prev => applyDeliveryStatusUpdate(prev, event));
      }
    };
    socket.on('new-message', incoming);
    socket.on('message-read', read);
    socket.on('message-delivery-status', delivery);
    return () => {
      socket.off('new-message', incoming);
      socket.off('message-read', read);
      socket.off('message-delivery-status', delivery);
    };
  }, [socket, key, patientId, portal, belongsHere, receive, isActive, updateRows, jobs, viewerId, senderType]);

  const unreadKey = unreadIds.join(',');
  const readInFlight = useRef(new Set<string>());
  useEffect(() => {
    if (!key || !patientId || loading || !unreadKey) return;
    const markRead = async () => {
      if (document.hidden || !isActive()) return;
      const ids = unreadKey.split(',').filter(id => !readInFlight.current.has(id));
      if (!ids.length) return;
      ids.forEach(id => readInFlight.current.add(id));
      try {
        const marked = new Set(await markChatRead('patient', ids, {
          patientId, portal, doctorId: portalDoctorId ?? undefined,
        }));
        if (!marked.size) return;
        updateRows(prev => prev.map(row => marked.has(row.id)
          ? { ...row, readAt: row.readAt ?? new Date(), deliveryStatus: 'read' } : row));
        onRead?.(marked.size);
        if (!portal) window.dispatchEvent(new Event('staff-inbox-changed'));
      } catch {
        // Leave unacknowledged rows unread. Reconcile on the next refresh.
      } finally {
        ids.forEach(id => readInFlight.current.delete(id));
      }
    };
    const timeout = setTimeout(markRead, 500);
    return () => clearTimeout(timeout);
    // onRead is scoped to the selection, changing it must not reset the timer on each keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, patientId, portalDoctorId, loading, loaded, unreadKey, portal, updateRows, isActive]);

  const [newMessage, setNewMessage] = useChatDraft(key);
  const replyState = useReplyState();
  const pendingImages = usePendingChatImages();
  const [pendingContextLinks, setPendingContextLinks] = useState<PendingContextLink[]>([]);
  const { attachLink, removeLink } = useMessageContextActions('patient');
  const { clear: clearImages } = pendingImages;
  const { clearReply } = replyState;
  useLayoutEffect(() => {
    clearImages();
    clearReply();
    setPendingContextLinks([]);
  }, [key, clearImages, clearReply]);

  const handleImagesSelected = (files: File[]) => {
    if (!patientId || !key || !isActive()) return;
    const added = pendingImages.add(files, portal
      ? { kind: 'portal-document' }
      : { kind: 'patient-document', patientId });
    if (!added) showToast('Csak képfájl csatolható az üzenethez', 'error');
  };

  // Each operation owns its recipient, quote, caption, files and links. Only
  // its own pending bubble changes when the request eventually finishes.
  const submit = async (job: SendJob) => {
    const { row } = job;
    if (job.sending || !belongsHere(row) || row.senderId !== viewerId) return;
    job.sending = true;
    try {
      if (job.file) {
        const marker = await uploadChatImage(job.file, portal
          ? { kind: 'portal-document' }
          : { kind: 'patient-document', patientId: row.patientId },
        { chatType: 'patient-doctor', description: row.message });
        // Keep the marker for retries, even when the subsequent POST fails.
        job.file = undefined;
        job.row = { ...row, message: insertDocumentLinkIntoMessage(row.message, marker) };
        updateRows(prev => prev.map(item => item.id === row.id ? job.row : item));
      }
      if (!job.saved) {
        try {
          const res = await fetch('/api/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Chat-Portal': portal ? '1' : '0' },
            credentials: 'include',
            body: JSON.stringify({
              patientId: row.patientId,
              subject: null,
              message: job.row.message,
              recipientDoctorId: row.recipientDoctorId,
              replyToMessageId: row.replyToMessageId,
              clientMessageId: row.id,
            }),
          });
          if (res.status === 401 && isActive()) callbacks.current.onSessionExpired?.();
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || 'Hiba az üzenet küldésekor');
          if (!data.message?.id || !belongsHere(data.message) || data.message.senderId !== row.senderId ||
              data.message.senderType !== row.senderType ||
              (data.message.clientMessageId && data.message.clientMessageId !== row.id)) {
            throw new Error('Az üzenet mentését nem sikerült ellenőrizni.');
          }
          job.saved = normalize({
            ...data.message,
            clientMessageId: row.id,
            recipientDoctorId: row.recipientDoctorId,
          });
        } catch (error) {
          // A matching socket echo already confirms delivery, even if the
          // browser lost the HTTP response just afterwards.
          if (!job.saved) throw error;
        }
      }
      const saved = job.saved;
      if (!saved) return;
      acceptSaved(row.id, saved);
      onSaved?.(saved);
      // A retry of failed link attachment must not POST another message.
      while (job.links.length) {
        const pending = job.links[0];
        const link = await attachLink(saved.id, pending.entityType, pending.entityId);
        if (!link) throw new Error('Az üzenet elküldve, a hivatkozás csatolása sikertelen.');
        job.links.shift();
        job.saved = {
          ...saved, contextLinks: [...(job.saved?.contextLinks ?? []).filter(l => l.id !== link.id), link],
        };
        updateRows(prev => prev.map(item => item.id === saved.id
          ? { ...item, contextLinks: [...(item.contextLinks ?? []).filter(l => l.id !== link.id), link] } : item));
      }
    } catch (error) {
      updateRows(prev => {
        const failed = job.saved ?? job.row;
        const markFailure = (item: PatientThreadMessage): PatientThreadMessage =>
          ({ ...item, pending: false, deliveryStatus: 'failed', retry: job });
        // Váltáskor az időközben már mentett üzenetet elengedhettük.
        if (job.saved && !prev.some(item => item.id === failed.id)) return [...prev, markFailure(failed)];
        return prev.map(item => item.id === failed.id ? markFailure(item) : item);
      });
      if (isActive()) showToast(error instanceof Error ? error.message : 'Hiba az üzenet küldésekor', 'error');
    } finally {
      job.sending = false;
      jobs.delete(row.id);
    }
  };

  const handleSendMessage = async (quickReply?: string) => {
    if (!key || !patientId || !viewerId || !isActive()) return;
    const text = (quickReply ?? newMessage).trim();
    const images = quickReply === undefined ? pendingImages.images : [];
    if (!text && !images.length) return;
    const quote = quickReply === undefined ? replyState.replyTarget : null;
    const batch = (images.length ? images : [undefined]).map((image, index): SendJob => {
      const id = `pending-${globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2)}`;
      const row: PatientThreadMessage = {
        id, clientMessageId: id, patientId, recipientDoctorId: portalDoctorId,
        senderId: viewerId, senderType, senderEmail: '', subject: null,
        message: index === 0 ? text : '', readAt: null, createdAt: new Date(), pending: true,
        replyToMessageId: quote?.id ?? null, quotedMessage: quote,
      };
      const job = {
        row,
        file: image?.file,
        links: index === 0 && quickReply === undefined ? [...pendingContextLinks] : [],
      };
      jobs.set(id, job);
      return job;
    });
    if (quickReply === undefined) {
      setNewMessage('');
      clearReply();
      clearImages();
      setPendingContextLinks([]);
    }
    updateRows(prev => [...prev, ...batch.map(({ row, file }) =>
      file ? { ...row, message: [row.message, file.name].filter(Boolean).join('\n') } : row,
    )]);
    for (const job of batch) await submit(job);
  };

  const retryFailedMessage = async (failed: PatientThreadMessage) => {
    const job = failed.retry;
    if (!job || job.sending || !isActive() || !belongsHere(job.row)) return;
    jobs.set(job.row.id, job);
    updateRows(prev => prev.map(row => row.id === failed.id
      ? { ...row, pending: true, deliveryStatus: undefined, retry: undefined } : row));
    await submit(job);
  };

  const handleRemoveContextLink = useCallback(async (messageId: string, linkId: string) => {
    if (!isActive() || !await removeLink(messageId, linkId)) return;
    updateRows(prev => prev.map(row => row.id === messageId
      ? { ...row, contextLinks: (row.contextLinks ?? []).filter(link => link.id !== linkId) } : row));
  }, [isActive, removeLink, updateRows]);

  return {
    key, messages, interactions, loading, unreadCount: unreadIds.length, refresh, history, loadTarget,
    newMessage, setNewMessage, replyState, pendingImages, handleImagesSelected,
    pendingContextLinks, setPendingContextLinks, handleRemoveContextLink,
    sending: messages.some(row => row.pending), handleSendMessage, retryFailedMessage,
  };
}
