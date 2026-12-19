'use client';

import { useId, useState } from 'react';
import { useToast } from '@/contexts/ToastContext';
import type { FieldMap, Guide } from '@/lib/episode-clinical/guide';
import { annualLitres, normalizeHistory } from '@/lib/episode-clinical/history';
import type { HabitSubmission } from '@/lib/portal-habits';
import { conditions, exclusive, thinners, routes } from '@/lib/episode-clinical/history-options';
import { Choices } from './GuideChoices';

type Props = { g: Guide; update: (next: Guide) => void };
type Rows = 'bloodThinners' | 'allergies' | 'drinks';
const addStyle = 'py-2 text-sm font-semibold text-teal-700 dark:text-teal-300';
const rowStyle = 'grid min-w-0 items-end gap-3 rounded-xl border p-3 text-sm sm:grid-cols-2';

function markChanged(g: Guide, key: string) {
  delete g.missing[key];
  if (g.copies[key]) g.copies[key].decision = g.fields[key] ? 'changed' : 'skipped';
}

// Derived values may be present on older scalar-only records. Clear them only
// when this list is explicitly edited, including removal of its final item.
function writeRows({ g, update }: Props, key: Rows, rows: FieldMap[]) {
  const next = structuredClone(g);
  if (rows.length) next.rows[key] = rows;
  else delete next.rows[key];
  const summaries = {
    bloodThinners: ['drug'],
    allergies: ['allergy', 'allergen'],
    drinks: ['alcoholLitres'],
  }[key];
  for (const name of summaries) delete next.fields[name];
  const result = normalizeHistory(next);
  for (const name of summaries) markChanged(result, name);
  if (key === 'drinks') markChanged(result, 'alcohol');
  update(result);
}

function revised(rows: FieldMap[], row: FieldMap, patch: FieldMap) {
  return rows.map((r) => (r.id === row.id ? { ...r, ...patch } : r));
}

function Remove({ title, onRemove }: { title: string; onRemove: () => void }) {
  const { confirm } = useToast();
  return (
    <button
      type="button"
      className="justify-self-start py-1 text-sm text-red-700 underline dark:text-red-300"
      onClick={async () => {
        if (await confirm('Eltávolítod a megadott sort?')) onRemove();
      }}
    >
      {title}
    </button>
  );
}

export function PortalAnswer({
  submission,
  field,
}: {
  submission?: HabitSubmission;
  field: 'dohanyzasSzam' | 'alkoholfogyasztas';
}) {
  const value = submission?.answers[field];
  if (!submission || !value) return null;
  return (
    <aside className="rounded-lg border border-teal-500/60 px-3 py-2 text-sm [overflow-wrap:anywhere]">
      <div className="text-xs font-medium text-teal-800 dark:text-teal-300">
        Betegportál · {field === 'dohanyzasSzam' ? 'Dohányzás' : 'Alkoholfogyasztás'} · Ellenőrizendő
        betegközlés
      </div>
      <p className="mt-1 whitespace-pre-wrap">{value}</p>
    </aside>
  );
}

export function Comorbidities({ g, update }: Props) {
  const { confirm } = useToast();
  const values = (g.fields.comorbidities ?? '')
    .split(';')
    .map((v) => v.trim())
    .filter(Boolean);
  const known = values.filter((s) => conditions.includes(s) || exclusive.includes(s));
  const other = [...values.filter((s) => !known.includes(s)), g.fields.comorbidityOther]
    .filter(Boolean)
    .join('; ');
  if (other && !known.includes('Egyéb')) known.push('Egyéb');
  function write(selected: string[], text: string) {
    const next = structuredClone(g);
    if (selected.length) next.fields.comorbidities = selected.join('; ');
    else delete next.fields.comorbidities;
    if (text) next.fields.comorbidityOther = text;
    else delete next.fields.comorbidityOther;
    markChanged(next, 'comorbidities');
    update(next);
  }
  async function toggle(value: string) {
    const selectingNone = exclusive.includes(value);
    const newValues = known.includes(value)
      ? known.filter((n) => n !== value)
      : selectingNone
        ? [value]
        : [...known.filter((n) => !exclusive.includes(n)), value];
    const keepText = newValues.includes('Egyéb');
    if (
      ((other && !keepText) || (selectingNone && known.some((x) => conditions.includes(x)))) &&
      !(await confirm('Eltávolítod a korábban megadott társbetegségeket?'))
    )
      return;
    write(newValues, keepText ? other : '');
  }
  return (
    <fieldset id="guide-comorbidities" className="min-w-0 scroll-mt-32">
      <legend className="mb-2 text-sm font-semibold">Társbetegségek</legend>
      <div className="grid gap-x-3 sm:grid-cols-2">
        {[...conditions, ...exclusive].map((name) => (
          <label key={name} className="flex items-center gap-2 py-2 text-sm">
            <input
              type="checkbox"
              className="h-4 w-4 accent-teal-700"
              checked={known.includes(name)}
              onChange={() => void toggle(name)}
            />
            {name}
          </label>
        ))}
      </div>
      {known.includes('Egyéb') && (
        <label className="mt-1 block text-sm">
          Egyéb társbetegségek
          <input
            className="form-input mt-1"
            maxLength={10000}
            value={other}
            onChange={(e) => write(known, e.target.value)}
          />
        </label>
      )}
    </fieldset>
  );
}

