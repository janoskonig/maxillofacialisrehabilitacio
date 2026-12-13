'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

export type StaffInboxSummaryState = {
  patientUnread: number;
  doctorUnread: number;
};

export function useStaffInboxSummary(enabled: boolean) {
  const pathname = usePathname();
  const [summary, setSummary] = useState<StaffInboxSummaryState | null>(null);
  const [loading, setLoading] = useState(false);

  const request = useRef<AbortController>();

  const refetch = useCallback(async () => {
    if (!enabled) return;
    request.current?.abort();
    const ctrl = new AbortController();
    request.current = ctrl;
    setLoading(true);
    try {
      const res = await fetch('/api/messages/staff-inbox-summary', { credentials: 'include', signal: ctrl.signal, cache: 'no-store' });
      if (ctrl.signal.aborted) return;
      if (!res.ok) {
        setSummary(null);
        return;
      }
      const data = await res.json();
      if (ctrl.signal.aborted) return;
      setSummary({
        patientUnread: data.patientUnread ?? 0,
        doctorUnread: data.doctorUnread ?? 0,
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
    const refresh = () => { void refetch(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('staff-inbox-changed', refresh);
    const interval = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 30_000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('staff-inbox-changed', refresh);
      window.clearInterval(interval);
    };
  }, [enabled, refetch]);

  return { summary, loading, refetch };
}
