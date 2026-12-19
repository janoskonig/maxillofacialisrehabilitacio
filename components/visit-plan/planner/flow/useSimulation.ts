import { useEffect, useState } from 'react';
import { compute, type Query, type Response } from '@/lib/treatment-flow/compute';

/** Each query has its own disposable worker. A stale plan cannot overwrite a newer draft. */
export function useSimulation(query?: Query) {
  const [value, setValue] = useState<{ query: Query; response: Response }>();
  useEffect(() => {
    if (!query) return;
    let worker: Worker | undefined;
    let cancelled = false;
    const done = (response: Response) => {
      if (!cancelled) setValue({ query, response });
      worker?.terminate();
    };
    const timer = setTimeout(() => {
      if (typeof Worker === 'undefined') return done(compute(query));
      try {
        worker = new Worker(new URL('../../../../lib/treatment-flow/compute.worker.ts', import.meta.url));
        worker.onmessage = (e: MessageEvent<Response>) => done(e.data);
        worker.onerror = () => done({ error: 'A számítás megszakadt. Töltsd újra a tervet.' });
        worker.postMessage(query);
      } catch {
        done(compute(query));
      }
    }, 75);
    return () => { cancelled = true; clearTimeout(timer); worker?.terminate(); };
  }, [query]);
  return value && value.query === query ? value.response : undefined;
}
