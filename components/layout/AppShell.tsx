'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { useRouter } from 'next/navigation';
import { getCurrentUser, logout, type AuthUser } from '@/lib/auth';
import { useFeedback } from '@/components/FeedbackContext';
import { useStaffTaskSummary } from '@/hooks/useStaffTaskSummary';
import { useStaffInboxSummary } from '@/hooks/useStaffInboxSummary';
import { StaffSummaries } from '@/hooks/useStaffSummaries';
import { Sidebar } from './Sidebar';
import { SkipLink } from './SkipLink';
import { CommandPalette } from '@/components/CommandPalette';
import type { Role } from '@/lib/navigation';
import { MobileBottomNav } from '@/components/mobile/MobileBottomNav';
import { useChatViewport } from '@/hooks/useKeyboardInset';
import { PageHeader } from '@/components/ui/PageHeader';

export type AppShellMaxWidth = 'md' | 'lg' | 'xl' | 'full';

const MAX_WIDTH_CLASS: Record<AppShellMaxWidth, string> = {
  md: 'max-w-3xl',
  lg: 'max-w-5xl',
  xl: 'max-w-7xl',
  full: 'max-w-full',
};

interface AppShellProps {
  title: string;
  authenticatedUser?: AuthUser;
  chatViewport?: boolean;
  backTo?: string;
  actions?: ReactNode;
  /** Tartalmi szélesség — a korábbi per-oldal max-w-* megőrzésére. */
  maxWidth?: AppShellMaxWidth;
  children: ReactNode;
}

/**
 * A staff felület közös kerete: állandó desktop oldalsáv + egységes fejléc,
 * mobilon a megszokott alsó navigáció. Kiváltja a ~30 oldalon duplikált
 * min-h-screen/header/main markupot és a per-oldal getCurrentUser-redirectet.
 */
export function AppShell({ title, authenticatedUser, chatViewport = false, backTo, actions, maxWidth = 'lg', children }: AppShellProps) {
  const router = useRouter();
  const viewportRef = useChatViewport(chatViewport);
  const { openModal: openFeedback } = useFeedback();
  const [resolvedUser, setUser] = useState<AuthUser>();
  const user = authenticatedUser ?? resolvedUser;

  useEffect(() => {
    if (authenticatedUser) return;
    getCurrentUser()
      .then((u) => {
        if (!u) {
          router.replace('/login');
          return;
        }
        setUser(u);
      })
      .catch(() => router.replace('/login'));
  }, [router, authenticatedUser]);

  const tasks = useStaffTaskSummary(Boolean(user));
  const inbox = useStaffInboxSummary(Boolean(user));
  const taskSummary = tasks.summary;
  const inboxSummary = inbox.summary;
  const unread = (taskSummary?.unviewed ?? 0) + (inboxSummary?.patientUnread ?? 0) + (inboxSummary?.doctorUnread ?? 0) + (inboxSummary?.appointmentUnread ?? 0);

  const handleLogout = async () => {
    if (!await canNavigateAway()) return;
    await logout();
    router.push('/login');
  };

  const content = (
    <main id="main-content" tabIndex={-1} className={chatViewport ? 'flex-1 min-h-0 outline-none' : 'flex-1 pb-mobile-nav-staff md:pb-6 outline-none'}>
      <div className={`${MAX_WIDTH_CLASS[maxWidth]} mx-auto w-full ${chatViewport ? 'chat-main flex flex-col h-full min-h-0' : 'px-3 sm:px-5 lg:px-7 py-4 lg:py-6'}`}>{children}</div>
    </main>
  );

  // Keep the content in the same React tree while auth resolves. Reparenting
  // it here remounts forms and can discard an edit or an in-flight save.
  return (
    <div
      ref={viewportRef}
      className={`staff-shell bg-[#f3f6f8] text-[#142d3b] dark:text-gray-100 dark:bg-gray-950 ${chatViewport ? 'chat-viewport flex flex-col md:flex-row' : 'min-h-screen md:flex'}`}
    >
      <SkipLink />
      {user && <CommandPalette role={user.role as Role} />}
      {user && <Sidebar
        user={user}
        taskSummary={taskSummary}
        inboxSummary={inboxSummary}
      />}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <PageHeader title={title} backTo={backTo} actions={actions} user={user} onLogout={handleLogout} onFeedback={openFeedback} unread={unread} />
        <StaffSummaries.Provider value={{ tasks, inbox }}>{content}</StaffSummaries.Provider>
      </div>
      <MobileBottomNav
        user={user ?? undefined}
        taskSummary={taskSummary}
        inboxSummary={inboxSummary}
      />
    </div>
  );
}
