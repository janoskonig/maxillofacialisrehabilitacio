'use client';

import { useEffect, useState } from 'react';

interface Patient { id: string; nev: string; email: string }

export function usePatientChatSearch(open: boolean, value: string) {
  const query = open ? value.trim() : '';
  const [results, setResults] = useState<{
    query: string; patients: Patient[]; hasMore?: boolean; error?: boolean;
  }>({ query: '', patients: [] });
  const [page, setPage] = useState({ query: '', offset: 0 });
  const offset = page.query === query ? page.offset : 0;
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!query) {
      setResults({ query: '', patients: [] });
      setPage({ query: '', offset: 0 });
      setLoading(false);
      return;
    }
    // A quick A → B → A must restart A at the first page even before B loads.
    setPage(current => current.query === query ? current : { query, offset: 0 });
    const ctrl = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, offset: String(offset) });
        const res = await fetch(`/api/messages/patients?${params}`, { credentials: 'include', signal: ctrl.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (ctrl.signal.aborted) return;
        setResults(prev => ({
          query,
          patients: [...(offset && prev.query === query ? prev.patients : []), ...(data.patients ?? [])],
          hasMore: data.hasMore,
        }));
      } catch {
        if (!ctrl.signal.aborted) setResults({ query, patients: [], error: true });
      } finally {
        if (!ctrl.signal.aborted) setLoading(false);
      }
    }, offset ? 0 : 250);
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [query, offset]);

  const current = results.query === query;
  return {
    patients: current ? results.patients : [],
    loading: !!query && (!current || loading),
    hasMore: current && results.hasMore,
    error: current && results.error,
    more: () => setPage({ query, offset: results.patients.length }),
  };
}
