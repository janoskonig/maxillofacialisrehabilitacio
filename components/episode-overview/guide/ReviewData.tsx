'use client';
import { useState } from 'react';
import {
  effectiveTNMText, labels, statuses, fdi, transferable, type FieldMap, type Guide, type Review,
} from '@/lib/episode-clinical/guide';
import { allergySummary } from '@/lib/episode-clinical/history';
import {
  eligibleCopyTarget,
  copyItem,
  decide,
  hasValue,
  drugRow,
  copyAllowed,
  type Packet,
} from '@/lib/episode-clinical/guide-data';
import { columns, rowLabels } from './HistoryFields';

const outcome = {
  pending: 'Ellenőrizendő',
  changed: 'Módosítva',
  confirmed: 'Megerősítve',
  skipped: 'Kihagyva',
};
const title = (key: string) =>
  labels[key as keyof typeof labels] ??
  (key === 'plan'
    ? 'Kezelési terv'
    : key.startsWith('tooth')
      ? 'Foghely ' + key.slice(5)
      : (rowLabels[drugRow(key)?.key ?? ''] ?? key));
const sourceLabel = (r: Review) =>
  r.effectiveOn + ' · ' + r.content.reason + ' · ' + r.version + '. változat · ' + r.episodeId.slice(0, 8);
const drugValue = (row?: Record<string, string>) =>
  Object.entries(row ?? {})
    .filter(([k, v]) => v && k !== 'id' && k !== 'components')
    .map(([, v]) => v)
    .join(' · ');
