'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { ArrowLeft, Search, Bell, ChevronDown, LogOut, MessageCircle, Settings } from 'lucide-react';
import type { AuthUser } from '@/lib/auth';
import { ThemeToggle } from '@/components/ThemeToggle';

const NotificationCenter = dynamic(() => import('@/components/staff/NotificationCenter'), { ssr: false });

interface PageHeaderProps {
  title: string;
  backTo?: string;
  actions?: ReactNode;
  user?: AuthUser | null;
  unread?: number;
  onLogout?: () => void;
  onFeedback?: () => void;
}

const roleNames = { admin: 'Adminisztrátor', 'fogpótlástanász': 'Fogpótlástanász', technikus: 'Technikus', beutalo_orvos: 'Beküldő orvos' };

export function PageHeader({ title, backTo, actions, user, unread = 0, onLogout, onFeedback }: PageHeaderProps) {
  const [notifications, setNotifications] = useState(false);
  const bell = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  const name = user?.name || user?.email || '';
  const initials = name.replace(/^dr\.\s*/i, '').split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const item = 'min-h-11 flex items-center gap-3 px-3 rounded-lg w-full hover:bg-gray-100 dark:hover:bg-gray-800';
  return (
    <header className="staff-toolbar bg-white dark:bg-gray-900 border-b border-[#d5e0e5] dark:border-gray-800 max-md:mobile-safe-top">
      <div className="flex items-center gap-1 sm:gap-3 px-3 sm:px-5 lg:px-7 min-h-14 md:min-h-16">
        {backTo && <Link href={backTo} aria-label="Vissza" className="mobile-touch-target grid place-items-center rounded-lg hover:bg-slate-100 dark:hover:bg-gray-800"><ArrowLeft size={20} /></Link>}
        <h1 className="min-w-0 [overflow-wrap:anywhere] text-lg font-bold md:sr-only">{title}</h1>
        {user && <>
          <button type="button" className="mobile-touch-target ml-auto md:ml-0 md:mr-auto flex gap-3 items-center justify-center md:justify-start md:bg-[#f3f6f8] md:dark:bg-slate-800 md:border md:border-[#d5e0e5] md:dark:border-gray-700 rounded-lg text-sm text-[#4f6272] dark:text-gray-200 md:px-4 md:w-full md:max-w-lg" aria-label="Beteg keresése név, TAJ vagy telefon alapján" onClick={() => window.dispatchEvent(new Event('maxrehab:search'))}>
            <Search size={18} />
            <span className="hidden md:block text-left">Beteg keresése név, TAJ vagy telefon alapján</span>
            <kbd className="hidden xl:block text-xs ml-auto py-1 px-2 bg-white dark:bg-slate-900 rounded border dark:border-gray-600">Ctrl K</kbd>
          </button>
          <button ref={bell} type="button" className="relative mobile-touch-target grid place-items-center shrink-0 rounded-lg hover:bg-slate-100 dark:hover:bg-gray-800"
            aria-label={unread ? `Értesítések, ${unread} új` : 'Értesítések'} aria-haspopup="dialog"
            aria-expanded={notifications} onClick={() => setNotifications(true)}>
            <Bell size={20} aria-hidden />
            {unread > 0 && <span aria-hidden className="absolute -right-0.5 top-0 rounded-full bg-teal-700 text-white text-[11px] leading-[18px] font-bold min-w-[18px] px-1 ring-2 ring-white dark:ring-gray-900">{unread > 99 ? '99+' : unread}</span>}
          </button>
          {notifications && <NotificationCenter key={user.id} unread={unread} onClose={() => { setNotifications(false); bell.current?.focus({ preventScroll: true }); }} />}
          <details className="relative shrink-0" ref={menu} onKeyDown={e => {
            if (e.key === 'Escape') {
              e.currentTarget.open = false;
              e.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary aria-label="Saját fiók" className="mobile-touch-target cursor-pointer flex items-center justify-center gap-2 text-sm text-left md:pl-4 md:border-l dark:border-gray-700">
              <span className="rounded-full bg-indigo-50 text-indigo-900 w-9 h-9 grid place-items-center font-semibold">{initials}</span>
              <span className="hidden lg:block"><strong className="block truncate max-w-[13rem]">{name}</strong><span className="text-xs text-slate-600 dark:text-gray-300">{roleNames[user.role]}</span></span>
              <ChevronDown size={16} className="hidden lg:block" />
            </summary>
            <div className="absolute right-0 mt-2 z-[60] bg-white dark:bg-gray-900 border dark:border-gray-700 shadow-xl rounded-xl w-64 p-2 text-sm">
              <p className="p-3 break-words font-medium lg:hidden">{name} · {roleNames[user.role]}</p>
              <ThemeToggle />
              <Link href="/settings" className={item}><Settings size={19} />Beállítások</Link>
              <button type="button" className={item} onClick={() => { if (menu.current) menu.current.open = false; onFeedback?.(); }}><MessageCircle size={19} />Visszajelzés</button>
              <button type="button" className={item} onClick={onLogout}><LogOut size={19} />Kijelentkezés</button>
            </div>
          </details>
        </>}
      </div>
      {(actions || title !== 'Mai nap') && <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 lg:px-7 pb-2 empty:hidden">
        <p aria-hidden="true" className="hidden md:block font-bold text-xl">{title}</p>
        {actions && <div className="flex flex-wrap gap-2 ml-auto items-center min-w-0 max-w-full">{actions}</div>}
      </div>}
    </header>
  );
}
