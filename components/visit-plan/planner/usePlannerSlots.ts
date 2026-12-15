import { useEffect, useMemo, useRef, useState } from 'react';
import { needsOutcome } from './outcome';
import { daysBetween, outsideWindow, searchDates, targetDay, type PlannerSlot, type PlannerVisit, type SlotSearch } from './model';

export interface SlotSource {
  loadSlots: (visit: PlannerVisit, signal: AbortSignal, search: SlotSearch) => Promise<PlannerSlot[]>;
  loadMoreSlots?: (visit: PlannerVisit, after: PlannerSlot, signal: AbortSignal, search: SlotSearch) => Promise<PlannerSlot[]>;
}

interface Results {
  visit: PlannerVisit;
  search: SlotSearch;
  slots: PlannerSlot[];
  error?: string;
  moreError?: string;
  hasMore?: boolean;
  loadingMore?: boolean;
}

export function usePlannerSlots(visits: PlannerVisit[], index: number, { loadSlots, loadMoreSlots }: SlotSource) {
  const active = visits[index];
  const available = !needsOutcome(active) && !active.unavailable && (active.status === 'open' || active.status === 'booked');
  const [results, setResults] = useState<Results | null>(null);
  const [slotId, setSlotId] = useState('');
  const [revision, setRevision] = useState(0);
  const request = useRef<AbortController | null>(null);
  const [filters, setFilters] = useState<{ visitId: string; day: string; includeShorter: boolean }>();
  const activeFilters = filters?.visitId === active.id ? filters : undefined;
  const dates = searchDates(visits, index, activeFilters?.day);
  const includeShorter = active.status === 'open' && !!activeFilters?.includeShorter;
  const search = useMemo(() => ({ from: dates.from, includeShorter }), [dates.from, includeShorter]);

  useEffect(() => {
    setFilters(undefined);
    setSlotId('');
  }, [active.id, active.status, active.start, active.appointmentId]);

  useEffect(() => {
    setResults(null);
    if (!available) return;
    const controller = new AbortController();
    request.current = controller;
    loadSlots(active, controller.signal, search).then(data => {
      if (controller.signal.aborted) return;
      const slots = [...data].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
      setResults({ visit: active, search, slots, hasMore: data.length === 50 });
    }).catch(() => {
      if (!controller.signal.aborted) setResults({ visit: active, search, slots: [], error: 'A szabad időpontok nem tölthetők be.' });
    });
    return () => controller.abort();
  }, [active, available, loadSlots, revision, search]);

  const current = results?.visit === active && results.search === search ? results : null;
  const slots = current?.slots ?? [];
  const target = dates.day === dates.planned ? targetDay(visits, index) : null;
  const selected = slots.find(s => s.id === slotId) ?? slots.find(s =>
    target && daysBetween(target, s.startTime) === 0 && !outsideWindow(s, active)) ?? slots[0] ?? null;

  const loadMore = loadMoreSlots && current?.hasMore && selected ? async () => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || current.loadingMore) return;
    if (!slotId) setSlotId(selected.id);
    setResults({ ...current, loadingMore: true, moreError: undefined });
    try {
      const page = await loadMoreSlots(active, slots[slots.length - 1], signal, search);
      if (signal.aborted) return;
      const seen = new Set(slots.map(slot => slot.id));
      const extra = page.filter(slot => {
        if (seen.has(slot.id)) return false;
        seen.add(slot.id);
        return true;
      });
      setResults({ visit: active, search, slots: slots.concat(extra), hasMore: page.length === 50 && extra.length > 0 });
    } catch {
      if (!signal.aborted) setResults({ ...current, moreError: 'A további időpontok nem tölthetők be.' });
    }
  } : undefined;

  return {
    available, current, slots, selected, loadMore, dates, includeShorter,
    selectionChanged: !!slotId && !!selected && selected.id !== slotId,
    changeSearch: (day: string, shorter: boolean, preferredId = '') => {
      setSlotId(preferredId);
      setFilters({ visitId: active.id, day, includeShorter: shorter });
    },
    selectSlot: (slot: PlannerSlot) => setSlotId(slot.id),
    reload: () => { setResults(null); setRevision(value => value + 1); },
  };
}
