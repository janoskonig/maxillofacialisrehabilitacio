'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { MessageCircle, Search, X, Phone } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { useRouter } from 'next/navigation';
import { getMonogram } from '@/lib/utils';
import { MessageTextRenderer } from '@/components/MessageTextRenderer';
import { useSocket } from '@/contexts/SocketContext';
import { MessagesShell } from '@/components/mobile/MessagesShell';
import { useBreakpoint } from '@/hooks/useBreakpoint';
import { useTypingIndicator } from '@/hooks/useTypingIndicator';
import { Avatar } from '@/components/messaging/Avatar';
import { MessageThread } from '@/components/messaging/MessageThread';
import { MessageComposer } from '@/components/messaging/MessageComposer';
import { ConversationList, type ConversationVM } from '@/components/messaging/ConversationList';
import { ReplyComposerBar } from '@/components/messaging/ReplyComposerBar';
import { MessageSearchProvider } from '@/contexts/MessageSearchContext';
import { MessageSearchButton } from '@/components/messaging/MessageSearchButton';
import { DocumentLinkComposerButton } from '@/components/messaging/DocumentLinkComposerButton';
import { humanizeMessagePreview } from '@/lib/messaging/message-preview-text';
import { ImageAttachComposerButton } from '@/components/messaging/ImageAttachComposerButton';
import { PendingChatImagesBar } from '@/components/messaging/PendingChatImagesBar';
import { PendingInteractionShortcut } from '@/components/messaging/PatientInteractionCard';
import { usePatientThreadView } from '@/hooks/usePatientThreadView';
import { usePatientConversations } from '@/hooks/usePatientConversations';

interface Recipient {
  id: string;
  name: string;
  type: 'treating_doctor' | 'admin' | 'doctor';
}

export function PatientMessages() {
  return (
    <MessageSearchProvider preferredChannel="patient">
      <PortalConversations />
    </MessageSearchProvider>
  );
}

