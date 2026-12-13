'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { ensurePdfWorker } from '@/lib/pdf-first-page-thumbnail';

export function NeakPdfView({ data, label }: { data: string; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let active = true;
    setBusy(true);
    setError(false);
    (async () => {
      const pdfjs = await ensurePdfWorker();
      if (!active) return;
      const task = pdfjs.getDocument({ data: Uint8Array.from(atob(data), c => c.charCodeAt(0)), isEvalSupported: false });
      dispose = () => { void task.destroy(); };
      const pdf = await task.promise;
      if (!active) return;
      setTotal(pdf.numPages);
      const sheet = await pdf.getPage(page);
      if (!active || !canvas.current) return;
      const node = canvas.current;
      const viewport = sheet.getViewport({ scale: 2 });
      node.width = Math.ceil(viewport.width);
      node.height = Math.ceil(viewport.height);
      const canvasContext = node.getContext('2d');
      if (!canvasContext) throw new Error('canvas');
      const render = sheet.render({ canvasContext, viewport });
      dispose = () => { render.cancel(); void task.destroy(); };
      await render.promise;
      if (active) setBusy(false);
    })().catch(() => { if (active) { setError(true); setBusy(false); } });
    return () => { active = false; dispose?.(); };
  }, [data, page]);

  return <section className="min-w-0 rounded-xl bg-slate-100 p-2 dark:bg-slate-900" aria-label="Nyomtatási kép">
    <h5 className="px-2 pt-1 font-semibold">{label}</h5>
    <div className="flex flex-wrap items-center justify-between text-sm">
      <button type="button" className="min-h-11 min-w-11 disabled:opacity-40" aria-label="Előző lap" disabled={busy || page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft className="mx-auto" size={18}/></button>
      <span aria-live="polite">{page} / {total || '…'}</span>
      <button type="button" className="min-h-11 min-w-11 disabled:opacity-40" aria-label="Következő lap" disabled={busy || page >= total} onClick={() => setPage(p => p + 1)}><ChevronRight className="mx-auto" size={18}/></button>
      <button type="button" className="min-h-11 min-w-11 disabled:opacity-40" aria-label="Kicsinyítés" disabled={zoom <= 1} onClick={() => setZoom(z => z - .5)}><ZoomOut className="mx-auto" size={18}/></button>
      <button type="button" className="min-h-11 min-w-11 disabled:opacity-40" aria-label="Nagyítás" disabled={zoom >= 3} onClick={() => setZoom(z => z + .5)}><ZoomIn className="mx-auto" size={18}/></button>
    </div>
    {busy && <p role="status">A lap betöltése…</p>}
    {error && <p role="alert">Ez a lap nem jeleníthető meg. Kérjük, próbálja újra.</p>}
    <div className="max-h-[70vh] overflow-auto">
      <canvas ref={canvas} hidden={busy || error} style={{ width: zoom * 100 + '%', maxWidth: 'none' }} aria-label={label + ' – ' + page + '. oldal'} />
    </div>
  </section>;
}
