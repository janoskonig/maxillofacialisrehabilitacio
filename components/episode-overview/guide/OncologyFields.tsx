'use client';

import { useState, type ReactNode } from 'react';
import { useToast } from '@/contexts/ToastContext';
import { REASON_VALUES } from '@/lib/types/episode';
import {
  activeReviews, facts, labels, editTNM, editTNMText, effectiveTNMText, parseTNM,
  type FieldMap, type Guide, type Review,
} from '@/lib/episode-clinical/guide';
import {
  sites, histologies, procedures, tumourSides, relapseTypes, regions, neckSides, reconstructions,
} from '@/lib/episode-clinical/oncology-options';
import { Choices } from './GuideChoices';
import { OncologyLookup } from './OncologyLookup';

const yes = ['Igen', 'Nem', 'Nem ismert'];
const dateHint = 'ÉÉÉÉ, ÉÉÉÉ-HH vagy ÉÉÉÉ-HH-NN';
const tumourFields = [
  'site', 'histology', 'diagnosed', 'tumourSide', 'relapse', 'relapseDay', 'relapseSite',
  'operation', 'newOperation', 'irradiation', 'newRadiation', 'chemo',
];
const tumourRows = ['tnm', 'relapses', 'radiation', 'medication'];
const rowTitles: Record<string, string> = {
  tnm: 'TNM-besorolás', relapses: 'Recidíva', radiation: 'Sugárkezelés',
  medication: 'Onkológiai gyógyszeres kezelés', surgeries: 'Daganatsebészeti műtét',
};
const isOncology = (row: FieldMap) => row.category === 'oncology';
const isFlap = (value?: string) => value?.includes('lebeny') || value?.includes('Egyéb');

type Props = {
  chartEdit?: boolean;
  g: Guide;
  reviews: Review[];
  update: (next: Guide) => void;
  field: (name: string, options?: string[], required?: boolean, title?: string, multi?: boolean) => ReactNode;
  collection: (name: string) => ReactNode;
};

