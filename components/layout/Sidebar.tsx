'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Layers, ChevronDown, Menu, X } from 'lucide-react';
import type { AuthUser } from '@/lib/auth';
import { visibleGroups, visibleFooter, type Role, type NavItem } from '@/lib/navigation';
import { Logo } from '@/components/Logo';
import {
  FeladataimIndicators,
  feladataimTasksAriaLabel,
} from '@/components/staff/FeladataimIndicators';
import { UzenetekIndicators, uzenetekAriaLabel } from '@/components/staff/UzenetekIndicators';
import type { StaffTaskSummaryState } from '@/hooks/useStaffTaskSummary';
import type { StaffInboxSummaryState } from '@/hooks/useStaffInboxSummary';

interface SidebarProps {
  user: AuthUser;
  taskSummary: StaffTaskSummaryState | null;
  inboxSummary: StaffInboxSummaryState | null;
}

/**
 * Állandó desktop oldalsáv (md+). A navigációs registry-ből épül, szerep szerint
 * szűrve. Mobilon rejtett — ott a MobileBottomNav veszi át a szerepét.
 */
export function Sidebar({ user, taskSummary, inboxSummary }: SidebarProps) {
  const pathname = usePathname();
  const [expanded, setExpanded] = useState(false);
  const groupLabel = expanded ? 'block' : 'hidden lg:block';
  const role = user.role as Role;
  const items = visibleGroups(role).flatMap(group => group.items);
  const primary = ['home', 'patients', 'calendar', 'tasks', 'messages'];
  const care = ['aftercare', 'consilium'];
  const other = items.filter(item => !primary.includes(item.id) && !care.includes(item.id));
  const links = (ids: string[]) => ids.flatMap(id => items.filter(item => item.id === id)).map(renderItem);
  const footer = visibleFooter(role);

  const taskUnviewed = taskSummary?.unviewed ?? 0;
  const taskViewedOpen = taskSummary?.viewedOpen ?? 0;
  const patientUnread = inboxSummary?.patientUnread ?? 0;
  const doctorUnread = inboxSummary?.doctorUnread ?? 0;

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const isActive = item.match(pathname);
    const isTasks = item.id === 'tasks';
    const isMessages = item.id === 'messages';
    const ariaLabel = isTasks
      ? feladataimTasksAriaLabel(taskUnviewed, taskViewedOpen)
      : isMessages
        ? uzenetekAriaLabel(patientUnread, doctorUnread)
        : undefined;

    return (
      <Link
        key={item.id}
        href={item.path}
        aria-label={ariaLabel}
        aria-current={isActive ? 'page' : undefined}
        title={item.label}
        className={`flex items-center min-h-11 gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
          isActive
            ? 'bg-[#235363] text-white font-semibold shadow-[inset_3px_0_#67e8cf]'
            : 'text-slate-100 hover:bg-white/10'
        }`}
      >
        <Icon className="w-5 h-5 flex-shrink-0" />
        <span className={expanded ? 'flex-1 min-w-0' : 'sr-only lg:not-sr-only lg:flex-1 lg:min-w-0'}>{item.label}</span>
        {isTasks && (<span className={expanded ? 'inline-flex' : 'hidden lg:inline-flex'}>
          <FeladataimIndicators variant="inline" unviewed={taskUnviewed} viewedOpen={taskViewedOpen} /></span>
        )}
        {isMessages && (<span className={expanded ? 'inline-flex' : 'hidden lg:inline-flex'}>
          <UzenetekIndicators variant="inline" patientUnread={patientUnread} doctorUnread={doctorUnread} /></span>
        )}
      </Link>
    );
  };

  return (
    <aside className="hidden md:block md:w-16 lg:w-56 shrink-0 sticky top-0 h-dvh z-30" onKeyDown={event => {
      if (event.key === 'Escape') setExpanded(false);
    }}>
      {expanded && <button type="button" aria-label="Oldalsáv bezárása" onClick={() => setExpanded(false)} className="fixed inset-0 bg-slate-950/25 lg:hidden" />}
      <div className={`relative flex flex-col h-full overflow-y-auto bg-[#163145] text-white ${expanded ? 'w-56' : 'w-16 lg:w-56'}`}>
      <Link href="/today" aria-label="MaxRehab" className="min-h-16 flex items-center justify-center lg:justify-start gap-3 lg:px-5">
        <Logo width={26} height={30} className="rounded-lg bg-white p-1 w-8 h-9 [&_img]:!w-6" />
        <span className={`${groupLabel} font-bold text-xl`}>MaxRehab</span>
      </Link>
      <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Menü összecsukása' : 'Menü kibontása'} onClick={() => setExpanded(!expanded)}
        className="lg:hidden mx-2 min-h-11 flex items-center gap-3 px-3 rounded-lg bg-white/10 text-sm">
        {expanded ? <><X size={20} /> Összecsukás</> : <Menu size={20} />}
      </button>
      <nav className="grow px-2 lg:px-3 space-y-1 py-4" aria-label="Fő navigáció">
        <p className={`${groupLabel} text-xs font-medium tracking-widest uppercase px-3 pb-2 text-slate-300`}>Rendelés</p>
        {links(primary)}
        <p className={`${groupLabel} text-xs font-medium tracking-widest uppercase px-3 pt-6 pb-2 text-slate-300`}>Ellátás</p>
        {links(care)}
        <details open={other.some(item => item.match(pathname))} className="group">
          <summary className="flex items-center gap-3 min-h-11 px-3 cursor-pointer text-sm rounded-lg hover:bg-white/10" title="Továbbiak">
            <Layers className="w-5 h-5 shrink-0" />
            <span className={expanded ? '' : 'sr-only lg:not-sr-only'}>Továbbiak</span>
            <ChevronDown className={`${groupLabel} w-4 h-4 ml-auto group-open:rotate-180`} />
          </summary>
          {other.map(renderItem)}
        </details>
      </nav>
      <div className="border-t border-white/15 p-2 lg:p-3">{footer.map(renderItem)}</div>
      </div>
    </aside>
  );
}
