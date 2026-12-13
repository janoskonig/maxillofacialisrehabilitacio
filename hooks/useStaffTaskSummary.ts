'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

export type StaffTaskSummaryState = {
  totalOpen: number;
  unviewed: number;
  viewedOpen: number;
};

export function useStaffTaskSummary(enabled: boolean) {
  const pathname = usePathname();
  const [summary, setSummary] = useState<StaffTaskSummaryState | null>(null);
  const [loading, setLoading] = useState(false);

  const request = useRef<AbortController>();

  const refetch = useCallback(async () => {
    if (!enabled) return;
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    setLoading(true);
    try {
      const res = await fetch('/api/user-tasks/summary', { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        setSummary(null);
        return;
      }
      const data = await res.json();
      if (ctrl.signal.aborted) return;
      setSummary({
        totalOpen: data.totalOpen ?? 0,
        unviewed: data.unviewed ?? 0,
        viewedOpen: data.viewedOpen ?? 0,
      });
    } catch {
      if (!ctrl.signal.aborted) setSummary(null);
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      setSummary(null);
      return;
    }
    refetch();
    return () => request.current?.abort();
  }, [enabled, pathname, refetch]);

  useEffect(() => {
    if (!enabled) return;
    const onFocus = () => refetch();
    window.addEventListener('focus', onFocus);
    window.addEventListener('staff-tasks-changed', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('staff-tasks-changed', onFocus);
    };
  }, [enabled, refetch]);

  return { summary, loading, refetch };
}
