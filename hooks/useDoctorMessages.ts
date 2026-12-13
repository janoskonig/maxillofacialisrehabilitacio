'use client';

import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { DoctorMessage, DoctorConversation } from '@/lib/types';
import { getCurrentUser } from '@/lib/auth';
import { uploadChatImage, type ChatImageTarget } from '@/lib/messaging/chat-image-upload';
import { insertDocumentLinkIntoMessage } from '@/lib/messaging/document-link-marker';
import { useMessageContextActions } from '@/hooks/useMessageContextActions';
import type { PendingContextLink } from '@/components/messaging/ContextLinkAttachPicker';
import { useToast } from '@/contexts/ToastContext';
import type { Socket } from 'socket.io-client';
import { useReplyState, type ReplyState } from '@/components/messaging/useReplyState';
import { buildQuotedMessagePreview } from '@/lib/message-reply';
import type { QuotedMessagePreview, MessageDeliveryStatusEvent } from '@/lib/types/messaging';
import {
  applyDeliveryStatusUpdate,
  isDoctorDirectDeliveryEvent,
  isDoctorGroupDeliveryEvent,
} from '@/components/messaging/delivery-status-socket';
import { useChatMemory, useChatRows, useChatRefresh, markChatRead } from '@/hooks/useChatState';

export interface Doctor {
  id: string;
  name: string;
  email: string;
  intezmeny: string | null;
}

export interface GroupParticipant {
  userId: string;
  userName: string;
  userEmail: string;
}

interface UseDoctorMessagesOptions {
  socket: Socket | null;
  isConnected: boolean;
}

export interface UseDoctorMessagesReturn {
  conversations: DoctorConversation[];
  messages: DoctorMessage[];
  setMessages: React.Dispatch<React.SetStateAction<DoctorMessage[]>>;
  doctors: Doctor[];
  groupParticipants: GroupParticipant[];
  unreadCount: number;
  currentUserId: string | null;
  isGroupCreator: boolean;

  selectedDoctorId: string | null;
  selectedDoctorName: string | null;
  selectedGroupId: string | null;
  selectedGroupName: string | null;

  loading: boolean;
  threadLoading: boolean;
  history: ReturnType<typeof useChatRows<DoctorMessage>>['history'];
  loadTarget: (messageId: string) => Promise<void>;
  canSaveImagesToPatient: boolean;
  deletingGroup: boolean;

  replyState: ReplyState;
  /** Kényelmi setter: meglévő `DoctorMessage`-ből épít `QuotedMessagePreview`-t. */
  startReplyTo: (message: DoctorMessage) => void;

  selectDoctor: (doctorId: string, doctorName: string) => void;
  selectGroup: (groupId: string, groupName: string | null) => void;
  clearSelection: () => void;
  sendMessage: (
    text: string, confirmedPatientIds?: string[], links?: PendingContextLink[],
    quote?: QuotedMessagePreview | null, image?: MessageImage,
  ) => Promise<string | null>;
  /** Fázis 4.1: sikertelen (429 / hálózat) üzenet újraküldése ugyanazzal a clientMessageId-val. */
  retryMessage: (message: DoctorMessage) => Promise<boolean>;
  /** 064: egy kétértelmű beteg-említés feloldása egy elküldött üzeneten. */
  resolveMention: (messageId: string, matchedText: string, patientId: string) => Promise<void>;
  createGroupConversation: (participantIds: string[]) => Promise<{ groupId: string } | null>;
  renameGroup: (newName: string) => Promise<boolean>;
  deleteGroup: () => Promise<boolean>;
  refreshConversations: () => Promise<void>;
  refreshGroupParticipants: () => Promise<void>;
}

type MessageImage = { file: File; target: ChatImageTarget | null };

interface OutgoingMessage extends DoctorMessage {
  upload?: MessageImage & { caption: string };
  pendingLinks?: PendingContextLink[];
}

