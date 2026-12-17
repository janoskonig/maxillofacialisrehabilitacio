'use client';

import { useState } from 'react';
import { clinicDateKey } from '@/lib/datetime';
import type { AnchorView } from '@/lib/ohip14-anchor';
import type { OhipEligibility } from '@/lib/ohip14-timepoint-stage';
import type { OHIP14Timepoint } from '@/lib/types';

interface Props {
  patientId: string;
  episodeId: string;
  anchor: AnchorView;
  eligibility: OhipEligibility;
  readOnly: boolean;
  pending: OHIP14Timepoint | null;
  done: boolean;
  refresh: () => Promise<void>;
  onEditingChange: (dirty: boolean) => void;
}

const labels = {
  confirmed: 'Megerősítve',
  legacy: 'Korábbi utánkövetés',
  ready: 'Megerősítésre vár',
  partial: 'Részleges átadás',
  historical: 'A dátum tisztázandó',
  waiting: 'Átadásra vár',
  repair: 'Javítás',
};

const huDate = (day: string) => new Date(day).toLocaleDateString('hu-HU', { timeZone: 'Europe/Budapest' });

export function Ohip14EpisodeAnchor({
  patientId,
  episodeId,
  anchor,
  eligibility,
  readOnly,
  pending,
  done,
  refresh,
  onEditingChange,
}: Props) {
  const [deliveryDate, setDeliveryDate] = useState(anchor.suggestedDate ?? '');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const override = (anchor.suggestedDate ?? '') !== deliveryDate;
  const edited = override || !!reason;
  const canConfirm = !readOnly && ['partial', 'historical', 'ready'].includes(anchor.status);
  const status = eligibility.deceased
    ? 'Leállítva'
    : done
      ? 'Befejezve'
      : pending && pending !== 'T0'
        ? `${pending} kitölthető`
        : anchor.deliveryDate
          ? 'Folyamatban'
          : labels[anchor.status];
  const episode =
    eligibility.episodeStatus === 'closed'
      ? 'Lezárt'
      : eligibility.episodeStatus === 'paused'
        ? 'Szünetel'
        : 'Nyitott';

  async function confirm() {
    setSaving(true);
    onEditingChange(true);
    setError('');
    try {
      const result = await fetch(`/api/patients/${patientId}/ohip14/anchor`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          episodeId,
          deliveryDate,
          revision: anchor.revision,
          overrideReason: override ? reason : undefined,
        }),
      });
      const data = await result.json();
      if (!result.ok || data.anchor?.episodeId !== episodeId)
        throw new Error(data.error ?? 'Sikertelen megerősítés.');
      onEditingChange(false);
      await refresh();
    } catch (e) {
      onEditingChange(edited);
      setError(e instanceof Error ? e.message : 'A kezdőnap mentése nem sikerült.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mb-5 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-700 dark:bg-slate-900">
      <dl className="flex flex-wrap gap-x-8 gap-y-2">
        <div>
          <dt className="text-xs text-slate-500">Klinikai epizód</dt>
          <dd className="font-semibold">{episode}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">OHIP-utánkövetés</dt>
          <dd className="font-semibold text-medical-primary">{status}</dd>
        </div>
        {anchor.deliveryDate && (
          <div>
            <dt className="text-xs text-slate-500">T1–T5 közös kezdőnapja</dt>
            <dd className="font-semibold">{huDate(anchor.deliveryDate)}</dd>
          </div>
        )}
        {!readOnly && !saving && !edited && !anchor.deliveryDate && (
          <div className="self-center sm:ml-auto">
            <dt className="sr-only">Művelet</dt>
            <dd>
              <button type="button" className="text-medical-primary underline" onClick={refresh}>
                Átadások frissítése
              </button>
            </dd>
          </div>
        )}
      </dl>
      {anchor.status === 'legacy' && (
        <p>Az eredeti mérési sorozat korábban használt kezdőnapját megőriztük.</p>
      )}
      {anchor.overrideReason && <p className="break-words">Az eltérés indoka · {anchor.overrideReason}</p>}
      {anchor.status === 'repair' && (
        <p>A javítás nem indít új követést. A kérdőívek az eredeti epizódban maradnak.</p>
      )}
      {anchor.status === 'waiting' && (
        <p>Az ideiglenes pótlás és a tervezett időpont nem indítja el a követést.</p>
      )}
      {anchor.status === 'partial' && (
        <p>
          Maradt át nem adott végleges pótlás. A követés csak külön orvosi indoklással indítható el korábban.
        </p>
      )}
      {anchor.status === 'historical' && (
        <p>A régi epizódhoz a dokumentált végleges átadás dátumát és a forrást kell megadni.</p>
      )}
      {!!anchor.devices.length && !anchor.deliveryDate && (
        <ul className="divide-y border-y dark:divide-slate-700 dark:border-slate-700">
          {anchor.devices.map((device) => (
            <li key={device.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span>
                {device.jaw === 'felso' ? 'Felső · ' : device.jaw === 'also' ? 'Alsó · ' : ''}
                {device.label}
              </span>
              <strong>{device.deliveredOn ? huDate(device.deliveredOn) : 'Átadásra vár'}</strong>
            </li>
          ))}
        </ul>
      )}
      {anchor.status === 'ready' && anchor.suggestedDate && (
        <p>
          A terv utolsó végleges pótlását <strong>{huDate(anchor.suggestedDate)}</strong> napján adták át. A
          megerősített dátumot későbbi kiegészítés vagy javítás nem módosítja.
        </p>
      )}
      {canConfirm && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1">
            <span>Az utánkövetés kezdőnapja</span>
            <input
              type="date"
              className="rounded-md border p-2 dark:bg-slate-950"
              max={clinicDateKey(new Date())}
              value={deliveryDate}
              disabled={saving}
              onChange={(event) => {
                const next = event.target.value;
                setDeliveryDate(next);
                const changed = next !== (anchor.suggestedDate ?? '');
                if (!changed) setReason('');
                onEditingChange(changed);
              }}
            />
          </label>
          {(override || !anchor.suggestedDate) && (
            <label className="grid min-w-0 flex-1 basis-60 gap-1">
              <span>Orvosi indoklás és forrás *</span>
              <input
                className="min-w-0 rounded-md border p-2 dark:bg-slate-950"
                value={reason}
                disabled={saving}
                onChange={(event) => {
                  setReason(event.target.value);
                  onEditingChange(override || !!event.target.value);
                }}
              />
            </label>
          )}
          <button
            type="button"
            className="btn-primary disabled:opacity-50"
            onClick={confirm}
            disabled={saving || !deliveryDate || (override && !reason.trim())}
          >
            {saving ? 'Mentés…' : 'Kezdőnap megerősítése'}
          </button>
          {edited && !saving && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setDeliveryDate(anchor.suggestedDate ?? '');
                setReason('');
                setError('');
                onEditingChange(false);
              }}
            >
              Mégse
            </button>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
    </section>
  );
}
