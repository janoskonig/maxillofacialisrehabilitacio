'use client';

import { useEffect, useRef, useState } from 'react';
import type { IntakeListPatient } from '@/lib/forecast-types';

interface Props {
  patients: IntakeListPatient[];
  restore: boolean;
  onClose: () => void;
  onSaved: (conflict: boolean) => void;
}

export function IntakeSelectionDialog({ patients, restore, onClose, onSaved }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/recommendations/intake', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: restore ? 'restore' : 'complete',
          entries: patients.map(({ patientId, version }) => ({ patientId, version })),
        }),
      });
      if (response.status === 409) return onSaved(true);
      if (!response.ok) {
        setError(response.status === 403 ? 'Nincs jogosultságod a módosításhoz.' :
          'A mentés nem sikerült. Frissítsd a listát, majd próbáld újra.');
        return;
      }
      onSaved(false);
    } catch {
      setError('Nem érkezett visszaigazolás. Frissítsd a listát, és ellenőrizd a jelölést.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={ref} aria-labelledby="intake-title" aria-describedby="intake-help"
      onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
      className="m-auto w-[calc(100%-1.5rem)] max-w-md rounded-2xl bg-white text-gray-900 shadow-xl backdrop:bg-slate-950/45 dark:bg-gray-900 dark:text-gray-100">
      <div className="space-y-4 p-4 sm:p-6">
        <h3 id="intake-title" className="text-lg font-semibold">
          {restore ? 'Vissza a várólistára' : 'Késznek jelölés'} · {patients.length} fő
        </h3>
        <p id="intake-help" className="text-sm leading-relaxed">
          {restore
            ? 'A kijelölt betegek az eredeti jelentkezési idő szerint kerülnek vissza a közös várólistára.'
            : 'A kijelölt betegek átkerülnek a Kész listára, és kimaradnak a várakozási idő számításából. A betegkarton és az időpontok változatlanok maradnak.'}
        </p>
        <ul className="max-h-[36dvh] divide-y divide-gray-200 overflow-y-auto rounded-lg bg-gray-50 px-3 text-sm dark:divide-gray-700 dark:bg-gray-800">
          {patients.map(p => <li key={p.patientId} className="break-words py-2">
            <strong>{p.patientName}</strong>
            <span className="block text-xs text-gray-600 dark:text-gray-300">
              {p.providerName ?? 'Nincs kijelölt orvos'}{p.waitingSince && ' · ' + new Date(p.waitingSince).toLocaleDateString('hu-HU', { timeZone: 'UTC' })}
            </span>
          </li>)}
        </ul>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 text-sm font-medium">
          <button type="button" className="min-h-11 rounded-lg border px-4" disabled={saving} onClick={onClose}>Mégse</button>
          <button type="button" className="min-h-11 rounded-lg bg-medical-primary px-4 text-white disabled:opacity-60" disabled={saving} onClick={save}>
            {saving ? 'Mentés…' : restore ? 'Visszaállítás' : 'Késznek jelölés'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