const drinkTypes = new Map([['beer', 'Sör'], ['wine', 'Bor'], ['spirit', 'Tömény ital'], ['other', 'Egyéb']]);
const periods = new Map([['day', 'Nap'], ['week', 'Hét'], ['month', 'Hónap'], ['year', 'Év']]);
function rowTitle(key: string, row: FieldMap) {
  return key === 'surgeries' && row.category === 'oncology' ? labels.operation : rowLabels[key] ?? key;
}
function rowSummary(key: string, row: FieldMap) {
  const entries = Object.entries(row)
    .filter(([name, value]) => {
      if (!value || name === 'id' || name === 'components') return false;
      if (key === 'surgeries' && name === 'category' && value === 'oncology') return false;
      return key !== 'tnm' || !/^[TNM](Prefix)?$/.test(name);
    })
    .map(([name, raw]) => {
      const label = columns[key]?.find((c) => c[0] === name)?.[1] ?? name;
      const value = key === 'drinks' && name === 'kind' ? drinkTypes.get(raw) :
        key === 'drinks' && name === 'period' ? periods.get(raw) : raw;
      return label + ' – ' + (value ?? raw);
    });
  if (key === 'tnm') {
    const text = effectiveTNMText(row);
    if (text !== (row.original ?? '').trim()) entries.push('Szerkesztett jelölés – ' + (text || '—'));
  }
  return entries.join(' · ');
}
function display(g: Guide, k: string, transfer = true) {
  const drug = drugRow(k);
  if (drug) return drugValue(g.rows[drug.key]?.find((r) => r.id === drug.id));
  if (k.startsWith('tooth')) return statuses[g.teeth[k.slice(5)]?.status];
  if (k === 'smoker')
    return [g.fields.smoker, ...g.smoking.map((s) => s.daily + ' szál/nap × ' + s.years + ' év')].join(' · ');
  if (transfer) {
    if (k === 'comorbidities') return [g.fields[k], g.fields.comorbidityOther].filter(Boolean).join(' · ');
    if (k === 'allergy' && g.rows.allergies?.length) return allergySummary(g) || g.fields.allergy;
    if (k === 'drug' && g.rows.bloodThinners?.length)
      return g.rows.bloodThinners.map((r) => rowSummary('bloodThinners', r)).join(' / ');
    if (k === 'alcohol' && g.rows.drinks?.length)
      return [
        g.fields.alcohol,
        g.fields.alcoholLitres && g.fields.alcoholLitres + ' liter tiszta szesz/év',
        ...g.rows.drinks.map((r) => rowSummary('drinks', r)),
      ].filter(Boolean).join(' · ');
  }
  return g.fields[k];
}
function RecordedPlan({ value, label }: { value: Pick<Guide, 'plan' | 'steps'>; label: string }) {
  if (!value.plan && !value.steps.length) return null;
  return (
    <div className="space-y-1">
      <strong>{label}</strong>
      {value.plan && <p className="whitespace-pre-line">{value.plan}</p>}
      {value.steps.map((x) => (
        <p key={x.id}>
          {[x.tooth, x.label, x.wait && x.wait + ' nap', x.prosthesisId?.slice(0, 8)]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ))}
    </div>
  );
}

export function Findings({ g, historical = false }: { g: Guide; historical?: boolean }) {
  const copies = Object.entries(g.copies).filter(([k]) => historical || copyAllowed(k));
  return (
    <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
      <dl className="grid gap-3 sm:grid-cols-2">
        {Object.keys(g.fields)
          .filter((k) => g.fields[k] &&
            !(k === 'drug' && g.rows.bloodThinners?.length) &&
            !(['allergy', 'allergen'].includes(k) && g.rows.allergies?.some((r) => r.name?.trim())))
          .map((k) => (
            <div key={k}>
              <dt className="text-xs text-slate-500">{title(k)}</dt>
              <dd>
                {display(g, k, false)}
                {k === 'smoker' && g.packYears != null ? ' · ' + g.packYears + ' csomagév' : ''}
              </dd>
            </div>
          ))}
        {Object.entries(g.missing).map(([k, m]) => (
          <div key={k}>
            <dt>{title(k)}</dt>
            <dd>
              {m === 'refused' ? 'Nem kívánt válaszolni' : m === 'na' ? 'Nem alkalmazható' : 'Nem kérdezték'}
            </dd>
          </div>
        ))}
      </dl>
      {Object.entries(g.rows).map(([k, rs]) =>
        rs.map((r, i) => (
          <div className="rounded-lg border p-3" key={r.id}>
            <strong>
              {rowTitle(k, r)} · {i + 1}
            </strong>
            <div>{rowSummary(k, r)}</div>
          </div>
        )),
      )}
      {!!Object.keys(g.teeth).length && (
        <p>
          {fdi
            .filter((n) => !!g.teeth[n])
            .map(
              (n) =>
                n +
                ' ' +
                statuses[g.teeth[n].status] +
                (g.teeth[n].reason ? ' (' + g.teeth[n].reason + ')' : ''),
            )
            .join(' · ')}
        </p>
      )}
      {g.unchanged && <p>Változatlan állapot · {g.baselineReviewId?.slice(0, 8)}</p>}
      {historical && <RecordedPlan value={g} label="A vizsgálatkor rögzített kezelési terv" />}
      {historical && g.legacyPlanDraft && (
        <RecordedPlan value={g.legacyPlanDraft} label="Korábbi tervpiszkozat · nem véglegesített terv" />
      )}
      {g.interventions.map((x) => (
        <p key={x.id}>
          Elvégzett ·{' '}
          {[x.procedure, x.result, x.note, x.prosthesisId?.slice(0, 8)].filter(Boolean).join(' · ')}
        </p>
      ))}
      {!!copies.length && (
        <details>
          <summary>Átemelések és döntések</summary>
          {copies.map(([k, c]) => (
            <div key={k}>
              {title(k)} · {outcome[c.decision]} · {c.source.slice(0, 8)} ·{' '}
              {c.at && new Date(c.at).toLocaleString('hu-HU')} · {c.by?.slice(0, 8)}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
export function EventHistory({ reviews }: { reviews: Review[] }) {
  const seen = new Set<string>();
  const events = reviews.flatMap((r) => {
    const g = r.content.guided;
    const list: string[] = [];
    if (g) {
      for (const k of ['injury', 'accident', 'defects', 'syndromeName', 'site', 'tumourSide', 'histology', 'diagnosed', 'relapseDay', 'relapseSite'])
        if (g.fields[k]) list.push(title(k) + ' · ' + g.fields[k]);
      if (g.fields.relapse === 'Igen' && !g.rows.relapses?.length) list.push('Recidíva történt');
      if (g.fields.irradiation === 'Igen' || g.fields.newRadiation === 'Igen')
        list.push('Kapott sugárkezelést');
      if (g.fields.operation === 'Igen' || g.fields.newOperation === 'Igen')
        list.push('Daganatsebészeti műtét történt');
      for (const k of ['tnm', 'relapses', 'radiation', 'accidents', 'surgeries'])
        for (const row of g.rows[k] ?? []) {
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          list.push(rowTitle(k, row) + ' · ' + rowSummary(k, row));
        }
      const teeth = Object.keys(g.teeth).filter((n) => g.teeth[n].status === 'absent');
      if (teeth.length) list.push('Fogcsírahiány · ' + teeth.join(', '));
    } else {
      if (r.content.anamnesis.radioterapia)
        list.push('Korábban jelzett sugárkezelés · ' + (r.content.anamnesis.radioterapiaDozis ?? ''));
      for (const op of r.content.surgeries)
        if (!seen.has(op.id)) {
          seen.add(op.id);
          list.push(op.procedure);
        }
    }
    return list.length
      ? [
          <div key={r.id}>
            <strong>{sourceLabel(r)}</strong>
            {list.map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>,
        ]
      : [];
  });
  return events.length ? (
    <div className="space-y-2 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800">
      <h4 className="font-bold">Dokumentált előzmények</h4>
      {events}
    </div>
  ) : null;
}
export function Transfer({
  p,
  reviews,
  onChange,
}: {
  p: Packet;
  reviews: Review[];
  onChange: (x: Packet) => void;
}) {
  const [id, select] = useState('');
  const g = p.guide,
    step = p.step;
  if (step !== 1 && step !== 2) return null;
  const sources = reviews.flatMap((review) => {
    const prev = review.content.guided;
    if (!prev) return [];
    const keys = step === 2
      ? fdi.map((n) => 'tooth' + n)
      : [
          ...transferable,
          ...['mronjDrugs', 'medication'].flatMap((k) => prev.rows[k]?.map((x) => k + '_' + x.id) ?? []),
        ];
    const available = keys.filter(
      (k) =>
        !(k === 'allergen' && prev.rows.allergies?.length) &&
        hasValue(prev, k) &&
        eligibleCopyTarget(g, k) &&
        !hasValue(g, k) &&
        (!k.startsWith('tooth') || !['absent', 'blocked'].includes(prev.teeth[k.slice(5)].status)),
    );
    return available.length ? [{ review, prev, available }] : [];
  });
  const source = id ? sources.find((s) => s.review.id === id) : sources[0];
  const selected = Object.keys(g.copies).filter((k) => copyAllowed(k) && k.startsWith('tooth') === (step === 2));
  const pending = selected.filter((k) => g.copies[k].decision === 'pending');
  const copy = (list: string[]) => {
    if (!source) return;
    select(source.review.id);
    const guide = list.reduce((next, k) => copyItem(next, source.prev, source.review.id, k), g);
    onChange({ ...p, guide });
  };
  const skip = (ks: string[]) =>
    onChange({ ...p, guide: ks.reduce((next, k) => decide(next, k, 'skipped'), g) });
  const optional = pending.filter((k) => !['allergy', 'anticoagulant'].includes(k));
  if (!sources.length && !selected.length) return null;
  return (
    <div className="space-y-2 rounded-xl border border-blue-200 p-3 text-sm">
      {!!sources.length && (
        <details>
          <summary className="cursor-pointer font-semibold text-blue-800 dark:text-blue-300">
            Korábbi lelet megtekintése és átemelés
          </summary>
          <select
            aria-label="Forráslelet"
            className="form-input my-3"
            value={source?.review.id ?? ''}
            onChange={(e) => select(e.target.value)}
          >
            {!source && <option value="" disabled>Válassz másik forrásleletet</option>}
            {sources.map(({ review }) => (
              <option key={review.id} value={review.id}>
                {sourceLabel(review)}
              </option>
            ))}
          </select>
          {source && (
            <>
              <p>{source.review.content.anamnesis.diagnozis}</p>
              <details className="my-2">
                <summary className="cursor-pointer">A forrás tartalma</summary>
                <Findings g={source.prev} />
              </details>
              {step === 2 && (
                <button type="button" className="btn-secondary" onClick={() => copy(source.available)}>
                  Üres foghelyekre átemelés ({source.available.length})
                </button>
              )}
              {source.available.map((k) => (
                <div key={k} className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
                  <span>
                    {title(k)} · {display(source.prev, k)}
                  </span>
                  <button type="button" className="text-teal-700 underline" onClick={() => copy([k])}>
                    Átemelés
                  </button>
                </div>
              ))}
            </>
          )}
        </details>
      )}
      {selected.length > 0 && (
        <details open={step !== 2 && pending.length > 0}>
          <summary className="cursor-pointer">Átemelt adatok · {pending.length} ellenőrizendő</summary>
          {selected.map((k) => {
            const c = g.copies[k],
              src = reviews.find((r) => r.id === c.source);
            return (
              <div className="space-y-1 border-t py-2" key={k}>
                <p>
                  {title(k)} · {outcome[c.decision]} · {src?.effectiveOn}
                </p>
                {src?.content.guided && (
                  <p>
                    {display(src.content.guided, k)}
                    {c.decision === 'changed' ? ' → ' + display(g, k) : ''}
                  </p>
                )}
                {(c.decision === 'pending' || (!src && c.decision !== 'skipped')) && (
                  <div className="flex gap-3">
                    {src && (
                      <button
                        type="button"
                        className="font-semibold text-teal-700"
                        onClick={() => onChange({ ...p, guide: decide(g, k, 'confirmed') })}
                      >
                        Változatlan
                      </button>
                    )}
                    <button type="button" className="underline" onClick={() => skip([k])}>
                      Kihagyás
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {step === 1 && optional.length > 1 && (
            <button type="button" className="underline" onClick={() => skip(optional)}>
              Függő opcionális másolatok kihagyása
            </button>
          )}
        </details>
      )}
    </div>
  );
}
