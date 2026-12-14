import { useEffect, useRef, useState } from 'react';
import { needsOutcome } from './outcome';
import { daysBetween, outsideWindow, targetDay, type PlannerSlot, type PlannerVisit } from './model';

export interface SlotSource {
  loadSlots: (visit: PlannerVisit, signal: AbortSignal) => Promise<PlannerSlot[]>;
  loadMoreSlots?: (visit: PlannerVisit, after: PlannerSlot, signal: AbortSignal) => Promise<PlannerSlot[]>;
}

interface Results {
  visit: PlannerVisit;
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

  useEffect(() => {
    setResults(null);
    setSlotId('');
    if (!available) return;
    const controller = new AbortController();
    request.current = controller;
    loadSlots(active, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      const slots = [...data].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
      setResults({ visit: active, slots, hasMore: data.length === 50 });
    }).catch(() => {
      if (!controller.signal.aborted) setResults({ visit: active, slots: [], error: 'A szabad időpontok nem tölthetők be.' });
    });
    return () => controller.abort();
  }, [active, available, loadSlots, revision]);

  const current = results?.visit === active ? results : null;
  const slots = current?.slots ?? [];
  const target = targetDay(visits, index);
  const selected = slots.find(s => s.id === slotId) ?? slots.find(s =>
    target && daysBetween(target, s.startTime) === 0 && !outsideWindow(s, active)) ?? slots[0] ?? null;

  const loadMore = loadMoreSlots && current?.hasMore && selected ? async () => {
    const signal = request.current?.signal;
    if (!signal || signal.aborted || current.loadingMore) return;
    setSlotId(selected.id);
    setResults({ ...current, loadingMore: true, moreError: undefined });
    try {
      const page = await loadMoreSlots(active, slots[slots.length - 1], signal);
      if (signal.aborted) return;
      const seen = new Set(slots.map(slot => slot.id));
      const extra = page.filter(slot => {
        if (seen.has(slot.id)) return false;
        seen.add(slot.id);
        return true;
      });
      setResults({ visit: active, slots: slots.concat(extra), hasMore: page.length === 50 && extra.length > 0 });
    } catch {
      if (!signal.aborted) setResults({ ...current, moreError: 'A további időpontok nem tölthetők be.' });
    }
  } : undefined;

  return {
    available, current, slots, selected, loadMore,
    selectSlot: (slot: PlannerSlot) => setSlotId(slot.id),
    reload: () => { setResults(null); setRevision(value => value + 1); },
  };
}
