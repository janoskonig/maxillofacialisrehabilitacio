'use client';

import Link from 'next/link';
import { CalendarDays, ClipboardList, Files, UserRound } from 'lucide-react';
import { patientPanelHref } from '@/lib/patient-navigation';

/** A betegkarton fülei, amik a profil oldalon (/patients/[id]/view) élnek. */
export type PatientProfileTabId =
  | 'attekintes'
  | 'torzsadatok'
  | 'anamnezis'
  | 'kommunikacio'
  | 'adminisztracio';

/** Older routes still report their original tab IDs. */
export type PatientTabId = PatientProfileTabId | 'stadiumok' | 'aftercare' | 'epizod' | 'planner';

interface PatientTabsNavProps {
  patientId: string;
  activeTab: PatientTabId;
  onTabChange?: (tab: PatientProfileTabId) => void;
  showStadiumok?: boolean;
  episodeId?: string | null;
  appointmentId?: string | null;
  onNavigate?: (href: string) => void | Promise<void>;
  className?: string;
}

const tabs = [
  { id: 'attekintes', panel: 'overview', label: 'Alapadatok', icon: UserRound },
  { id: 'anamnezis', panel: 'exam', label: 'Anamnézis és vizsgálat', icon: ClipboardList },
  { id: 'adminisztracio', panel: 'documents', label: 'Dokumentumok', icon: Files },
  { id: 'planner', label: 'Kezelési terv és időpont', icon: CalendarDays },
] as const;

function currentTab(id: PatientTabId) {
  switch (id) {
    case 'torzsadatok':
    case 'kommunikacio':
      return 'attekintes';
    case 'epizod':
    case 'stadiumok':
    case 'aftercare':
      return 'anamnezis';
    default:
      return id;
  }
}

export function PatientTabsNav({
  patientId, activeTab, onTabChange, showStadiumok = true, episodeId, appointmentId, onNavigate,
  className = 'mb-4',
}: PatientTabsNavProps) {
  const active = currentTab(activeTab);
  const context = { episodeId, appointmentId };
  const planner = new URLSearchParams();
  if (episodeId) planner.set('episodeId', episodeId);
  if (appointmentId) planner.set('appointmentId', appointmentId);

  // An unmatched appointment must not open another episode's planner.
  const visible = tabs.filter(tab => {
    if (tab.id === 'planner') return showStadiumok && (!appointmentId || !!episodeId);
    return tab.id !== 'anamnezis' || showStadiumok;
  });
  const columns = visible.length === 4 ? 'md:grid-cols-[4fr_6fr_5fr_6fr]'
    : visible.length === 3 ? 'md:grid-cols-3' : '';

  return (
    <nav aria-label="Betegkarton fülei"
      className={`grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-900 ${columns} ${className}`}>
      {visible.map(tab => {
        const { id, label, icon: Icon } = tab;
        const href = tab.id === 'planner'
          ? '/patients/' + encodeURIComponent(patientId) + '/planner' + (planner.size ? '?' + planner : '')
          : patientPanelHref(patientId, tab.panel, context);
        const selected = id === active;
        return (
          <Link key={id} href={href} prefetch={false} aria-current={selected ? 'page' : undefined}
            className={`flex min-h-11 min-w-0 items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-center text-[13px] font-semibold leading-tight transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 dark:focus-visible:outline-teal-300 sm:text-sm ${visible.length === 3 && id === 'adminisztracio' ? 'col-span-2 md:col-span-1' : ''} ${selected
              ? 'bg-teal-700 text-white shadow-sm dark:bg-teal-300 dark:text-teal-950'
              : 'text-slate-700 hover:bg-white hover:text-teal-800 dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-teal-200'}`}
            onClick={event => {
              if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
              if (id !== 'planner' && onTabChange) {
                event.preventDefault();
                onTabChange(id);
              } else if (onNavigate) {
                event.preventDefault();
                void onNavigate(href);
              }
            }}>
            <Icon aria-hidden="true" size={17} className="hidden shrink-0 lg:block" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
