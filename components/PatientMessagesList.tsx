'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { MessageCircle, Search, User, X } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { useRouter } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { MessageTextRenderer } from './MessageTextRenderer';
import { useSocket } from '@/contexts/SocketContext';
import { MessagesShell } from './mobile/MessagesShell';
import { useBreakpoint } from '@/hooks/useBreakpoint';
import { useTypingIndicator } from '@/hooks/useTypingIndicator';
import { Avatar } from './messaging/Avatar';
import { MessageThread } from './messaging/MessageThread';
import { MessageComposer } from './messaging/MessageComposer';
import { ConversationList, type ConversationVM } from './messaging/ConversationList';
import { ReplyComposerBar } from './messaging/ReplyComposerBar';
import { DocumentLinkComposerButton } from './messaging/DocumentLinkComposerButton';
import { ContextLinkComposerButton } from './messaging/ContextLinkComposerButton';
import { PendingContextLinksBar } from './messaging/PendingContextLinksBar';
import { MessageSearchButton } from './messaging/MessageSearchButton';
import { humanizeMessagePreview } from '@/lib/messaging/message-preview-text';
import { ImageAttachComposerButton } from './messaging/ImageAttachComposerButton';
import { PendingChatImagesBar } from './messaging/PendingChatImagesBar';
import { PendingInteractionShortcut } from '@/components/messaging/PatientInteractionCard';
import { usePatientThreadView } from '@/hooks/usePatientThreadView';
import { usePatientConversations } from '@/hooks/usePatientConversations';
import { usePatientChatSearch } from '@/hooks/usePatientChatSearch';