function belongsToConversation(message: DoctorMessage, viewer: string, peer: string | null, group: string | null) {
  if (group) return message.groupId === group;
  return !!peer && !message.groupId && (
    (message.senderId === peer && message.recipientId === viewer) ||
    (message.senderId === viewer && message.recipientId === peer)
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function useDoctorMessages({ socket, isConnected }: UseDoctorMessagesOptions): UseDoctorMessagesReturn {
  const { showToast } = useToast();
  const { attachLink } = useMessageContextActions('doctor');
  const sending = useRef(new Set<string>());
  const participantRequest = useRef<AbortController | null>(null);
  const listRequest = useRef(0);
  const [canSaveImagesToPatient, setCanSaveImagesToPatient] = useState(false);

  // ── Data state ──────────────────────────────────────────────────────
  const [conversations, setConversations] = useState<DoctorConversation[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [groupParticipants, setGroupParticipants] = useState<GroupParticipant[]>([]);
  const unreadCount = useMemo(() =>
    conversations.reduce((sum, conversation) => sum + (conversation.unreadCount ?? 0), 0), [conversations]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [isGroupCreator, setIsGroupCreator] = useState(false);

  // ── Selection state ─────────────────────────────────────────────────
  const [selectedDoctorId, setSelectedDoctorId] = useState<string | null>(null);
  const [selectedDoctorName, setSelectedDoctorName] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [selectedGroupName, setSelectedGroupName] = useState<string | null>(null);

  // ── Loading state ───────────────────────────────────────────────────
  const [loading, setLoading] = useState(true);
  const [threadLoading, setThreadLoading] = useState(false);
  const [readRevision, setReadRevision] = useState(0);
  const memory = useChatMemory();
  const failedLinks = useSyncExternalStore(
    useCallback((notify) => memory.subscribe('doctor-link-failures', notify), [memory]),
    () => memory.failedDoctorLinks, () => memory.failedDoctorLinks,
  );
  const [deletingGroup, setDeletingGroup] = useState(false);
  const threadKey = selectedGroupId ? `group:${selectedGroupId}` : selectedDoctorId ? `doc:${selectedDoctorId}` : null;
  const activeThread = useRef<string | null>(null);
  const selectionVersion = useRef(0);
  const query = selectedGroupId ? `groupId=${selectedGroupId}` : `recipientId=${selectedDoctorId}`;
  const url = `/api/doctor-messages?${query}`;
  const key = currentUserId && threadKey ? `${currentUserId}:doctor:${threadKey}` : null;
  const { messages: rows, setMessages, startLoad, replaceLoaded, receive, acceptSaved, isActive, history, loadTarget } =
    useChatRows<DoctorMessage>(key, { url });

  // A mentett üzenet kézbesítése és a külön kérésben csatolt linkek állapota
  // független. Egy olvasási esemény vagy új GET ne tüntesse el az újrapróbálást.
  const messages = useMemo(() => {
    if (!failedLinks.size) return rows;
    return rows.map((row) => {
      if (row.senderId !== currentUserId || !row.clientMessageId || row.id.startsWith('pending-')) return row;
      const pendingLinks = failedLinks.get(key + '/' + row.clientMessageId);
      return pendingLinks ? { ...row, pendingLinks, deliveryStatus: 'failed' as const } : row;
    });
  }, [rows, failedLinks, currentUserId, key]);

  // A conversations legfrissebb pillanatképe a socket-handlerek számára.
  const conversationsRef = useRef<DoctorConversation[]>([]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // ── Reply state (Slice 0.5) ─────────────────────────────────────────
  const replyState = useReplyState();

  /**
   * Egy meglévő `DoctorMessage` row-ból azonnal `replyTarget` lesz. A
   * preview szöveg-csonkolás megegyezik a szerver oldalival (lásd
   * `lib/message-reply.buildQuotedMessagePreview`), így a saját és server-
   * generált preview vizuálisan azonos.
   */
  const startReplyTo = (message: DoctorMessage) => {
    const quote: QuotedMessagePreview = buildQuotedMessagePreview({
      id: message.id,
      channel: 'doctor',
      senderId: message.senderId,
      senderName: message.senderName ?? null,
      message: message.message,
      createdAt: message.createdAt,
    });
    replyState.setReplyTarget(quote);
  };

  // ── Fetch helpers ───────────────────────────────────────────────────

  const fetchConversations = async () => {
    const request = ++listRequest.current;
    try {
      const response = await fetch('/api/doctor-messages?conversations=true', {
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Hiba a konverzációk betöltésekor');
      }

      const data = await response.json();
      if (request === listRequest.current) setConversations(data.conversations || []);
    } catch (error) {
      console.error('Hiba a konverzációk betöltésekor:', error);
      showToast('Hiba történt a konverzációk betöltésekor', 'error');
    }
  };

  // A socket és a POST ugyanabban a sorrendben és fordítva is befuthat.
  const updatePreview = (message: DoctorMessage) => {
    const own = message.senderId === currentUserId;
    const peer = own ? message.recipientId : message.senderId;
    const matches = (conversation: DoctorConversation) => message.groupId
      ? conversation.type === 'group' && conversation.groupId === message.groupId
      : conversation.type !== 'group' && conversation.doctorId === peer;
    const previous = conversationsRef.current.find(matches);
    if (!previous) {
      void fetchConversations();
      return;
    }
    const last = previous.lastMessage;
    if (last && (last.id === message.id || +new Date(last.createdAt) > +new Date(message.createdAt))) return;
    const increment = !own && !message.readAt ? 1 : 0;
    const updated = { ...previous, lastMessage: message, unreadCount: (previous.unreadCount ?? 0) + increment };
    const next = [updated, ...conversationsRef.current.filter((item) => !matches(item))];
    ++listRequest.current;
    conversationsRef.current = next;
    setConversations(next);
  };

  const fetchMessages = async () => {
    if (!currentUserId || !threadKey || activeThread.current !== threadKey) return;
    const request = startLoad();
    try {
      const response = await fetch(url, {
        credentials: 'include', signal: request.signal, headers: { 'X-Chat-Page': 'latest' },
      });
      if (!response.ok) throw new Error('Hiba az üzenetek betöltésekor');
      const data = await response.json();
      if (!request.isCurrent()) return;
      const rows = ((data.messages ?? []) as DoctorMessage[]).filter((message) =>
        belongsToConversation(message, currentUserId, selectedDoctorId, selectedGroupId),
      );
      replaceLoaded(rows, data.hasMore);
      setReadRevision((revision) => revision + 1);
    } catch (error) {
      if (request.isCurrent()) showToast('Hiba történt az üzenetek betöltésekor', 'error');
    } finally {
      if (request.isCurrent()) setThreadLoading(false);
    }
  };

  const fetchGroupParticipants = async () => {
    if (!selectedGroupId || !isActive()) return;
    participantRequest.current?.abort();
    const request = new AbortController();
    participantRequest.current = request;
    try {
      const response = await fetch(`/api/doctor-messages/groups/${selectedGroupId}/participants`, {
        credentials: 'include', signal: request.signal,
      });
      if (!response.ok) throw new Error('Hiba a résztvevők betöltésekor');
      const data = await response.json();
      if (request.signal.aborted || !isActive()) return;
      setGroupParticipants(data.participants || []);
      setIsGroupCreator(!!currentUserId && data.createdBy === currentUserId);
    } catch (error) {
      if (!request.signal.aborted && isActive()) setIsGroupCreator(false);
    }
  };

  const fetchDoctors = async () => {
    try {
      const response = await fetch('/api/users/doctors', {
        credentials: 'include',
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Hiba az orvosok betöltésekor');
      }

      const data = await response.json();
      setDoctors(data.doctors || []);
    } catch (error) {
      console.error('Hiba az orvosok betöltésekor:', error);
      showToast('Hiba történt az orvosok betöltésekor', 'error');
    }
  };

  // ── Effects ─────────────────────────────────────────────────────────

  // A hivatkozott szál megnyitása ne töltse le újra a teljes listát.
  useEffect(() => {
    let cancelled = false;
    const loadData = async () => {
      const user = await getCurrentUser();
      if (cancelled) return;
      if (!user || !user.id) {
        setLoading(false);
        return;
      }

      setCurrentUserId(user.id);
      setCanSaveImagesToPatient(['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(user.role));
      await fetchConversations();
      if (!cancelled) setLoading(false);
    };
    loadData();
    fetchDoctors();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useChatRefresh(isConnected, () => {
    if (!currentUserId) return;
    void fetchConversations();
    void fetchMessages();
  });

  useEffect(() => {
    if (!key) return;
    void fetchMessages();
    if (selectedGroupId) void fetchGroupParticipants();
    return () => participantRequest.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A lapozással be nem töltött sorokra nem küldünk olvasási nyugtát.
  const reading = useRef(new Set<string>());
  const unreadIds = currentUserId && !threadLoading
    ? messages.filter((m) =>
        UUID_RE.test(m.id) && !m.pending && m.senderId !== currentUserId &&
        belongsToConversation(m, currentUserId, selectedDoctorId, selectedGroupId) &&
        (selectedGroupId ? !m.readBy?.some((reader) => reader.userId === currentUserId) : !m.readAt),
      ).map((m) => m.id).join(',')
    : '';

  useEffect(() => {
    if (!unreadIds || !currentUserId) return;
    const markVisible = async () => {
      if (document.hidden || !isActive()) return;
      const ids = unreadIds.split(',').filter((id) => !reading.current.has(id));
      if (!ids.length) return;
      ids.forEach((id) => reading.current.add(id));
      try {
        const acknowledged = new Set(await markChatRead('doctor', ids, {
          recipientId: selectedDoctorId ?? undefined, groupId: selectedGroupId ?? undefined,
        }));
        if (!acknowledged.size) return;
        const readAt = new Date();
        setMessages((prev) => prev.map((m) => {
          if (!acknowledged.has(m.id)) return m;
          if (!selectedGroupId) return { ...m, readAt: m.readAt ?? readAt };
          if (m.readBy?.some((r) => r.userId === currentUserId)) return m;
          return { ...m, readBy: [...(m.readBy ?? []), { userId: currentUserId, userName: null, readAt }] };
        }));
        setConversations((prev) => prev.map((c) => {
          const selected = selectedGroupId ? c.groupId === selectedGroupId : c.doctorId === selectedDoctorId;
          return selected ? { ...c, unreadCount: Math.max(0, (c.unreadCount ?? 0) - acknowledged.size) } : c;
        }));
        window.dispatchEvent(new Event('staff-inbox-changed'));
      } catch {
        // A szerver által nem igazolt sorok olvasatlanok maradnak a következő frissítésig.
      } finally {
        ids.forEach((id) => reading.current.delete(id));
      }
    };
    const timeout = setTimeout(markVisible, 500);
    document.addEventListener('visibilitychange', markVisible);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', markVisible);
    };
    // Újrarenderelés vagy sikertelen kérés ne indítsa folyamatosan újra az időzítőt.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, unreadIds, readRevision]);

  // WebSocket: listen for doctor-message-read events (group + 1:1 from 0.7).
  useEffect(() => {
    if (!socket || !isConnected) return;
    if (!selectedGroupId && !selectedDoctorId) return;

    const handleDoctorMessageRead = (data: { messageId: string; groupId: string | null; userId: string; userName: string | null }) => {
      // Group eset: csak a saját szálban érdekel.
      if (data.groupId && data.groupId !== selectedGroupId) return;
      // 1:1 eset: csak akkor érdekel, ha jelenleg ezzel az orvossal beszélünk
      // (a `user:{me}` szobába jön ide, de a kontextus elveszik a payloadban;
      // ezért az aktuálisan kiválasztott 1:1 messages listáján futtatunk
      // map-et — ha nincs egyezés, no-op).
      if (!data.groupId && !selectedDoctorId) return;

      setMessages(prevMessages =>
        prevMessages.map(m => {
          if (m.id !== data.messageId) return m;
          if (data.groupId) {
            const existingReadBy = m.readBy || [];
            if (existingReadBy.some(r => r.userId === data.userId)) return m;
            const readBy = [
              ...existingReadBy,
              {
                userId: data.userId,
                userName: data.userName,
                readAt: new Date(),
              },
            ];
            return {
              ...m,
              readBy,
              deliveryStatus: 'delivered' as const,
            };
          }
          // 1:1: a feladó UI-ja kapja meg, frissítjük readAt-ot + deliveryStatus.
          return {
            ...m,
            readAt: m.readAt ?? new Date(),
            deliveryStatus: 'read',
          };
        })
      );
    };

    socket.on('doctor-message-read', handleDoctorMessageRead);

    if (selectedGroupId) {
      socket.emit('join-room', { groupId: `doctor-group:${selectedGroupId}` });
    }

    return () => {
      socket.off('doctor-message-read', handleDoctorMessageRead);
      if (selectedGroupId) {
        socket.emit('leave-room', { groupId: `doctor-group:${selectedGroupId}` });
      }
    };
  }, [socket, isConnected, selectedGroupId, selectedDoctorId, setMessages]);

  // Slice 0.7: élő new-doctor-message kézbesítés. A `user:{me}` szobához a
  // szerver auto-joinol, group szobához a fenti effect csatlakoztat.
  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleNewDoctorMessage = (data: { message: DoctorMessage; groupId: string | null }) => {
      const msg = data.message;
      if (!msg?.id || !currentUserId) return;
      const message = {
        ...msg, groupId: data.groupId ?? msg.groupId ?? null,
        createdAt: new Date(msg.createdAt), readAt: msg.readAt ? new Date(msg.readAt) : null,
      };
      if (!message.groupId && message.senderId !== currentUserId && message.recipientId !== currentUserId) return;
      updatePreview(message);
      if (belongsToConversation(message, currentUserId, selectedDoctorId, selectedGroupId)) {
        receive(message);
      }
    };

    socket.on('new-doctor-message', handleNewDoctorMessage);
    return () => {
      socket.off('new-doctor-message', handleNewDoctorMessage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, isConnected, selectedGroupId, selectedDoctorId, currentUserId]);

  // 064: realtime — kétértelmű beteg-említés feloldva egy üzeneten. Minden
  // résztvevő frissül (a most linkelt beteg neve linkké válik, a választó eltűnik).
  useEffect(() => {
    if (!socket || !isConnected) return;

    const handleMentionResolved = (data: {
      messageId: string;
      groupId: string | null;
      mentionedPatients?: Array<{ id: string; nev: string; taj?: string | null }>;
      unresolvedMentions?: DoctorMessage['unresolvedMentions'];
    }) => {
      setMessages(prev =>
        prev.map(m =>
          m.id === data.messageId
            ? {
                ...m,
                mentionedPatients: data.mentionedPatients ?? m.mentionedPatients,
                unresolvedMentions: data.unresolvedMentions ?? [],
              }
            : m,
        ),
      );
    };

    socket.on('doctor-message-mention-resolved', handleMentionResolved);
    return () => {
      socket.off('doctor-message-mention-resolved', handleMentionResolved);
    };
  }, [socket, isConnected, setMessages]);

  // Fázis 2: realtime deliveryStatus (delivered / read) a küldő bubble-ön.
  useEffect(() => {
    if (!socket || !isConnected) return;
    if (!selectedGroupId && !selectedDoctorId) return;

    const handleDeliveryStatus = (event: MessageDeliveryStatusEvent) => {
      if (event.channel !== 'doctor') return;
      if (event.groupId) {
        if (!isDoctorGroupDeliveryEvent(event, selectedGroupId)) return;
      } else if (!isDoctorDirectDeliveryEvent(event, selectedDoctorId)) {
        return;
      }

      setMessages((prev) => applyDeliveryStatusUpdate(prev, event));
    };

    socket.on('message-delivery-status', handleDeliveryStatus);
    return () => {
      socket.off('message-delivery-status', handleDeliveryStatus);
    };
  }, [socket, isConnected, selectedGroupId, selectedDoctorId, setMessages]);

  // ── Actions ─────────────────────────────────────────────────────────

  const { clearReply } = replyState;
  const choose = useCallback((peer: string | null, group: string | null, name: string | null) => {
    const next = group ? `group:${group}` : peer ? `doc:${peer}` : null;
    if (activeThread.current === next) return;
    activeThread.current = next;
    selectionVersion.current++;
    participantRequest.current?.abort();
    setThreadLoading(!!next);
    setSelectedDoctorId(peer);
    setSelectedDoctorName(peer ? name : null);
    setSelectedGroupId(group);
    setSelectedGroupName(group ? name : null);
    setGroupParticipants([]);
    setIsGroupCreator(false);
    clearReply();
  }, [clearReply]);

  const selectDoctor = useCallback((id: string, name: string) => choose(id, null, name), [choose]);
  const selectGroup = useCallback((id: string, name: string | null) => choose(null, id, name), [choose]);
  const clearSelection = useCallback(() => choose(null, null, null), [choose]);

  const rememberLinkFailures = (clientId: string, links: PendingContextLink[]) => {
    const slot = key + '/' + clientId;
    if (!links.length && !memory.failedDoctorLinks.has(slot)) return;
    const next = new Map(memory.failedDoctorLinks);
    if (links.length) next.set(slot, links);
    else next.delete(slot);
    memory.failedDoctorLinks = next;
    memory.publish('doctor-link-failures');
  };

  const attachLinks = async (id: string, clientId: string, links: PendingContextLink[]) => {
    const attached = await Promise.all(links.map((link) => attachLink(id, link.entityType, link.entityId)));
    const remaining = links.filter((_, index) => !attached[index]);
    rememberLinkFailures(clientId, remaining);
    setMessages((prev) => prev.map((m) => {
      if (m.id !== id) return m;
      const byId = new Map((m.contextLinks ?? []).map((link) => [link.id, link]));
      for (const link of attached) if (link) byId.set(link.id, link);
      return { ...m, contextLinks: Array.from(byId.values()) };
    }));
    return remaining.length === 0;
  };

  // Az elküldött példány tartalmazza a címzettet, az idézetet és az összes
  // kapcsolódó adatot. A válasz sosem módosítja a következő piszkozatot.
  const postMessage = async (outgoing: OutgoingMessage): Promise<string | null> => {
    const { id, recipientId, groupId, pendingLinks } = outgoing;
    if (sending.current.has(id)) return null;
    sending.current.add(id);
    try {
      if (outgoing.upload) {
        const { file, target, caption } = outgoing.upload;
        const marker = await uploadChatImage(file, target ?? { kind: 'doctor-attachment' }, {
          chatType: 'doctor-doctor', description: caption,
        });
        // Ha csak a POST hibázik, már nem kell ismét feltölteni a fájlt.
        outgoing = { ...outgoing, upload: undefined, message: insertDocumentLinkIntoMessage(caption, marker) };
        setMessages((prev) => prev.map((m) => m.id === id ? outgoing : m));
      }
      const response = await fetch('/api/doctor-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          recipientId: recipientId || undefined,
          groupId: groupId || undefined,
          subject: null,
          message: outgoing.message,
          replyToMessageId: outgoing.replyToMessageId,
          clientMessageId: id,
          confirmedPatientIds: outgoing.mentionedPatientIds ?? [],
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.message?.id) {
        throw new Error(data.error || (response.status === 429
          ? 'Túl sok üzenet, próbálja újra később.'
          : 'Hiba az üzenet küldésekor'));
      }
      const saved: OutgoingMessage = { ...data.message, pending: false, clientMessageId: id, pendingLinks: undefined };
      acceptSaved(id, saved);
      updatePreview(saved);
      if (pendingLinks?.length) await attachLinks(saved.id, id, pendingLinks);
      return saved.id;
    } catch (error) {
      // Elveszett POST-válasznál a szerver már menthette az üzenetet.
      if (pendingLinks?.length) rememberLinkFailures(id, pendingLinks);
      setMessages((prev) => prev.map((m) => m.id === id
        ? { ...m, pending: false, deliveryStatus: 'failed' } : m,
      ));
      if (isActive()) showToast(error instanceof Error ? error.message : 'Hiba az üzenet küldésekor', 'error');
      return null;
    } finally {
      sending.current.delete(id);
    }
  };

  const sendMessage: UseDoctorMessagesReturn['sendMessage'] = async (
    text, confirmedPatientIds, links, quote = replyState.replyTarget, image,
  ) => {
    if ((!text.trim() && !image) || !currentUserId || !key) return null;
    const id = `pending-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    const outgoing: OutgoingMessage = {
      id, clientMessageId: id, senderId: currentUserId,
      recipientId: selectedDoctorId, groupId: selectedGroupId,
      senderEmail: '', senderName: null, subject: null, readAt: null,
      message: image ? [text, '📷 Kép'].filter(Boolean).join('\n') : text,
      upload: image ? { ...image, caption: text } : undefined,
      createdAt: new Date(), pending: true,
      replyToMessageId: quote?.id ?? null,
      quotedMessage: quote,
      mentionedPatientIds: confirmedPatientIds,
      pendingLinks: links,
    };
    setMessages((prev) => [...prev, outgoing]);
    return postMessage(outgoing);
  };

  const retryMessage = async (failed: OutgoingMessage): Promise<boolean> => {
    if (!currentUserId || failed.senderId !== currentUserId || failed.deliveryStatus !== 'failed' ||
        !belongsToConversation(failed, currentUserId, selectedDoctorId, selectedGroupId) ||
        sending.current.has(failed.id)) return false;
    if (!failed.id.startsWith('pending-')) {
      // Már mentett üzenet esetén csak a sikertelenül csatolt linkeket ismételjük.
      if (!failed.pendingLinks?.length || !failed.clientMessageId) return false;
      sending.current.add(failed.id);
      try {
        return await attachLinks(failed.id, failed.clientMessageId, failed.pendingLinks);
      } finally {
        sending.current.delete(failed.id);
      }
    }
    const outgoing = { ...failed, pending: true, deliveryStatus: undefined };
    setMessages((prev) => prev.map((m) => m.id === outgoing.id ? outgoing : m));
    return !!(await postMessage(outgoing));
  };

  // 064: egy kétértelmű beteg-említés feloldása az elküldött üzeneten. A választott
  // beteg bekerül a hivatkozottak közé; a szerver realtime is szétküldi a többi
  // résztvevőnek, itt a hívó kliensét azonnal frissítjük az API-válaszból.
  const resolveMention = async (
    messageId: string,
    matchedText: string,
    patientId: string,
  ): Promise<void> => {
    try {
      const response = await fetch(`/api/doctor-messages/${messageId}/resolve-mention`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ matchedText, patientId }),
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || 'Hiba a beteg hozzárendelésekor');
      }

      const data = await response.json();
      setMessages(prev =>
        prev.map(m =>
          m.id === messageId
            ? {
                ...m,
                mentionedPatientIds: data.mentionedPatientIds ?? m.mentionedPatientIds,
                mentionedPatients: data.mentionedPatients ?? m.mentionedPatients,
                unresolvedMentions: data.unresolvedMentions ?? [],
              }
            : m,
        ),
      );
      showToast('Beteg hozzárendelve az üzenethez', 'success');
    } catch (error: any) {
      console.error('Hiba a beteg-említés feloldásakor:', error);
      showToast(error.message || 'Hiba a beteg hozzárendelésekor', 'error');
    }
  };

  const createGroupConversation = async (participantIds: string[]): Promise<{ groupId: string } | null> => {
    try {
      const version = selectionVersion.current;
      const response = await fetch('/api/doctor-messages/groups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          participantIds,
          name: null,
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Hiba a csoportos beszélgetés létrehozásakor');
      }

      const data = await response.json();
      void fetchConversations();
      if (version !== selectionVersion.current) return null;
      showToast('Csoportos beszélgetés létrehozva', 'success');
      return { groupId: data.groupId };
    } catch (error: any) {
      console.error('Hiba a beszélgetés indításakor:', error);
      showToast(error.message || 'Hiba történt a beszélgetés indításakor', 'error');
      return null;
    }
  };

  const renameGroup = async (newName: string): Promise<boolean> => {
    if (!selectedGroupId) return false;

    try {
      const response = await fetch(`/api/doctor-messages/groups/${selectedGroupId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          name: newName.trim() || null,
        }),
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Hiba a csoportos beszélgetés átnevezésekor');
      }

      if (!isActive()) return false;
      setSelectedGroupName(newName.trim() || null);
      showToast('Csoportos beszélgetés átnevezve', 'success');
      fetchConversations();
      return true;
    } catch (error: any) {
      console.error('Hiba a csoportos beszélgetés átnevezésekor:', error);
      showToast(error.message || 'Hiba történt a csoportos beszélgetés átnevezésekor', 'error');
      return false;
    }
  };

  const deleteGroup = async (): Promise<boolean> => {
    if (!selectedGroupId) return false;

    try {
      setDeletingGroup(true);
      const response = await fetch(`/api/doctor-messages/groups/${selectedGroupId}`, {
        method: 'DELETE',
        credentials: 'include',
      });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Hiba a csoportos beszélgetés törlésekor');
      }

      showToast('Csoportos beszélgetés törölve', 'success');
      if (isActive()) clearSelection();
      fetchConversations();
      return true;
    } catch (error: any) {
      console.error('Hiba a csoportos beszélgetés törlésekor:', error);
      showToast(error.message || 'Hiba történt a csoportos beszélgetés törlésekor', 'error');
      return false;
    } finally {
      setDeletingGroup(false);
    }
  };

  // ── Return ──────────────────────────────────────────────────────────

  return {
    conversations,
    messages,
    setMessages,
    doctors,
    groupParticipants,
    unreadCount,
    currentUserId,
    isGroupCreator,

    selectedDoctorId,
    selectedDoctorName,
    selectedGroupId,
    selectedGroupName,

    loading,
    threadLoading,
    canSaveImagesToPatient,
    history,
    loadTarget,
    deletingGroup,

    replyState,
    startReplyTo,

    selectDoctor,
    selectGroup,
    clearSelection,
    sendMessage,
    retryMessage,
    resolveMention,
    createGroupConversation,
    renameGroup,
    deleteGroup,
    refreshConversations: fetchConversations,
    refreshGroupParticipants: fetchGroupParticipants,
  };
}