function TextField({ title, value = '', onChange, date, name }: {
  title: string; value?: string; onChange: (value: string) => void; date?: boolean; name?: string;
}) {
  return (
    <label id={name && 'guide-' + name} className="block min-w-0 space-y-1 text-sm">
      <span className="block font-semibold">{title}</span>
      <input className="form-input" id={name && 'input-' + name} aria-label={title} value={value}
        placeholder={date ? dateHint : undefined} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Options({ title, name, value, options, onChange, multi, required }: {
  title: string; name?: string; value?: string; options: string[]; onChange: (v: string) => void;
  multi?: boolean; required?: boolean;
}) {
  return (
    <div id={name && 'guide-' + name} role="group" aria-label={title} className="space-y-2 sm:col-span-2">
      <div className="text-sm font-semibold">
        {title}{required && <span className="text-teal-700"> *</span>}
      </div>
      <Choices options={options} value={value} onChange={onChange} multi={multi} />
    </div>
  );
}

interface RowProps { chartEdit?: boolean; row: FieldMap; edit: (row: FieldMap) => void }

function TnmFields({ row, edit, chartEdit }: RowProps) {
  const Section = chartEdit ? 'section' : 'details';
  const report = parseTNM(row.original ?? '');
  const axes = ['T', 'N', 'M'];
  const hasOverrides = axes.some((k) => row[k] != null || row[k + 'Prefix'] != null);
  return (
    <>
      <TextField title="Eredeti TNM-jelölés" value={row.original} onChange={(v) => edit(editTNMText(row, v))} />
      <TextField title="Dátum vagy év" date value={row.date} onChange={(date) => edit({ ...row, date })} />
      <div className="space-y-1 break-words text-sm sm:col-span-2">
        <p>Felismert jelölés · {report.parts.map((x) => x.raw).join(' · ') || '—'}</p>
        {report.unparsed && <p className="text-amber-800 dark:text-amber-300">Ellenőrizendő rész · {report.unparsed}</p>}
        {hasOverrides && <p className="font-semibold">Kézzel pontosított jelölés · {effectiveTNMText(row) || '—'}</p>}
      </div>
      <Section className="sm:col-span-2">
        {!chartEdit && <summary className="cursor-pointer text-sm font-semibold text-teal-700 dark:text-teal-300">
          Részletes szerkesztés, kiadás és forrás
        </summary>}
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {axes.map((axis) => {
            const part = report.parts.find((p) => p.axis === axis);
            return (
              <div key={axis} className="min-w-0">
                <div className="mb-1 text-sm">{axis} kategória</div>
                <div className="flex gap-1">
                  <select aria-label={axis + ' előtag'} className="form-input !w-16 shrink-0"
                    value={row[axis + 'Prefix'] ?? part?.prefix ?? ''}
                    onChange={(e) => edit(editTNM(row, axis, e.target.value, true))}>
                    {['', 'c', 'p', 'yc', 'yp', 'r'].map((x) => <option key={x} value={x}>{x || '–'}</option>)}
                  </select>
                  <input aria-label={axis + ' kategória és alkategória'} className="form-input min-w-0" placeholder={axis}
                    value={row[axis] ?? (part ? axis + part.category + part.suffix : '')}
                    onChange={(e) => edit(editTNM(row, axis, e.target.value, false))} />
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <TextField title="Kiadás" value={row.edition} onChange={(edition) => edit({ ...row, edition })} />
          {!chartEdit && <TextField title="Forrás" value={row.source} onChange={(source) => edit({ ...row, source })} />}
        </div>
        {hasOverrides && <p className="mt-2 text-sm">Az eredeti szöveg átírásával a kézi pontosítások törlődnek.</p>}
      </Section>
    </>
  );
}

function OperationFields({ row, edit, chartEdit }: RowProps) {
  const { confirm } = useToast();
  const change = (key: string) => (v: string) => edit({ ...row, [key]: v });
  async function setReconstruction(value: string) {
    if (row.flap && !isFlap(value)) {
      if (!(await confirm('A lebeny megnevezése is törlődik. Folytatod?'))) return;
      edit({ ...row, reconstruction: value, flap: '' });
    } else change('reconstruction')(value);
  }
  return (
    <>
      <OncologyLookup title="Műtét megnevezése / leírása" value={row.procedure} groups={procedures} onChange={change('procedure')} />
      <TextField title="Időpont vagy év" date value={row.day} onChange={change('day')} />
      <Options title="Érintett anatómiai régió" multi options={regions} value={row.region} onChange={change('region')} />
      <Options title="Oldaliság" options={tumourSides} value={row.side} onChange={change('side')} />
      <Options title="Nyaki blokkdisszekció" options={neckSides} value={row.neck} onChange={change('neck')} />
      <Options title="Rekonstrukció" multi options={reconstructions} value={row.reconstruction} onChange={setReconstruction} />
      {(isFlap(row.reconstruction) || row.flap) && <TextField title="Lebeny neve" value={row.flap} onChange={change('flap')} />}
      {chartEdit && <TextField title="Indikáció" value={row.indication} onChange={change('indication')} />}
      <TextField title="Intézmény" value={row.institution} onChange={change('institution')} />
    </>
  );
}

function RepeatedRows({ kind, rows, write, chartEdit }: {
  chartEdit?: boolean;
  kind: 'tnm' | 'surgeries' | 'relapses';
  rows: FieldMap[];
  write: (next: FieldMap[]) => void;
}) {
  const { confirm } = useToast();
  const operation = kind === 'surgeries';
  const emptyRow = (): FieldMap => operation
    ? { id: crypto.randomUUID(), category: 'oncology' }
    : { id: crypto.randomUUID() };
  // Selecting "Igen" opens a form without committing an empty operation.
  const [placeholder] = useState(emptyRow);
  const items = rows.length || (kind === 'tnm' && !chartEdit) ? rows : [placeholder];
  const addLabel = operation ? 'További műtét' : kind === 'tnm' ? 'TNM-besorolás' : 'További recidíva';
  return (
    <div id={operation ? 'guide-operationSurgeries' : 'guide-' + kind} className="space-y-3">
      {items.map((row, i) => {
        const edit = (next: FieldMap) => write(items.map((item) => item.id === row.id ? next : item));
        return (
          <fieldset key={row.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
            <legend className="px-1 text-sm font-bold">{i + 1}. {rowTitles[kind]}</legend>
            {kind === 'tnm' ? <TnmFields chartEdit={chartEdit} row={row} edit={edit} /> : operation ? (
              <OperationFields chartEdit={chartEdit} row={row} edit={edit} />
            ) : (
              <>
                <TextField title="Recidíva időpontja" date value={row.day} onChange={(day) => edit({ ...row, day })} />
                <OncologyLookup title="Recidíva lokalizációja" value={row.site} groups={sites} onChange={(site) => edit({ ...row, site })} />
                <Options title="Recidíva típusa" options={relapseTypes} value={row.type} onChange={(type) => edit({ ...row, type })} />
              </>
            )}
            {rows.length > 0 && (
              <button type="button" className="justify-self-start text-sm text-red-700 underline dark:text-red-300"
                onClick={async () => {
                  if (await confirm('Eltávolítod a megadott sort?')) write(rows.filter((item) => item.id !== row.id));
                }}>
                Sor eltávolítása
              </button>
            )}
          </fieldset>
        );
      })}
      {((kind === 'tnm' && !chartEdit) || rows.length > 0) && (
        <button type="button" className="text-sm font-semibold text-teal-700 dark:text-teal-300"
          disabled={rows.length >= 200} onClick={() => write([...rows, emptyRow()])}>
          ＋ {addLabel} hozzáadása
        </button>
      )}
    </div>
  );
}

export function OncologyFields({ g, reviews, update, field, collection, chartEdit }: Props) {
  const { confirm } = useToast();
  const f = g.fields;
  const h = facts(g, reviews);
  const required = g.kind === 'full' && g.reason === REASON_VALUES[2];
  const operationKey = h.operation ? 'newOperation' : 'operation';
  const surgeries = (g.rows.surgeries ?? []).filter(isOncology);
  const tumours = activeReviews(reviews)
    .filter((r) => r.content.guided?.tumourId)
    .filter((r, i, a) => a.findIndex((x) => x.content.guided?.tumourId === r.content.guided?.tumourId) === i);
  const [legacyId] = useState(() => crypto.randomUUID());
  const relapses = g.rows.relapses ?? [];
  const hasLegacy = !!(f.relapseDay || f.relapseSite);
  // A legacy draft may contain only a single event. Migrate it on explicit edit, never on view.
  const events = hasLegacy && !relapses.some((r) =>
      (r.day ?? '') === (f.relapseDay ?? '') && (r.site ?? '') === (f.relapseSite ?? ''))
    ? [{ id: legacyId, day: f.relapseDay ?? '', site: f.relapseSite ?? '' }, ...relapses]
    : relapses;
  function set(key: string) {
    return (value: string) => {
      const next = structuredClone(g);
      next.fields[key] = value;
      delete next.missing[key];
      update(next);
    };
  }
  function clearLegacy(next: Guide) {
    for (const k of ['relapseDay', 'relapseSite']) {
      delete next.fields[k];
      delete next.missing[k];
    }
  }
  function writeRows(key: string, rows: FieldMap[]) {
    const next = structuredClone(g);
    if (key === 'relapses') {
      clearLegacy(next);
      next.fields.relapse = 'Igen';
      delete next.missing.relapse;
    }
    if (key === 'surgeries') {
      // Preserve the IDs and order of all other surgeries, including untagged historical rows.
      const all = g.rows.surgeries ?? [];
      const replacements = new Map(rows.map((row) => [row.id, row]));
      const kept = all.flatMap((row) => {
        if (!isOncology(row)) return [row];
        const changed = replacements.get(row.id);
        replacements.delete(row.id);
        return changed ? [changed] : [];
      });
      next.rows.surgeries = [...kept, ...Array.from(replacements.values())];
      next.fields[operationKey] = 'Igen';
      delete next.missing[operationKey];
    } else next.rows[key] = rows;
    update(next);
  }
  async function answer(key: string, value: string) {
    const recurrence = key === 'relapse';
    const rows = recurrence ? events : surgeries;
    const next = structuredClone(g);
    if (value !== 'Igen' && rows.length) {
      const what = recurrence ? 'recidíva' : 'daganatsebészeti műtét';
      if (!(await confirm('A mai vizsgálatból ' + rows.length + ' ' + what + ' adatai kikerülnek. Folytatod?'))) return;
      if (recurrence) {
        clearLegacy(next);
        delete next.rows.relapses;
      } else next.rows.surgeries = next.rows.surgeries.filter((row) => !isOncology(row));
    }
    next.fields[key] = value;
    delete next.missing[key];
    update(next);
  }
  async function switchTumour(tumourId: string | null) {
    if (tumourId === g.tumourId) return;
    const affected = tumourFields.filter((k) => !!f[k])
      .map((key) => (labels[key as keyof typeof labels] ?? 'Korábbi adat') + ' · ' + f[key]);
    for (const key of [...tumourRows, 'surgeries']) {
      const rows = key === 'surgeries' ? surgeries : g.rows[key] ?? [];
      for (const row of rows) {
        const text = Object.entries(row).filter(([k, v]) => v && !['id', 'category', 'components'].includes(k))
          .map(([, v]) => v).join(' · ');
        affected.push([rowTitles[key], text].filter(Boolean).join(' · '));
      }
    }
    if (affected.length && !(await confirm(
      'Másik daganat kiválasztásakor az alábbi adatokat újra meg kell adni. Folytatod?\n' + affected.join('\n'),
    ))) return;
    const next = structuredClone(g);
    next.tumourId = tumourId;
    for (const key of tumourFields) {
      delete next.fields[key];
      delete next.missing[key];
    }
    for (const key of tumourRows) delete next.rows[key];
    if (surgeries.length) next.rows.surgeries = next.rows.surgeries.filter((r) => !isOncology(r));
    // Keep an explicit skipped decision for already copied medication. Its provenance must survive.
    for (const [k, copy] of Object.entries(next.copies)) {
      if (k.startsWith('medication_')) copy.decision = 'skipped';
    }
    update(next);
  }
  return (
    <div className="space-y-4 border-t pt-4">
      <h4 className="font-bold">Onkológiai előzmények</h4>
      {!!tumours.length && (
        <label id="guide-tumour" className="block text-sm">
          Melyik daganathoz kapcsolódik a vizsgálat?
          <select className="form-input" value={g.tumourId ?? ''} onChange={(e) => void switchTumour(e.target.value || null)}>
            <option value="">Új vagy még nem azonosított daganat</option>
            {tumours.map((r) => (
              <option key={r.id} value={r.content.guided!.tumourId!}>
                {r.content.guided!.fields.site || 'Korábbi daganat'} · {r.effectiveOn} · {r.episodeId.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
      )}
      {h.site ? (
        <p id="guide-site">Primer lokalizáció · {h.site.content.guided!.fields.site} · {h.site.effectiveOn}</p>
      ) : (
        <OncologyLookup name="site" title="Primer lokalizáció" required={required} value={f.site} groups={sites} onChange={set('site')} />
      )}
      {field('tumourSide', tumourSides, false, 'A daganat oldalisága')}
      <div className="grid gap-3 sm:grid-cols-2">
        <OncologyLookup name="histology" title="Szövettan" value={f.histology} groups={histologies} onChange={set('histology')} />
        <TextField name="diagnosed" title="Diagnózis időpontja" date value={f.diagnosed} onChange={set('diagnosed')} />
      </div>
      <RepeatedRows chartEdit={chartEdit} key={'tnm-' + g.tumourId} kind="tnm" rows={g.rows.tnm ?? []} write={(rows) => writeRows('tnm', rows)} />
      <Options name="relapse" title="Recidíva" options={yes} value={f.relapse} onChange={(v) => void answer('relapse', v)} />
      {(f.relapse === 'Igen' || events.length > 0) && (
        <RepeatedRows chartEdit={chartEdit} key={'relapse-' + g.tumourId} kind="relapses" rows={events} write={(rows) => writeRows('relapses', rows)} />
      )}
      <Options name={operationKey} title={h.operation ? 'Történt azóta újabb daganatsebészeti műtét?' : 'Daganatsebészeti műtét'}
        options={yes} value={f[operationKey]} required={!h.operation && required} onChange={(v) => void answer(operationKey, v)} />
      {(f[operationKey] === 'Igen' || surgeries.length > 0) && (
        <RepeatedRows chartEdit={chartEdit} key={'surgery-' + g.tumourId} kind="surgeries" rows={surgeries} write={(rows) => writeRows('surgeries', rows)} />
      )}
      {h.irradiation
        ? field('newRadiation', yes, false, 'Kapott azóta újabb sugárkezelést?')
        : field('irradiation', yes, required)}
      {((h.irradiation ? f.newRadiation : f.irradiation) === 'Igen' || (chartEdit && !!g.rows.radiation?.length)) && collection('radiation')}
      {field('chemo', yes)}
      {(f.chemo === 'Igen' || (chartEdit && !!g.rows.medication?.length)) && collection('medication')}
    </div>
  );
}
