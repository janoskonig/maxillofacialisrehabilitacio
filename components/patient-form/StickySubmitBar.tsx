'use client';

import { useEffect, useRef } from 'react';
import { Loader2, AlertTriangle } from 'lucide-react';
import { Patient } from '@/lib/types';
import { Section } from '../mobile/PatientFormSectionNavigation';

interface StickySubmitBarProps {
  scoped?: boolean;
  patient: Patient | null | undefined;
  breakpoint: string;
  visibleSections: Section[];
  activeSectionId: string | null;
  setActiveSectionId: (id: string) => void;
  handleCancel: () => void;
  isSaving?: boolean;
  /** Automatikus mentés fut éppen (a kézi mentést az isSaving jelzi). */
  isAutoSaving?: boolean;
  /** Utolsó sikeres mentés időpontja — „Utoljára mentve HH:MM". */
  lastSavedAt?: Date | null;
  /** Ha az utolsó autosave sikertelen volt — piros hibajelzés. */
  autoSaveError?: Error | null;
  /** Kézi újrapróbálkozás az autosave hibánál. */
  onRetryAutoSave?: () => void;
}

function formatSavedTime(date: Date): string {
  return date.toLocaleTimeString('hu-HU', { hour: '2-digit', minute: '2-digit' });
}

export function StickySubmitBar({
  scoped = false,
  patient,
  breakpoint,
  visibleSections,
  activeSectionId,
  setActiveSectionId,
  handleCancel,
  isSaving = false,
  isAutoSaving = false,
  lastSavedAt = null,
  autoSaveError = null,
  onRetryAutoSave,
}: StickySubmitBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const root = document.documentElement;
    const measure = () => {
      const height = Math.max(0, window.innerHeight - bar.getBoundingClientRect().top);
      root.style.setProperty('--form-bottom-inset', height + 'px');
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(bar);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
      root.style.removeProperty('--form-bottom-inset');
    };
  }, []);

  const hasError = autoSaveError !== null && !isSaving && !isAutoSaving;

  if (scoped) {
    const busy = isSaving || isAutoSaving;
    return <div role="region" aria-label="Űrlap mentése"
      className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-20 mt-4 flex min-w-0 flex-wrap items-center justify-end gap-2 rounded-xl border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900 md:bottom-3">
      <div role="status" aria-live="polite" className={`mr-auto flex items-center gap-2 px-2 text-sm ${hasError?'text-red-700 dark:text-red-200':'text-slate-700 dark:text-slate-200'}`}>
        {hasError ? <><AlertTriangle size={18} aria-hidden/>Sikertelen mentés</>
          : busy ? <><Loader2 className="animate-spin" size={18} aria-hidden/>Mentés…</>
          : 'Nem mentett módosítások'}
      </div>
      <button type="button" className="btn-secondary min-h-[44px]" disabled={busy} onClick={handleCancel} data-patient-form-cancel>Mégse</button>
      <button type="submit" form="patient-form" className="btn-primary min-h-[44px]" disabled={busy} aria-busy={busy}>
        {hasError?'Újrapróbálás':'Mentés'}
      </button>
    </div>;
  }

  const saveStatus = isSaving || isAutoSaving
    ? 'Mentés folyamatban…'
    : hasError
      ? 'Mentés sikertelen — változtatásai nincsenek mentve'
      : lastSavedAt
        ? `Utoljára mentve ${formatSavedTime(lastSavedAt)}`
        : null;

  return (
    <div
      ref={barRef}
      className={`fixed left-0 md:left-60 right-0 z-[55] backdrop-blur-sm px-3 sm:px-6 md:px-8 max-md:bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] md:bottom-0 pb-[env(safe-area-inset-bottom,0px)] ${
        hasError
          ? 'bg-red-50/95 dark:bg-red-950/90 border-t-2 border-red-400 dark:border-red-600 shadow-[0_-4px_12px_-2px_rgba(220,38,38,0.15)]'
          : 'bg-white/95 dark:bg-gray-900/95 border-t border-gray-200 dark:border-gray-800 shadow-[0_-4px_12px_-2px_rgba(0,0,0,0.06)]'
      }`}
      role="region"
      aria-label="Űrlap mentése"
    >
      <div className="max-w-4xl mx-auto flex flex-col sm:flex-row justify-between gap-2 sm:gap-3 py-3 sm:py-4">
        {/* Left: Next section button (mobile only if not last section) */}
        {breakpoint === 'mobile' && (() => {
          const currentActiveIndex = visibleSections.findIndex(s => s.id === activeSectionId);
          return currentActiveIndex >= 0 && currentActiveIndex < visibleSections.length - 1;
        })() && (
          <button
            type="button"
            onClick={() => {
              const currentActiveIndex = visibleSections.findIndex(s => s.id === activeSectionId);
              const nextSection = visibleSections[currentActiveIndex + 1];
              if (nextSection) {
                setActiveSectionId(nextSection.id);
                setTimeout(() => {
                  const element = document.getElementById(`section-${nextSection.id}`);
                  if (element) {
                    const headerOffset = 100;
                    const elementPosition = element.getBoundingClientRect().top;
                    const offsetPosition = elementPosition + (window.scrollY || window.pageYOffset) - headerOffset;
                    window.scrollTo({
                      top: offsetPosition,
                      behavior: 'smooth',
                    });
                  }
                }, 100);
              }
            }}
            className="btn-secondary text-xs sm:text-sm px-3 sm:px-5 py-2 sm:py-2.5 mobile-touch-target w-full sm:w-auto order-2 sm:order-1"
          >
            Következő szekció →
          </button>
        )}

        {/* Mentés állapota — képernyőolvasónak is bejelentve */}
        <div
          aria-live="polite"
          className={`hidden sm:flex items-center gap-1.5 order-3 sm:order-1 sm:mr-auto ${
            hasError ? 'text-sm font-medium' : 'text-xs'
          }`}
        >
          {hasError ? (
            <>
              <AlertTriangle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0" aria-hidden />
              <span className="text-red-700 dark:text-red-300">{saveStatus}</span>
              {onRetryAutoSave && (
                <button
                  type="button"
                  onClick={onRetryAutoSave}
                  className="ml-2 text-xs font-semibold text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200 underline underline-offset-2"
                >
                  Újrapróbálás
                </button>
              )}
            </>
          ) : (
            <span className="text-gray-500 dark:text-gray-400">{saveStatus}</span>
          )}
        </div>

        {/* Mobile-only error banner */}
        {hasError && breakpoint === 'mobile' && (
          <div className="flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-300 order-0 sm:hidden">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
            <span>Mentés sikertelen</span>
            {onRetryAutoSave && (
              <button
                type="button"
                onClick={onRetryAutoSave}
                className="ml-auto text-xs font-semibold underline underline-offset-2"
              >
                Újra
              </button>
            )}
          </div>
        )}

        {/* Right: Cancel and Save buttons */}
        <div className="flex gap-2 sm:gap-3 w-full sm:w-auto order-1 sm:order-2 ml-auto">
          <button
            type="button"
            onClick={handleCancel}
            disabled={isSaving || isAutoSaving}
            className="btn-secondary text-xs sm:text-sm px-3 sm:px-5 py-2 sm:py-2.5 mobile-touch-target flex-1 sm:flex-none"
            data-patient-form-cancel
          >
            Mégse
          </button>
          <button
            type="submit"
            form="patient-form"
            disabled={isSaving}
            aria-busy={isSaving}
            className="btn-primary text-xs sm:text-sm px-3 sm:px-5 py-2 sm:py-2.5 mobile-touch-target flex-1 sm:flex-none flex items-center justify-center gap-2 min-h-[44px] disabled:opacity-60 disabled:pointer-events-none select-none"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-4 h-4 shrink-0 animate-spin" aria-hidden />
                <span>Mentés...</span>
              </>
            ) : (
              patient ? 'Beteg frissítése' : 'Beteg mentése'
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