function PortalConversations() {
  const router = useRouter();
  const { showToast } = useToast();
  const { socket, isConnected } = useSocket();
  const [patientId, setPatientId] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  const [showNewChat, setShowNewChat] = useState(false);
  const [doctorSearchQuery, setDoctorSearchQuery] = useState('');
  const selectedDoctorId = selected?.id ?? null;
  const selectedDoctorName = selected?.name ?? null;
  const isMobile = useBreakpoint() === 'mobile';

  useEffect(() => {
    const ctrl = new AbortController();
    const get = async (path: string) => {
      const response = await fetch('/api/patient-portal/' + path, { credentials: 'include', signal: ctrl.signal });
      if (!response.ok) throw new Error();
      return response.json();
    };
    void get('patient').then(data => {
      if (!data.patient?.id) throw new Error();
      if (!ctrl.signal.aborted) setPatientId(data.patient.id);
    }).catch(() => { if (!ctrl.signal.aborted) router.push('/patient-portal'); });
    void get('recipients').then(data => {
      if (!ctrl.signal.aborted) setRecipients(data.recipients ?? []);
    }).catch(() => {
      if (!ctrl.signal.aborted) showToast('Hiba a címzettek betöltésekor', 'error');
    });
    return () => ctrl.abort();
  }, [router, showToast]);

  const { conversations, loading, updatePreview, reduceUnread, refresh: refreshList } = usePatientConversations({
    viewerId: patientId, portal: true,
  });
  const handleSelectDoctor = (id: string, name: string) => {
    setSelected(prev => prev?.id === id && prev.name === name ? prev : { id, name });
    setShowNewChat(false);
    setDoctorSearchQuery('');
  };
  const handleStartNewChat = () => {
    setShowNewChat(true);
    setSelected(null);
    setDoctorSearchQuery('');
  };

  const {
    key, threadProps, interactions, refresh, newMessage, setNewMessage, replyState, pendingImages, handleImagesSelected,
    handleSendMessage, sending, textareaRef, autoFocusKey,
  } = usePatientThreadView({
    patientId, viewerId: patientId, portalDoctorId: selectedDoctorId, name: selectedDoctorName,
    onSaved: row => updatePreview(row, selectedDoctorName),
    onRead: count => { if (selectedDoctorId) reduceUnread(selectedDoctorId, count); },
    onSessionExpired: () => router.push('/patient-portal'),
    searchId: 'patient-portal-messages',
    prepareHit: async hit => {
      if (hit.channel !== 'patient' || hit.patientId !== patientId) return;
      const doctorId = hit.senderType === 'doctor' ? hit.senderId : hit.recipientDoctorId;
      if (!doctorId) return;
      const conv = conversations.find(c => c.id === doctorId);
      handleSelectDoctor(doctorId, conv?.name ?? 'Orvos');
    },
  });
  const refreshAfterDecision = useCallback(async () => {
    await Promise.all([refresh(), refreshList()]);
  }, [refresh, refreshList]);
  const typingConversation = useMemo(
    () => patientId && selectedDoctorId ? { patientId, recipientId: selectedDoctorId } : null,
    [patientId, selectedDoctorId],
  );
  const { typingLabel, notifyTyping } = useTypingIndicator({
    socket, isConnected, conversation: typingConversation, currentUserId: patientId,
    peerName: selectedDoctorName,
  });

  const totalUnreadCount = conversations.reduce((sum, c) => sum + c.unreadCount, 0);
  // Filtered doctors for new chat
  const existingConvDoctorIds = new Set(conversations.map(c => c.id));
  const filteredRecipients = recipients.filter(r => {
    const notAlreadyInConversation = !existingConvDoctorIds.has(r.id);
    if (!doctorSearchQuery) return notAlreadyInConversation;
    const query = doctorSearchQuery.toLowerCase();
    return notAlreadyInConversation && r.name.toLowerCase().includes(query);
  });

  if (loading || !patientId) {
    return (
      <div className="flex h-full min-h-0 border border-gray-200 dark:border-gray-800 rounded-lg overflow-hidden bg-white dark:bg-gray-900 items-center justify-center">
          <div className="text-center">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-medical-primary mx-auto mb-4"></div>
            <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
          </div>
      </div>
    );
  }

  const recipientTypeLabel = (doctorId: string | null): string | null => {
    const recipient = recipients.find((r) => r.id === doctorId);
    if (recipient?.type === 'treating_doctor') return 'Kezelőorvos';
    if (recipient?.type === 'admin') return 'Admin';
    return null;
  };

  // Conversations → view model
  const conversationItems: ConversationVM[] = conversations.map((conv) => ({
    id: conv.id,
    title: conv.name,
    subtitle: recipientTypeLabel(conv.id),
    preview: conv.lastMessage?.message ? humanizeMessagePreview(conv.lastMessage.message) : null,
    previewPrefix: conv.lastMessage?.senderType === 'patient' ? 'Ön:' : null,
    timestamp: conv.lastMessage?.createdAt ?? null,
    unreadCount: conv.unreadCount,
    avatar: { name: conv.name, seed: conv.id },
  }));

  const conversationsListContent = (
    <ConversationList
      items={conversationItems}
      selectedId={selectedDoctorId}
      onSelect={(doctorId) => {
        const conv = conversations.find((c) => c.id === doctorId);
        handleSelectDoctor(doctorId, conv?.name ?? 'Orvos');
      }}
      filterPlaceholder="Orvos keresése…"
      emptyState={
        <span>
          Még nincsenek beszélgetések
          <span className="block text-xs mt-2 text-gray-400 dark:text-gray-500">
            Kattintson az „Új beszélgetés” gombra egy orvos kiválasztásához
          </span>
        </span>
      }
    />
  );

  // Detail header
  const detailHeaderContent = (
    <div className="flex items-center gap-3 w-full min-w-0">
      <Avatar name={selectedDoctorName} seed={selectedDoctorId ?? ''} sizeClass="h-9 w-9 hidden sm:flex" />
      <div className="flex-1 min-w-0">
        <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 truncate">
          {selectedDoctorName || 'Üzenetek'}
        </h3>
        {recipientTypeLabel(selectedDoctorId) && (
          <span className="text-xs text-gray-500 dark:text-gray-400">{recipientTypeLabel(selectedDoctorId)}</span>
        )}
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <PendingInteractionShortcut patient items={interactions} onJump={threadProps.onQuoteClick} />
        <MessageSearchButton channel="patient" />
        {isConnected && (
          <div className="w-2 h-2 bg-green-500 rounded-full animate-connection-pulse" title="Kapcsolódva" />
        )}
      </div>
    </div>
  );

  // Detail content: thread + composer
  const detailContent = (
    <>
      <MessageThread
        {...threadProps}
        onInteractionRefresh={refreshAfterDecision}
        typingLabel={typingLabel}
        ownTone="green"
        emptyState={
          <div className="text-center text-gray-500 dark:text-gray-400">
            <MessageCircle className="w-14 h-14 mx-auto mb-3 text-gray-300 dark:text-gray-600" />
            <p className="text-base font-medium text-gray-700 dark:text-gray-300">Még nincs üzenet</p>
            <p className="text-sm mt-1">Írjon bátran kezelőorvosának.</p>
          </div>
        }
        renderAvatar={(bubble) => (
          <Avatar name={bubble.senderName} seed={bubble.senderId} sizeClass="h-7 w-7" textClass="text-[10px]" />
        )}
        renderText={(text, bubble) => (
          <MessageTextRenderer
            text={text}
            chatType="patient-doctor"
            patientId={patientId}
            messageId={bubble.id}
            senderId={bubble.senderId}
            currentUserId={patientId ?? undefined}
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
        disabled={!selectedDoctorId}
        hasAttachments={pendingImages.hasImages}
        onPasteFiles={handleImagesSelected}
        sendOnEnter={!isMobile}
        autoFocusKey={autoFocusKey}
        textareaRef={textareaRef}
        onTyping={notifyTyping}
        onEscape={replyState.isReplying ? replyState.clearReply : undefined}
        placeholder={pendingImages.hasImages ? 'Képaláírás (opcionális)…' : 'Írja meg üzenetét…'}
        replyBar={
          replyState.isReplying && replyState.replyTarget ? (
            <ReplyComposerBar
              quote={replyState.replyTarget}
              onClose={replyState.clearReply}
              senderLabelOverride={
                replyState.replyTarget.senderId === patientId
                  ? 'Te'
                  : replyState.replyTarget.senderName ?? undefined
              }
            />
          ) : undefined
        }
        pendingBar={
          <PendingChatImagesBar
            images={pendingImages.images}
            onRemove={pendingImages.remove}
            note="A kép a dokumentumaid közé is bekerül, az orvos ott is megtalálja."
            disabled={sending}
          />
        }
        attachSlot={
          <>
            <ImageAttachComposerButton
              disabled={sending || !selectedDoctorId}
              onFilesSelected={handleImagesSelected}
            />
            <DocumentLinkComposerButton
              chatType="patient-doctor"
              portalMode
              messageText={newMessage}
              disabled={sending}
              onInsert={setNewMessage}
            />
          </>
        }
      />
    </>
  );

  // New chat content
  const newChatContent = (
    <>
      <div className="p-3 sm:p-4 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100">Új beszélgetés</h3>
          <button
            onClick={() => {
              setShowNewChat(false);
              setDoctorSearchQuery('');
            }}
            aria-label="Bezárás"
            className="p-1 hover:bg-gray-200 dark:hover:bg-gray-700 rounded transition-colors mobile-touch-target"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" />
          <input
            type="text"
            value={doctorSearchQuery}
            onChange={(e) => setDoctorSearchQuery(e.target.value)}
            placeholder="Orvos keresése..."
            className="form-input w-full pl-9"
            autoFocus
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        {filteredRecipients.length === 0 ? (
          <div className="p-4 text-center text-gray-500 dark:text-gray-400 text-sm">
            {doctorSearchQuery ? 'Nincs találat' : 'Minden orvossal van már beszélgetése'}
          </div>
        ) : (
          filteredRecipients.map((recipient) => (
            <button type="button"
              key={recipient.id}
              onClick={() => handleSelectDoctor(recipient.id, recipient.name)}
              className="w-full text-left p-3 border-b border-gray-100 dark:border-gray-800 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 flex items-center justify-center text-sm font-semibold flex-shrink-0">
                  {getMonogram(recipient.name)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">{recipient.name}</span>
                    {recipient.type === 'treating_doctor' && (
                      <span className="text-[10px] text-blue-600 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/40 px-1.5 py-0.5 rounded-full flex-shrink-0">Kezelőorvos</span>
                    )}
                    {recipient.type === 'admin' && (
                      <span className="text-[10px] text-purple-600 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40 px-1.5 py-0.5 rounded-full flex-shrink-0">Admin</span>
                    )}
                  </div>
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </>
  );

  // Beteg-portál: nyugodtabb hangnem — sürgősségi figyelmeztetés a lista tetején.
  const listHeaderContent = (
    <div className="flex items-start gap-2 bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-200 rounded-lg px-3 py-2">
      <Phone className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <span className="text-xs leading-snug">
        Sürgős esetben hívja rendelőnket. Az üzenetekre munkaidőben válaszolunk.
      </span>
    </div>
  );

  return (
    <MessagesShell
      listTitle="Üzenetek"
      listIcon={<MessageCircle className="w-5 h-5" />}
      unreadCount={totalUnreadCount}
      onNewChat={handleStartNewChat}
      conversationsList={conversationsListContent}
      listHeaderContent={listHeaderContent}
      showDetail={!!selectedDoctorId}
      onBack={() => setSelected(null)}
      detailHeader={detailHeaderContent}
      detailContent={detailContent}
      detailActions={[]}
      showNewChat={showNewChat}
      newChatContent={newChatContent}
    />
  );
}
