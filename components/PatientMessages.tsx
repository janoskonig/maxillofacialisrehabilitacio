'use client';

import { useState, useEffect } from 'react';
import { MessageCircle, User, ArrowRight, FileQuestion } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { MessageTextRenderer } from './MessageTextRenderer';
import { useSocket } from '@/contexts/SocketContext';
import { DocumentRequestSendWizard } from './DocumentRequestSendWizard';
import { DocumentLinkComposerButton } from './messaging/DocumentLinkComposerButton';
import { ContextLinkComposerButton } from './messaging/ContextLinkComposerButton';
import { PendingContextLinksBar } from './messaging/PendingContextLinksBar';
import { MessageSearchProvider } from '@/contexts/MessageSearchContext';
import { MessageSearchButton } from './messaging/MessageSearchButton';
import { ReplyComposerBar } from './messaging/ReplyComposerBar';
import { MessageThread } from './messaging/MessageThread';
import { MessageComposer } from './messaging/MessageComposer';
import { Avatar } from './messaging/Avatar';
import { PendingInteractionShortcut } from '@/components/messaging/PatientInteractionCard';
import { usePatientThreadView } from '@/hooks/usePatientThreadView';

interface PatientMessagesProps {
  patientId: string;
  patientName?: string | null;
}

export function PatientMessages(props: PatientMessagesProps) {
  return (
    <MessageSearchProvider preferredChannel="patient">
      <PatientRecordMessages {...props} />
    </MessageSearchProvider>
  );
}

function PatientRecordMessages({ patientId, patientName }: PatientMessagesProps) {
  const router = useRouter();
  const { isConnected } = useSocket();
  const [user, setUser] = useState<Awaited<ReturnType<typeof getCurrentUser>>>(null);
  const currentUserId = user?.id ?? null;
  const [requestPatientId, setRequestPatientId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getCurrentUser().then(next => { if (!cancelled) setUser(next); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { setRequestPatientId(null); }, [patientId]);

  const {
    key, threadProps, interactions, newMessage, setNewMessage, unreadCount, replyState, refresh,
    pendingContextLinks, setPendingContextLinks, handleRemoveContextLink,
    handleSendMessage, sending, textareaRef,
  } = usePatientThreadView({
    patientId, viewerId: currentUserId, isAdmin: user?.role === 'admin', name: patientName,
    searchId: `patient-detail-${patientId}`,
  });

  return (
    <div className="card !p-0 flex flex-col min-w-0 overflow-hidden h-[clamp(20rem,70dvh,42rem)]">
      {/* Header */}
      <div className="shrink-0 p-2 sm:p-4 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
        <div className="flex items-center justify-between gap-2">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 truncate">
                Üzenetek {patientName && `- ${patientName}`}
              </h3>
              <button
                onClick={() => router.push(`/patients/${patientId}/view`)}
                className="btn-secondary flex items-center gap-1 text-sm px-2 py-1 flex-shrink-0"
                title="Beteg részletei"
              >
                <User className="w-4 h-4" />
                <span className="hidden sm:inline">Részletek</span>
                <ArrowRight className="w-3 h-3 sm:hidden" />
              </button>
            </div>
          </div>
          <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
            <PendingInteractionShortcut items={interactions} onJump={threadProps.onQuoteClick} />
            <MessageSearchButton channel="patient" />
            {isConnected && (
              <div className="w-2 h-2 bg-green-500 rounded-full animate-connection-pulse" title="Kapcsolódva" />
            )}
            {unreadCount > 0 && (
              <span className="px-2 py-1 text-xs font-semibold text-white bg-red-500 rounded-full">
                {unreadCount}
              </span>
            )}
          </div>
        </div>
      </div>

      <MessageThread
        {...threadProps}
        loading={!currentUserId || threadProps.loading}
        canRemoveContextLinks
        onRemoveContextLink={handleRemoveContextLink}
        className="bg-gray-50 dark:bg-gray-800/60"
        emptyState={
          <div className="text-center text-gray-500 dark:text-gray-400">
            <MessageCircle className="w-12 h-12 mx-auto mb-2 text-gray-300" />
            <p>Még nincsenek üzenetek</p>
          </div>
        }
        renderAvatar={bubble => (
          <Avatar name={bubble.senderName} seed={bubble.senderId} sizeClass="h-7 w-7" textClass="text-[10px]" />
        )}
        renderText={(text, bubble) => (
          <MessageTextRenderer
            text={text}
            chatType="doctor-view-patient"
            patientId={patientId}
            messageId={bubble.id}
            senderId={bubble.senderId}
            currentUserId={currentUserId ?? undefined}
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
        disabled={!key}
        sendOnEnter={false}
        textareaRef={textareaRef}
        onEscape={replyState.clearReply}
        placeholder="Írja be üzenetét…"
        replyBar={replyState.replyTarget && (
          <ReplyComposerBar
            quote={replyState.replyTarget}
            onClose={replyState.clearReply}
            senderLabelOverride={replyState.replyTarget.senderId === currentUserId ? 'Te' : undefined}
          />
        )}
        pendingBar={
          <PendingContextLinksBar
            links={pendingContextLinks}
            onRemove={index => setPendingContextLinks(prev => prev.filter((_, i) => i !== index))}
          />
        }
        attachSlot={
          <>
            <button
              type="button"
              onClick={() => setRequestPatientId(patientId)}
              className="btn-secondary inline-flex shrink-0 items-center justify-center gap-1 !px-2 !py-2"
              title="Dokumentum bekérése"
              aria-label="Dokumentum bekérése"
            >
              <FileQuestion className="w-4 h-4" />
              <span className="hidden sm:inline text-sm">Bekérés</span>
            </button>
            <DocumentLinkComposerButton
              patientId={patientId}
              chatType="patient-doctor"
              messageText={newMessage}
              disabled={sending}
              onInsert={setNewMessage}
            />
            <ContextLinkComposerButton
              patientId={patientId}
              pendingLinks={pendingContextLinks}
              disabled={sending}
              onAddPending={link => setPendingContextLinks(prev => [...prev, link])}
            />
          </>
        }
      />
      <DocumentRequestSendWizard
        key={patientId}
        isOpen={requestPatientId === patientId}
        onClose={() => setRequestPatientId(null)}
        patientId={patientId}
        patientName={patientName}
        mode="chat_patient"
        onSent={() => void refresh()}
      />
    </div>
  );
}
