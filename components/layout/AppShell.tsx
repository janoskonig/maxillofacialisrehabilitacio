'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { canNavigateAway } from '@/hooks/useUnsavedNavigation';
import { useRouter } from 'next/navigation';
import { getCurrentUser, logout, type AuthUser } from '@/lib/auth';
import { StaffUserContext } from '@/contexts/StaffUserContext';
import { useFeedback } from '@/components/FeedbackContext';
import { useStaffTaskSummary } from '@/hooks/useStaffTaskSummary';
import { useStaffInboxSummary } from '@/hooks/useStaffInboxSummary';
import { StaffSummaries } from '@/hooks/useStaffSummaries';
import { Menu, X } from 'lucide-react';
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

export type BeforeLeave = (reason?: 'logout') => Promise<boolean>;

interface AppShellProps {
  beforeLeaveRef?: React.RefObject<BeforeLeave | null>;
  title: string;
  authenticatedUser?: AuthUser;
  chatViewport?: boolean;
  focusChart?: boolean;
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
export function AppShell({ beforeLeaveRef, title, authenticatedUser, chatViewport = false, focusChart = false, backTo, actions, maxWidth = 'lg', children }: AppShellProps) {
  const router = useRouter();
  const [menuOpen, setMenuOpen] = useState(true);
  const chrome = !focusChart || menuOpen;
  const viewportRef = useChatViewport(chatViewport);
  const { openModal: openFeedback } = useFeedback();
  const [resolvedUser, setUser] = useState<AuthUser>();
  const user = authenticatedUser ?? resolvedUser;

  useEffect(() => {
    if (authenticatedUser) return;
    let active = true;
    getCurrentUser()
      .then((u) => {
        if (!active) return;
        if (!u) {
          router.replace('/login');
          return;
        }
        setUser(u);
      })
      .catch(() => { if (active) router.replace('/login'); });
    return () => { active = false; };
  }, [router, authenticatedUser]);

  const tasks = useStaffTaskSummary(Boolean(user));
  const inbox = useStaffInboxSummary(Boolean(user));
  const taskSummary = tasks.summary;
  const inboxSummary = inbox.summary;
  const unread = (taskSummary?.unviewed ?? 0) + (inboxSummary?.patientUnread ?? 0) + (inboxSummary?.doctorUnread ?? 0) + (inboxSummary?.appointmentUnread ?? 0);

  const checkNavigation: BeforeLeave = reason => beforeLeaveRef?.current?.(reason) ?? canNavigateAway();
  const handleNavigate = async (path: string) => {
    if (await checkNavigation()) router.push(path);
  };
  const handleLogout = async () => {
    if (!await checkNavigation('logout')) return;
    await logout();
    router.push('/login');
  };

  const content = (
    <main id="main-content" tabIndex={-1} className={chatViewport ? 'flex-1 min-h-0 outline-none' : 'flex-1 pb-mobile-nav-staff md:pb-6 outline-none'}>
      <div className={`${MAX_WIDTH_CLASS[maxWidth]} mx-auto w-full ${chatViewport ? 'chat-main flex flex-col h-full min-h-0' : focusChart ? 'relative' : 'px-3 sm:px-5 lg:px-7 py-4 lg:py-6'}`}>
        {focusChart && <button type="button" aria-label="Főmenü" title={menuOpen ? "Oldalsáv és fejléc elrejtése" : "Oldalsáv és fejléc megjelenítése"} aria-expanded={menuOpen}
          onClick={() => setMenuOpen(open => !open)}
          className="absolute right-3 top-5 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-[#264750] text-[#68e0c3] hover:bg-[#305b64] md:right-5">
          {menuOpen ? <X size={21} /> : <Menu size={21} />}
          {unread > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-amber-100 px-1.5 text-xs font-semibold text-amber-900">{unread}</span>}
        </button>}
        {children}
      </div>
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
      {user && <CommandPalette role={user.role as Role} onNavigate={handleNavigate} />}
      {user && chrome && <Sidebar
        user={user}
        taskSummary={taskSummary}
        inboxSummary={inboxSummary}
      />}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {chrome && <PageHeader title={title} backTo={backTo} actions={actions} user={user} onLogout={handleLogout} onFeedback={openFeedback} unread={unread} />}
        <StaffUserContext.Provider value={user ?? null}>
          <StaffSummaries.Provider value={{ tasks, inbox }}>{content}</StaffSummaries.Provider>
        </StaffUserContext.Provider>
      </div>
      {user && <MobileBottomNav
        onNavigate={handleNavigate}
        onLogout={handleLogout}
        user={user}
        taskSummary={taskSummary}
        inboxSummary={inboxSummary}
      />}
    </div>
  );
}
