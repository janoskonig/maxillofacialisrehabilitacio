'use client';

import type { ReactNode } from 'react';
import { ArrowLeft, ChevronDown, MessageCircle, Plus } from 'lucide-react';
import { useChatWidth } from '@/components/messaging/useChatWidth';
import { MobileActionMenu } from './MobileActionMenu';

interface MessagesShellProps {
  // List props
  listTitle: string;
  listIcon?: ReactNode;
  unreadCount?: number;
  onNewChat?: () => void;
  conversationsList: ReactNode;
  listHeaderContent?: ReactNode; // Custom header content (search, etc.)
  
  // Detail props
  showDetail: boolean;
  onBack?: () => void;
  detailHeader: ReactNode;
  detailContent: ReactNode;
  detailActions?: Array<{
    label: string;
    icon?: ReactNode;
    onClick: () => void;
    destructive?: boolean;
  }>;
  
  // New chat state
  showNewChat?: boolean;
  newChatContent?: ReactNode;
}

/** One navigation path for small phones and narrow tablet panels. The
 * conversation stays mounted when crossing the two-column threshold. */
export function MessagesShell({
  listTitle,
  listIcon,
  unreadCount = 0,
  onNewChat,
  conversationsList,
  listHeaderContent,
  showDetail,
  onBack,
  detailHeader,
  detailContent,
  detailActions = [],
  showNewChat: showNewChatProp,
  newChatContent,
}: MessagesShellProps) {
  const { ref, wide } = useChatWidth(48);
  const creating = Boolean(showNewChatProp && newChatContent);
  const panel = creating ? 'new' : showDetail ? 'detail' : 'list';

  return (
    <div
      ref={ref}
      data-panel={panel}
      data-columns={wide ? 2 : 1}
      className="chat-shell flex h-full w-full min-h-0 min-w-0 overflow-hidden rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900"
    >
      {(wide || panel === 'list') && (
        <div
          className={`flex min-w-0 min-h-0 flex-col ${wide ? 'w-[clamp(16rem,32%,20rem)] shrink-0 border-r border-gray-200 dark:border-gray-800' : 'flex-1'}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 shrink-0 px-3 py-2 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
            <div className="flex min-w-0 items-center gap-2">
              {listIcon || <MessageCircle className="w-5 h-5" />}
              <h3 className="truncate font-semibold">{listTitle}</h3>
              {unreadCount > 0 && (
                <span className="px-2 py-1 text-xs font-semibold text-white bg-red-500 rounded-full">
                  {unreadCount}
                </span>
              )}
            </div>
            {onNewChat && (
              <button
                type="button"
                onClick={onNewChat}
                className="btn-primary shrink-0 flex items-center gap-1 px-3 py-2 mobile-touch-target"
                aria-label="Új beszélgetés"
              >
                <Plus className="w-4 h-4" aria-hidden />
                <span className="text-sm">Új beszélgetés</span>
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0 min-w-0 overflow-y-auto overscroll-contain">
            {listHeaderContent && <div className="px-2 pt-2">{listHeaderContent}</div>}
            {conversationsList}
          </div>
        </div>
      )}

      {(wide || panel !== 'list') && (
        <div className="flex flex-1 min-w-0 min-h-0 flex-col">
          {creating ? (
            <div className="chat-new flex flex-1 flex-col min-h-0 min-w-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
              {newChatContent}
            </div>
          ) : showDetail ? (
            <>
              <div className="chat-detail-header flex items-center shrink-0 gap-1 sm:gap-2 px-1 sm:px-3 py-1.5 border-b border-gray-200 dark:border-gray-800 bg-gray-50 dark:bg-gray-800/60">
                {!wide && onBack && (
                  <button
                    type="button"
                    className="grid place-items-center shrink-0 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 mobile-touch-target"
                    aria-label="Vissza"
                    onClick={onBack}
                  >
                    <ArrowLeft className="w-5 h-5" aria-hidden />
                  </button>
                )}
                <div className="flex-1 min-w-0">{detailHeader}</div>
                <button
                  type="button"
                  className="chat-keyboard-close hidden place-items-center shrink-0 mobile-touch-target"
                  aria-label="Billentyűzet bezárása"
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => ref.current?.querySelector('textarea')?.blur()}
                >
                  <ChevronDown className="w-5 h-5" aria-hidden />
                </button>
                {detailActions.length > 0 && <MobileActionMenu items={detailActions} />}
              </div>
              <div className="chat-detail flex flex-col flex-1 min-h-0 min-w-0">
                {detailContent}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-center p-4">
              <div className="max-w-xs">
                <MessageCircle className="w-10 h-10 mx-auto mb-4 text-gray-400" aria-hidden />
                <p className="font-medium">Válasszon egy beszélgetést</p>
                <p className="text-sm mt-2 text-gray-500 dark:text-gray-400">
                  Válasszon a bal oldali listából, vagy indítson új beszélgetést.
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
