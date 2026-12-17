'use client';

import { useEffect, useState } from 'react';

/** Existing tabs also need to know about a stop. The banner is informational.
 * Enforcement takes place in the API and in PostgreSQL on every write.
 */
export function ClinicalWriteNotice() {
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let pending: AbortController | undefined;
    async function refresh() {
      if (document.visibilityState === 'hidden' || pending) return;
      const request = new AbortController();
      pending = request;
      const timeout = window.setTimeout(() => request.abort(), 8_000);
      try {
        const response = await fetch('/api/health', { cache: 'no-store', signal: request.signal });
        const status = await response.json();
        if (!request.signal.aborted && typeof status.readOnly === 'boolean') setPaused(status.readOnly);
      } catch {
        // Keep the last confirmed state while offline.
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  if (!paused) return null;
  return (
    <div role="alert" className="sticky top-0 z-50 border-b border-amber-400 bg-amber-100 px-4 py-2 text-center text-sm text-amber-950 print:hidden">
      <strong>Átmenetileg csak olvasható.</strong> A mentés szünetel. A mentetlen módosítások megőrzéséhez hagyd nyitva az oldalt.
    </div>
  );
}
