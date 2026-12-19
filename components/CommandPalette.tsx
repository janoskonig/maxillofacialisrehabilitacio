'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, UserRound, CornerDownLeft } from 'lucide-react';
import { visibleGroups, visibleFooter, type Role } from '@/lib/navigation';
import { treatmentPlannerHref } from '@/lib/treatment-workspace';
import { useModalA11y } from '@/hooks/useModalA11y';

interface PatientHit {
  id: string;
  nev: string | null;
  taj: string | null;
  szuletesiDatum?: string | null;
}

interface PaletteItem {
  key: string;
  kind: 'patient' | 'nav';
  label: string;
  sublabel?: string;
  href: string;
}

interface CommandPaletteProps {
  role: Role;
  onNavigate: (path: string) => void;
}

/**
 * Ctrl/Cmd+K parancspaletta: betegkeresés (név/TAJ) + navigációs célok.
 * Nyilakkal választható, Enter megnyitja; Esc zár. A nav-célok a központi
 * lib/navigation registry szerep-szűrt listájából jönnek.
 */
export function CommandPalette({ role, onNavigate }: CommandPaletteProps) {
  const [open, setOpen] = useState(false);
  const [booking, setBooking] = useState(false);
  const [query, setQuery] = useState('');
  const [patients, setPatients] = useState<PatientHit[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [searching, setSearching] = useState(false);
  const modalRef = useModalA11y({ active: open, onClose: () => setOpen(false) });
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const show = (event: Event) => {
      setBooking(event.type === 'maxrehab:book');
      setOpen(true);
    };
    window.addEventListener('maxrehab:search', show);
    window.addEventListener('maxrehab:book', show);
    return () => {
      window.removeEventListener('maxrehab:search', show);
      window.removeEventListener('maxrehab:book', show);
    };
  }, []);

  // Globális Ctrl/Cmd+K
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setBooking(false);
        setOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Nyitáskor tiszta állapot
  useEffect(() => {
    if (open) {
      setQuery('');
      setPatients([]);
      setHighlight(0);
    }
  }, [open]);

  // Debounce-olt betegkeresés
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    setPatients([]);
    setFailed(false);
    setHighlight(0);
    if (q.length < 2) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/patients?q=${encodeURIComponent(q)}&limit=8`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (controller.signal.aborted) return;
        setPatients(data.patients || []);
        setHighlight(0);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const navItems = useMemo(() => {
    if (booking) return [];
    const groups = visibleGroups(role);
    const all = [...groups.flatMap(g => g.items), ...visibleFooter(role)];
    const q = query.trim().toLowerCase();
    return all.filter(item => !q || item.label.toLowerCase().includes(q));
  }, [role, query, booking]);

  const items: PaletteItem[] = useMemo(
    () => [
      ...patients.map(p => ({
        key: `patient-${p.id}`,
        kind: 'patient' as const,
        label: p.nev || 'Név nélküli beteg',
        sublabel: [p.szuletesiDatum?.slice(0,10).replace(/-/g, '. '), p.taj && 'TAJ ••• ••• ' + p.taj.slice(-3)].filter(Boolean).join(' · '),
        href: booking ? treatmentPlannerHref(p.id) : `/patients/${p.id}/view`,
      })),
      ...navItems.map(n => ({
        key: `nav-${n.id}`,
        kind: 'nav' as const,
        label: n.label,
        href: n.path,
      })),
    ],
    [patients, navItems, booking]
  );

  const openItem = useCallback(
    (item: PaletteItem | undefined) => {
      if (!item) return;
      setOpen(false);
      onNavigate(item.href);
    },
    [onNavigate]
  );

  useEffect(() => {
    if (open) document.getElementById('search-result-' + highlight)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, highlight]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 bg-black/40 z-[90] flex items-start justify-center pt-[max(1rem,env(safe-area-inset-top))] md:pt-[12vh] px-3"
      role="dialog"
      aria-modal="true"
      aria-label="Parancspaletta"
      onMouseDown={e => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className="bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-full max-w-lg outline-none overflow-hidden"
      >
        {booking && <h2 className="font-semibold px-4 pt-4">Treatment Flow · Beteg kiválasztása</h2>}
        <div className="flex items-center gap-2 px-4 border-b border-gray-200 dark:border-gray-800">
          <Search className="w-4 h-4 text-gray-400 flex-shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="patient-search-list"
            aria-activedescendant={items[highlight] ? 'search-result-' + highlight : undefined}
            value={query}
            onChange={e => { setPatients([]); setFailed(false); setHighlight(0); setQuery(e.target.value); }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHighlight(h => Math.max(0, Math.min(h + 1, items.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHighlight(h => Math.max(h - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                openItem(items[highlight]);
              }
            }}
            placeholder={booking ? 'Név, TAJ vagy telefon…' : 'Név, TAJ, telefon vagy oldal…'}
            className="min-w-0 w-full py-3 bg-transparent text-base text-gray-900 dark:text-gray-100 placeholder-gray-500 dark:placeholder-gray-400 focus:outline-none"
            aria-label="Keresés betegre vagy oldalra"
          />
          <button type="button" className="mobile-touch-target text-sm" onClick={() => setOpen(false)}>Bezár</button>
        </div>

        <ul id="patient-search-list" className="max-h-[50dvh] overflow-y-auto py-2" role="listbox" aria-label="Találatok">
          {searching && patients.length === 0 && query.trim().length >= 2 && (
            <li className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">Keresés...</li>
          )}
          {failed && <li role="alert" className="px-4 py-2 text-sm text-red-700 dark:text-red-300">A betegkeresés sikertelen.</li>}
          {items.length === 0 && !failed && !searching && (
            <li className="px-4 py-2 text-sm text-gray-500 dark:text-gray-400">{query.trim().length < 2 ? 'Adjon meg legalább két karaktert.' : 'Nincs találat.'}</li>
          )}
          {items.map((item, idx) => (
            <li id={'search-result-' + idx} key={item.key} role="option" aria-selected={idx === highlight}>
              <button
                type="button"
                onClick={() => openItem(item)}
                onMouseEnter={() => setHighlight(idx)}
                className={`w-full min-h-11 flex items-center gap-3 px-4 py-2.5 text-left text-sm ${
                  idx === highlight
                    ? 'bg-medical-primary/10 text-gray-900 dark:text-gray-100'
                    : 'text-gray-700 dark:text-gray-300'
                }`}
              >
                {item.kind === 'patient' ? (
                  <UserRound className="w-4 h-4 text-medical-primary flex-shrink-0" aria-hidden="true" />
                ) : (
                  <CornerDownLeft className="w-4 h-4 text-gray-400 flex-shrink-0" aria-hidden="true" />
                )}
                <span className="flex-1 min-w-0 [overflow-wrap:anywhere]">
                  <span className="block font-semibold">{item.label}</span>
                  {item.sublabel && <span className="text-sm text-slate-600 dark:text-slate-300">{item.sublabel}</span>}
                </span>
                <span className="hidden sm:block text-xs uppercase tracking-wide text-gray-500 dark:text-gray-300 flex-shrink-0">
                  {item.kind === 'patient' ? 'beteg' : 'oldal'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
