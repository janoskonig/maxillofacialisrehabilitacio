'use client';

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';

export function PatientExports({ patientId }: { patientId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetch('/api/patients/' + encodeURIComponent(patientId) + '/chart/export', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!result.ok || !result.headers.get('content-type')?.includes('spreadsheetml')) {
        const response = await result.json().catch(() => null);
        setError(response?.error ?? 'A betegkarton nem tölthető le.');
        return;
      }
      const url = URL.createObjectURL(await result.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'betegkarton.xlsx';
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Nem sikerült letölteni a betegkartont. Próbáld újra.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-w-0">
      <button
        type="button"
        className="btn-secondary inline-flex min-h-[44px] items-center gap-2"
        title="A beteg összes mentett adata, minden epizódból"
        disabled={busy}
        onClick={download}
        aria-busy={busy}
      >
        {busy ? <Loader2 className="animate-spin" size={16} /> : <Download size={16} />}
        {busy ? 'Excel-fájl készül…' : 'Betegadatok Excelbe'}
      </button>
      {error && (
        <p role="alert" className="mt-1 max-w-xs text-sm text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
