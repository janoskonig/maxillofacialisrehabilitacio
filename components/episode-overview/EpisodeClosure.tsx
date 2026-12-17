'use client';

import { useEffect, useState } from 'react';
import { budapestToday } from '@/lib/aftercare/model';
import Link from 'next/link';
import { episodeOhipHref } from '@/lib/episode-overview';
import type { ClinicalWorkspace, ClosurePreview } from '@/lib/prosthesis-lifecycle/service';
import {
  closureGoals,
  closureOutcome,
  closureDecisionsSchema,
  closureLabels,
  failureReasons,
  type GoalDecision,
  type ClosureOutcome,
  type FailureReason,
} from '@/lib/prosthesis-lifecycle/closure';
import { formInput, primaryButton, secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';

interface Props {
  data: ClinicalWorkspace;
  patientId: string;
  episodeId: string;
  canEdit: boolean;
  disabled: boolean;
  onSaved: () => Promise<void>;
  onStateChange: (value: { dirty: boolean; saving: boolean }) => void;
}

export function EpisodeClosure({
  data,
  patientId,
  episodeId,
  canEdit,
  disabled,
  onSaved,
  onStateChange,
}: Props) {
  const [choices, setChoices] = useState<GoalDecision[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [occurredOn, setDay] = useState(budapestToday);
  const [requestKey, setKey] = useState('');
  const [reviewed, setReviewed] = useState<ClosurePreview | null>(null);
  const [stale, setStale] = useState(false);
  const active = choices.length > 0;
  const preview: ClosurePreview | undefined = data.closurePreviews?.[episodeId];
  useEffect(() => {
    onStateChange({ dirty: active, saving });
  }, [active, saving, onStateChange]);
  useEffect(() => () => onStateChange({ dirty: false, saving: false }), [onStateChange]);
  const closed = data.closures?.find((r) => r.episode_id === episodeId);
  if (closed?.outcome)
    return (
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-700 dark:bg-slate-950">
        <h3 className="font-semibold">
          Lezárás eredménye · {closureLabels[closed.outcome as ClosureOutcome]}
        </h3>
        {closed.goal_outcomes?.map((g: GoalDecision & { label: string }) => (
          <div className="rounded-lg border p-3" key={g.kind + g.id}>
            <p className="font-medium">{g.label}</p>
            <p
              className={
                g.fulfilled ? 'text-teal-700 dark:text-teal-300' : 'text-amber-800 dark:text-amber-200'
              }
            >
              {g.fulfilled ? 'Teljesült' : 'Nem teljesült'}
              {g.reason && ' · ' + failureReasons[g.reason]}
              {g.detail && ' · ' + g.detail}
            </p>
          </div>
        ))}
        <Link
          className="inline-block py-2 font-medium underline"
          href={episodeOhipHref(patientId, episodeId)}
        >
          Az epizód OHIP-14 utánkövetése
        </Link>
      </section>
    );
  if (!canEdit) return null;
  const goals = closureGoals(episodeId, {
    devices: data.prostheses,
    repairs: data.repairs,
    events: data.events.filter((e) => e.episode_id === episodeId),
  });
  const outcome = closureOutcome(choices);
  const changed = () => {
    setKey(crypto.randomUUID());
    setError('');
  };
  function begin() {
    changed();
    setReviewed(preview ?? null);
    setStale(false);
    setDay(budapestToday());
    setChoices(goals.map(({ kind, id, evidenceId }) => ({ kind, id, fulfilled: !!evidenceId })));
  }
  function update(i: number, item: GoalDecision) {
    changed();
    setChoices((previous) => previous.map((choice, index) => (index === i ? item : choice)));
  }
  async function save() {
    if (saving || disabled || stale || !reviewed || reviewed.revision !== preview?.revision) return;
    const valid = closureDecisionsSchema.safeParse(choices);
    if (!valid.success) {
      setError(valid.error.issues[0].message);
      return;
    }
    setSaving(true);
    setError('');
    try {
      const response = await fetch('/api/patients/' + patientId + '/prosthesis-lifecycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'close_episode',
          episodeId,
          revision: reviewed.revision,
          requestKey,
          occurredOn,
          source: 'Orvosi lezárás',
          confirmed: true,
          outcome,
          goals: valid.data,
        }),
      });
      if (response.status === 409) setStale(true);
      if (!response.ok) throw new Error((await response.json()).error || 'Az epizódot nem sikerült lezárni.');
      await onSaved();
      setChoices([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  if (!active)
    return (
      <button type="button" className={secondaryButton} disabled={disabled || !preview} onClick={begin}>
        Epizód lezárása
      </button>
    );
  return (
    <form
      className="space-y-3 rounded-xl border bg-white p-4 text-sm dark:bg-slate-950"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3 className="font-semibold">Az epizód lezárása</h3>
      <p>Ellenőrizd a célok teljesülését. A lezárás után a kezelés adatai csak olvashatók.</p>
      {reviewed?.draftVersion && (
        <p className="rounded-lg bg-amber-50 p-3 text-amber-900">
          Ebben az epizódban van egy félbehagyott vizsgálat. Lezárás után a piszkozat megtekinthető marad, de
          már nem véglegesíthető.
        </p>
      )}
      {error && (
        <p role="alert" className="text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {(stale || reviewed?.revision !== preview?.revision) && (
        <div className="space-y-2 rounded-lg bg-amber-50 p-3 text-amber-900">
          <p>
            Az eredmény mentéséhez újra át kell nézned a célokat. Frissítéskor a mostani választásokat
            elvetjük.
          </p>
          <button
            type="button"
            className={secondaryButton}
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSaved();
                setChoices([]);
                setStale(false);
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setSaving(false);
              }
            }}
          >
            Epizód frissítése
          </button>
        </div>
      )}
      <fieldset
        disabled={disabled || saving || stale || reviewed?.revision !== preview?.revision}
        className="space-y-3"
      >
        {choices.map((g, i) => (
          <div className="space-y-2 rounded-lg border p-3" key={g.kind + g.id}>
            <label className="block font-medium">
              {goals.find((t) => t.id === g.id && t.kind === g.kind)?.label}
              <select
                className={formInput}
                value={g.fulfilled ? 'yes' : 'no'}
                onChange={(e) => update(i, { id: g.id, kind: g.kind, fulfilled: e.target.value === 'yes' })}
              >
                <option value="yes">Teljesült</option>
                <option value="no">Nem teljesült</option>
              </select>
            </label>
            {!g.fulfilled && (
              <label className="block">
                Miért nem teljesült?
                <select
                  required
                  className={formInput}
                  value={g.reason ?? ''}
                  onChange={(e) =>
                    update(i, { ...g, reason: e.target.value as FailureReason, detail: undefined })
                  }
                >
                  <option value="">Válassz indokot</option>
                  {Object.entries(failureReasons).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {g.reason === 'other' && (
              <label className="block">
                Egyéb indok
                <textarea
                  required
                  maxLength={2000}
                  className={formInput}
                  value={g.detail ?? ''}
                  onChange={(e) => update(i, { ...g, detail: e.target.value })}
                />
              </label>
            )}
          </div>
        ))}
        <label className="block max-w-xs">
          Lezárás napja
          <input
            required
            type="date"
            className={formInput}
            min={reviewed?.earliestDay}
            max={budapestToday()}
            value={occurredOn}
            onChange={(e) => {
              changed();
              setDay(e.target.value);
            }}
          />
        </label>
        <p>
          Javasolt eredmény · <strong>{closureLabels[outcome]}</strong>
        </p>
        <button className={primaryButton} type="submit">
          {saving ? 'Mentés…' : 'Eredmény megerősítése és lezárás'}
        </button>
      </fieldset>
      <button className={secondaryButton} type="button" disabled={saving} onClick={() => setChoices([])}>
        Mégse
      </button>
    </form>
  );
}
