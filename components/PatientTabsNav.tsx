'use client';

import Link from 'next/link';

/** A betegkarton fülei, amik a profil oldalon (/patients/[id]/view) élnek. */
export type PatientProfileTabId =
  | 'attekintes'
  | 'torzsadatok'
  | 'anamnezis'
  | 'kommunikacio'
  | 'adminisztracio';

/** A „Kezelési terv & időpont" hub saját útvonalon él (/patients/[id]/stages), de a fülsor része. */
export type PatientTabId = PatientProfileTabId | 'stadiumok' | 'aftercare' | 'epizod' | 'planner';

interface PatientTabsNavProps {
  patientId: string;
  activeTab: PatientTabId;
  onTabChange?: (tab: PatientProfileTabId) => void;
  showStadiumok?: boolean;
  episodeId?: string | null;
  appointmentId?: string | null;
  onNavigate?: (href: string) => void | Promise<void>;
}

const tabs = [
  { id: 'attekintes', label: 'Karton' },
  { id: 'epizod', label: 'Kezelések' },
  { id: 'planner', label: 'Treatment Flow' },
  { id: 'adminisztracio', label: 'Dokumentumok' },
  { id: 'kommunikacio', label: 'Üzenetek' },
] as const;

export function PatientTabsNav({ patientId, activeTab, onTabChange, showStadiumok = true, episodeId, appointmentId, onNavigate }: PatientTabsNavProps) {
  const active = activeTab === 'torzsadatok' || activeTab === 'anamnezis' ? 'attekintes'
    : activeTab === 'aftercare' || activeTab === 'stadiumok' ? 'epizod' : activeTab;
  return (
    <nav aria-label="Betegkarton fülei" className="flex flex-wrap items-stretch justify-between sm:justify-start sm:gap-6 mb-4 sm:mb-6 border-b border-[#c6d6df] dark:border-slate-700">
      {tabs.map(({ id, label }) => {
        if ((id === 'epizod' || id === 'planner') && !showStadiumok) return null;
        if (id === 'planner' && appointmentId && !episodeId) return null;
        const params = new URLSearchParams();
        if (id !== 'epizod' && id !== 'planner') params.set('tab', id);
        if (episodeId) params.set('episodeId', episodeId);
        if (appointmentId) params.set('appointmentId', appointmentId);
        const page = id === 'epizod' ? 'episodes' : id === 'planner' ? 'planner' : 'view';
        const href = `/patients/${encodeURIComponent(patientId)}/${page}${params.size ? '?' + params : ''}`;
        return <Link key={id} href={href} prefetch={false}
          aria-label={label} aria-current={active === id ? 'page' : undefined}
          className={`min-h-11 flex shrink-0 items-center justify-center px-1 sm:px-2 text-[13px] xs:text-sm sm:text-base font-semibold border-b-[3px] ${active === id ? 'border-medical-primary dark:border-teal-300 text-medical-primary' : 'border-transparent text-slate-600 dark:text-slate-300 hover:border-teal-500'}`}
          onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            if (id !== 'epizod' && id !== 'planner' && onTabChange) { e.preventDefault(); onTabChange(id); }
            else if (onNavigate) { e.preventDefault(); void onNavigate(href); }
          }}>
          {id === 'planner' ? <><span className="sm:hidden">Flow</span><span className="hidden sm:inline">{label}</span></> : id === 'adminisztracio' ? <><span className="sm:hidden">Iratok</span><span className="hidden sm:inline">{label}</span></> : label}
        </Link>;
      })}
    </nav>
  );
}