export function BloodThinners(props: Props) {
  const { g } = props;
  const listId = 'medicines-' + useId().replace(/:/g, '');
  // Keep the first field ready to type without silently saving an empty medication.
  const [firstId] = useState(() => crypto.randomUUID());
  const rows = g.rows.bloodThinners?.length
    ? g.rows.bloodThinners
    : [{ id: firstId, name: g.fields.drug || '', route: '' }];
  const write = (value: FieldMap[]) => writeRows(props, 'bloodThinners', value);
  return (
    <div id="guide-drug" className="space-y-2 scroll-mt-32">
      <datalist id={listId}>
        {thinners.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <div id="guide-bloodThinners" className="space-y-2 scroll-mt-32">
        {rows.map((row, i) => (
          <fieldset key={row.id} className={rowStyle}>
            <legend className="px-1 text-sm font-semibold">{i + 1}. Vérhígító</legend>
            <label>
              Vérhígító neve
              <input
                className="form-input mt-1"
                list={listId}
                autoComplete="off"
                maxLength={10000}
                placeholder="Hatóanyag vagy készítmény neve"
                value={row.name || ''}
                onChange={(e) => write(revised(rows, row, { name: e.target.value }))}
              />
            </label>
            <label>
              Beadás módja
              <select
                className="form-input mt-1"
                value={row.route || ''}
                onChange={(e) => write(revised(rows, row, { route: e.target.value }))}
              >
                <option value="">Válassz…</option>
                {routes.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            {(rows.length > 1 || !!row.name || !!row.route) && (
              <Remove
                title="Vérhígító eltávolítása"
                onRemove={() => write(rows.filter((r) => r.id !== row.id))}
              />
            )}
          </fieldset>
        ))}
      </div>
      <button
        type="button"
        className={addStyle}
        disabled={rows.length >= 200 || !rows[rows.length - 1].name?.trim()}
        onClick={() => write([...rows, { id: crypto.randomUUID(), name: '', route: '' }])}
      >
        ＋ Vérhígító hozzáadása
      </button>
    </div>
  );
}

export function Allergies(props: Props & { setStatus: (value: string) => void }) {
  const { g, setStatus } = props;
  const [firstId] = useState(() => crypto.randomUUID());
  const status = g.fields.allergy;
  const legacy = ['Gyanú', 'Igazolt'].includes(status) || !!g.fields.allergen;
  const rows = g.rows.allergies?.length
    ? g.rows.allergies
    : legacy
      ? [{ id: firstId, name: g.fields.allergen || '', status: status || '', reaction: '' }]
      : [];
  const write = (value: FieldMap[]) => writeRows(props, 'allergies', value);
  return (
    <div id="guide-allergy" role="group" aria-label="Allergia vagy gyanú" className="space-y-2 scroll-mt-32">
      <div className="text-sm font-semibold">
        Allergia vagy gyanú{g.kind === 'full' && <span className="text-teal-700"> *</span>}
      </div>
      <Choices
        options={['Nem jelez allergiát', 'Nem ismert']}
        value={status === 'Nem jelez' ? 'Nem jelez allergiát' : status}
        onChange={(v) => setStatus(v === 'Nem jelez allergiát' ? 'Nem jelez' : v)}
      />
      <div id="guide-allergen" className="scroll-mt-32">
        <div id="guide-allergies" className="space-y-2 scroll-mt-32">
          {rows.map((row, i) => (
            <fieldset key={row.id} className={rowStyle}>
              <legend className="px-1 font-semibold">{i + 1}. Allergén</legend>
              <label>
                Allergén
                <input
                  className="form-input mt-1"
                  maxLength={10000}
                  value={row.name || ''}
                  onChange={(e) => write(revised(rows, row, { name: e.target.value }))}
                />
              </label>
              <div role="group" aria-label="Státusz" className="space-y-1">
                <div>Státusz</div>
                <Choices
                  options={['Gyanú', 'Igazolt']}
                  value={row.status}
                  onChange={(status) => write(revised(rows, row, { status }))}
                />
              </div>
              <label>
                Reakció (opcionális)
                <input
                  className="form-input mt-1"
                  maxLength={10000}
                  value={row.reaction || ''}
                  onChange={(e) => write(revised(rows, row, { reaction: e.target.value }))}
                />
              </label>
              <Remove
                title="Allergén eltávolítása"
                onRemove={() => write(rows.filter((r) => r.id !== row.id))}
              />
            </fieldset>
          ))}
        </div>
      </div>
      <button
        type="button"
        className={addStyle}
        disabled={rows.length >= 200}
        onClick={() => write([...rows, { id: crypto.randomUUID(), name: '', status: '', reaction: '' }])}
      >
        ＋ Allergén hozzáadása
      </button>
    </div>
  );
}

const presets: Record<string, [string, string, string]> = {
  beer: ['Sör', '500', '5'],
  wine: ['Bor', '150', '12'],
  spirit: ['Tömény', '40', '40'],
  other: ['Egyéb', '', ''],
};
const periods = { day: 'Naponta', week: 'Hetente', month: 'Havonta', year: 'Évente' };

export function AlcoholCalculator(props: Props & { chartEdit?: boolean }) {
  const Section = props.chartEdit ? 'section' : 'details';
  const Title = props.chartEdit ? 'h5' : 'summary';
  const rows = props.g.rows.drinks ?? [];
  const total = rows.length ? annualLitres(rows) : null;
  const write = (value: FieldMap[]) => writeRows(props, 'drinks', value);
  const period =
    props.g.fields.alcohol === 'Hetente' ? 'week' : props.g.fields.alcohol === 'Naponta' ? 'day' : 'year';
  return (
    <Section id="guide-drinks" className="scroll-mt-32 rounded-xl border p-3">
      <Title className={props.chartEdit ? "text-sm font-semibold" : "cursor-pointer text-sm font-semibold"}>
        Tiszta szesz évente
        {total != null && (
          <output className="ml-3 text-teal-700 dark:text-teal-300" aria-live="polite">
            {total > 0 && total < 0.01
              ? '< 0,01'
              : total.toLocaleString('hu-HU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
            l/év
          </output>
        )}
        {rows.length > 0 && total == null && (
          <span className="ml-2 text-amber-700 dark:text-amber-300">Hiányos adatok</span>
        )}
      </Title>
      <div className="mt-2 space-y-3">
        {rows.map((row, i) => (
          <fieldset
            key={row.id}
            className="grid min-w-0 items-end gap-2 border-t pt-2 text-sm sm:grid-cols-2 xl:grid-cols-5"
          >
            <legend className="px-1 text-xs">{i + 1}. ital</legend>
            <label>
              Ital
              <select
                className="form-input mt-1"
                value={row.kind || ''}
                onChange={(e) => {
                  const kind = e.target.value;
                  const [, ml, abv] = presets[kind];
                  write(revised(rows, row, { kind, ml, abv }));
                }}
              >
                <option value="" disabled>
                  Válassz…
                </option>
                {Object.entries(presets).map(([v, [text]]) => (
                  <option key={v} value={v}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            {(
              [
                ['ml', 'Adag (ml)'],
                ['abv', 'Alkohol (%)'],
                ['count', 'Adagok'],
              ] as const
            ).map(([key, title]) => (
              <label key={key}>
                {title}
                <input
                  className="form-input mt-1"
                  inputMode="decimal"
                  maxLength={9}
                  value={row[key] || ''}
                  onChange={(e) => write(revised(rows, row, { [key]: e.target.value }))}
                />
              </label>
            ))}
            <label>
              Időszak
              <select
                className="form-input mt-1"
                value={row.period || ''}
                onChange={(e) => write(revised(rows, row, { period: e.target.value }))}
              >
                {Object.entries(periods).map(([v, text]) => (
                  <option key={v} value={v}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
            <Remove title="Ital eltávolítása" onRemove={() => write(rows.filter((r) => r.id !== row.id))} />
          </fieldset>
        ))}
        {rows.length > 0 && total == null && (
          <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
            A becsléshez minden italnál válassz típust, adj meg pozitív adagot, 0–100% alkoholtartalmat és
            legalább 0 adagot az időszakra.
          </p>
        )}
        <button
          type="button"
          className={addStyle}
          disabled={rows.length >= 200}
          onClick={() =>
            write([...rows, { id: crypto.randomUUID(), kind: '', ml: '', abv: '', count: '', period }])
          }
        >
          ＋ {rows.length ? 'Másik ital' : 'Ital hozzáadása'}
        </button>
      </div>
    </Section>
  );
}