export function PatientMessagesList({ initialConversationId, onLeaveLinkedThread }: {
  initialConversationId?: string | null;
  onLeaveLinkedThread?: () => void;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const { socket, isConnected } = useSocket();
  const [user, setUser] = useState<Awaited<ReturnType<typeof getCurrentUser>>>(null);
  const currentUserId = user?.id ?? null;
  const isAdmin = user?.role === 'admin';
  const canSendImages = isAdmin || user?.role === 'fogpótlástanász' || user?.role === 'beutalo_orvos';
  const isMobile = useBreakpoint() === 'mobile';
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  const [showPatientSelector, setShowPatientSelector] = useState(false);
  const [patientSearchQuery, setPatientSearchQuery] = useState('');
  const search = usePatientChatSearch(showPatientSelector, patientSearchQuery);
  const selectedPatientId = showPatientSelector ? null : selected?.id ?? null;
  const selectedPatientName = selected?.name ?? null;

  useEffect(() => {
    let cancelled = false;
    void getCurrentUser().then(next => {
      if (cancelled) return;
      if (next?.id) setUser(next);
      else router.push('/login');
    });
    return () => { cancelled = true; };
  }, [router]);

  const { conversations, loading, updatePreview, reduceUnread } = usePatientConversations({
    viewerId: currentUserId, isAdmin,
  });
  const select = useCallback((id: string, name: string) => {
    setSelected(prev => prev?.id === id && prev.name === name ? prev : { id, name });
    setShowPatientSelector(false);
    setPatientSearchQuery('');
  }, []);
  const handleSelectPatient = useCallback((id: string) => {
    const conv = conversations.find(c => c.id === id);
    if (conv) select(id, conv.name);
  }, [conversations, select]);

  const {
    key, threadProps, interactions, newMessage, setNewMessage, unreadCount, replyState, pendingImages,
    pendingContextLinks, setPendingContextLinks, handleRemoveContextLink, handleImagesSelected,
    handleSendMessage, sending, textareaRef, autoFocusKey,
  } = usePatientThreadView({
    patientId: selectedPatientId, viewerId: currentUserId, isAdmin, name: selectedPatientName,
    onSaved: row => updatePreview(row, selectedPatientName),
    onRead: count => { if (selectedPatientId) reduceUnread(selectedPatientId, count); },
    searchId: 'patient-messages-inbox',
    prepareHit: async hit => {
      if (hit.channel !== 'patient' || !hit.patientId) return;
      const conv = conversations.find(c => c.id === hit.patientId);
      select(hit.patientId, conv?.name ?? hit.patientName ?? 'Beteg');
    },
  });
  const typingConversation = useMemo(
    () => selectedPatientId ? { patientId: selectedPatientId } : null,
    [selectedPatientId],
  );
  const { typingLabel, notifyTyping } = useTypingIndicator({
    socket, isConnected, conversation: typingConversation, currentUserId, peerName: selectedPatientName,
  });

  const pendingConversation = useRef(initialConversationId);
  useEffect(() => {
    if (loading || !pendingConversation.current) return;
    handleSelectPatient(pendingConversation.current);
    pendingConversation.current = null;
  }, [loading, handleSelectPatient]);

  // Calculate total unread count
  const totalUnreadCount = conversations.reduce((sum, conv) => sum + conv.unreadCount, 0);

  if (loading) {
    return (
      <div className="flex h-full min-h-0 border border-gray-200 dark:border-gray-800 rounded-lg overflow-hidden bg-white dark:bg-gray-900">
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-medical-primary mx-auto mb-4"></div>
            <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
          </div>
        </div>
      </div>
    );
  }

  // Prepare detail actions for MobileActionMenu
  const detailActions = selectedPatientId ? [
    {
      label: 'Beteg részletei',
      icon: <User className="w-4 h-4" />,
      onClick: () => router.push(`/patients/${selectedPatientId}/view`),
    },
  ] : [];

  // Conversations → view model
  const conversationItems: ConversationVM[] = conversations.map((conv) => ({
    id: conv.id,
    title: conv.name,
    preview: conv.lastMessage?.message ? humanizeMessagePreview(conv.lastMessage.message) : null,
    previewPrefix: conv.lastMessage?.senderType === 'doctor' ? 'Ön:' : null,
    timestamp: conv.lastMessage?.createdAt ?? null,
    unreadCount: conv.unreadCount,
    avatar: { name: conv.name, seed: conv.id },
  }));

  const conversationsListContent = (
    <ConversationList
      items={conversationItems}
      selectedId={selectedPatientId}
      onSelect={handleSelectPatient}
      filterPlaceholder="Beteg keresése…"
      emptyState={
        <span>
          Még nincsenek beszélgetések
          <span className="block text-xs mt-2 text-gray-400 dark:text-gray-500">
            A betegekkel folytatott beszélgetések itt jelennek meg
          </span>
        </span>
      }
    />
  );

  // Detail header
  const detailHeaderContent = selectedPatientId ? (
    <div className="flex items-center gap-3 w-full min-w-0">
      <Avatar name={selectedPatientName} seed={selectedPatientId} sizeClass="h-9 w-9 hidden sm:flex" />
      <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 truncate flex-1 min-w-0">
        {selectedPatientName}
      </h3>
      <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
        <PendingInteractionShortcut items={interactions} onJump={threadProps.onQuoteClick} />
        <MessageSearchButton channel="patient" />
        {isConnected && (
          <div className="w-2 h-2 bg-green-500 rounded-full animate-connection-pulse" title="Kapcsolódva" />
        )}
        {unreadCount > 0 && (
          <span className="px-2 py-1 text-xs font-semibold text-white bg-red-500 rounded-full">{unreadCount}</span>
        )}
      </div>
    </div>
  ) : null;

  // Detail content: thread + composer
  const detailContent = (
    <>
      <MessageThread
        {...threadProps}
        typingLabel={typingLabel}
        canRemoveContextLinks
        onRemoveContextLink={handleRemoveContextLink}
        emptyState={
          <div className="text-center text-gray-500 dark:text-gray-400">
            <MessageCircle className="w-12 h-12 mx-auto mb-2 text-gray-300 dark:text-gray-600" />
            <p>Még nincsenek üzenetek</p>
          </div>
        }
        renderAvatar={(bubble) => (
          <Avatar name={bubble.senderName} seed={bubble.senderId} sizeClass="h-7 w-7" textClass="text-[10px]" />
        )}
        renderText={(text, bubble) => (
          <MessageTextRenderer
            text={text}
            chatType="doctor-view-patient"
            patientId={selectedPatientId}
            messageId={bubble.id}
            senderId={bubble.senderId}
            currentUserId={currentUserId || undefined}
            contextLinks={bubble.contextLinks}
            onSendMessage={handleSendMessage}
          />
        )}
      />

      <MessageComposer
        key={key}
        value={newMessage}
        onChange={setNewMessage}
        onSend={() => void handleSendMessage()}
        sending={sending}
        hasAttachments={pendingImages.hasImages}
        onPasteFiles={canSendImages ? handleImagesSelected : undefined}
        sendOnEnter={!isMobile}
        autoFocusKey={autoFocusKey}
        textareaRef={textareaRef}
        onTyping={notifyTyping}
        onEscape={replyState.isReplying ? replyState.clearReply : undefined}
        placeholder={pendingImages.hasImages ? 'Képaláírás (opcionális)…' : 'Írja be üzenetét…'}
        replyBar={
          replyState.isReplying && replyState.replyTarget ? (
            <ReplyComposerBar
              quote={replyState.replyTarget}
              onClose={replyState.clearReply}
              senderLabelOverride={
                replyState.replyTarget.senderId === currentUserId
                  ? 'Te'
                  : replyState.replyTarget.senderName ?? undefined
              }
            />
          ) : undefined
        }
        pendingBar={
          <>
            <PendingChatImagesBar
              images={pendingImages.images}
              onRemove={pendingImages.remove}
              note={`A kép ${selectedPatientName || 'a beteg'} dokumentumai közé kerül (címke: chat).`}
              disabled={sending}
            />
            {pendingContextLinks.length > 0 ? (
              <PendingContextLinksBar
                links={pendingContextLinks}
                onRemove={(i) => setPendingContextLinks((prev) => prev.filter((_, idx) => idx !== i))}
              />
            ) : null}
          </>
        }
        attachSlot={
          selectedPatientId ? (
            <>
              {canSendImages && (
                <ImageAttachComposerButton disabled={sending} onFilesSelected={handleImagesSelected} />
              )}
              <DocumentLinkComposerButton
                patientId={selectedPatientId}
                chatType="patient-doctor"
                messageText={newMessage}
                disabled={sending}
                onInsert={setNewMessage}
              />
              <ContextLinkComposerButton
                patientId={selectedPatientId}
                pendingLinks={pendingContextLinks}
                disabled={sending}
                onAddPending={(link) => setPendingContextLinks((prev) => [...prev, link])}
              />
            </>
          ) : undefined
        }
      />
    </>
  );

  // New chat content
  const newChatContent = showPatientSelector ? (
    <>
      {/* New Chat Header */}
      <div className="p-3 sm:p-4 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100">Új beszélgetés</h3>
          <button
            onClick={() => {
              setShowPatientSelector(false);
              setPatientSearchQuery('');
            }}
            aria-label="Bezárás"
            className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded transition-colors mobile-touch-target"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" />
          <input
            type="text"
            value={patientSearchQuery}
            onChange={(e) => setPatientSearchQuery(e.target.value)}
            placeholder="Beteg keresése..."
            className="form-input pl-10 w-full"
            autoFocus
          />
        </div>
        {patientSearchQuery.trim() && (
          <div className="max-h-60 overflow-y-auto border border-gray-200 dark:border-gray-800 rounded bg-white dark:bg-gray-900">
            {search.patients.map(patient => (
              <button
                type="button"
                key={patient.id}
                onClick={() => {
                  if (!patient.email?.trim()) {
                    showToast('Ennek a betegnek nincs e-mail-címe.', 'error');
                    return;
                  }
                  select(patient.id, patient.nev);
                }}
                className="w-full text-left p-2 hover:bg-gray-50 dark:hover:bg-gray-800/50 border-b border-gray-100 dark:border-gray-800 last:border-b-0 mobile-touch-target"
              >
                <span className="block font-medium text-sm">{patient.nev}</span>
                <span className="block text-xs text-gray-500 dark:text-gray-400 [overflow-wrap:anywhere]">{patient.email}</span>
              </button>
            ))}
            {search.loading ? (
              <p className="p-4 text-sm">Betöltés…</p>
            ) : search.hasMore ? (
              <button type="button" className="w-full p-2 text-sm text-medical-primary" onClick={search.more}>
                További találatok
              </button>
            ) : !search.patients.length && (
              <p className="p-4 text-sm">{search.error ? 'A keresés sikertelen.' : 'Nincs találat'}</p>
            )}
          </div>
        )}
      </div>
      <div className="flex-1 flex items-center justify-center text-gray-500 dark:text-gray-400">
        <div className="text-center">
          <MessageCircle className="w-16 h-16 mx-auto mb-4 text-gray-300 dark:text-gray-600" />
          <p>Válasszon beteget a beszélgetéshez</p>
        </div>
      </div>
    </>
  ) : null;

  return (
    <MessagesShell
      listTitle="Betegek"
      listIcon={<MessageCircle className="w-5 h-5" />}
      unreadCount={totalUnreadCount}
      onNewChat={() => setShowPatientSelector(true)}
      conversationsList={conversationsListContent}
      showDetail={!!selectedPatientId}
      onBack={() => {
        onLeaveLinkedThread?.();
        setSelected(null);
      }}
      detailHeader={detailHeaderContent}
      detailContent={detailContent}
      detailActions={detailActions}
      showNewChat={showPatientSelector}
      newChatContent={newChatContent}
    />
  );
}
