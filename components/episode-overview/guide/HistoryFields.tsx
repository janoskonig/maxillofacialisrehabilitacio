'use client';
import { useState } from 'react';
import { BNOAutocomplete } from '@/components/BNOAutocomplete';
import { REASON_VALUES } from '@/lib/types/episode';
import {
  facts,
  labels,
  packYears,
  parseTNM,
  editTNM,
  editTNMText,
  type Guide,
  type FieldMap,
  type Review,
} from '@/lib/episode-clinical/guide';
import { useToast } from '@/contexts/ToastContext';

const yes = ['Igen', 'Nem', 'Nem ismert'];
const reconstruction = [
  'Lokális lebeny',
  'Regionális nyeles lebeny',
  'Mikrosebészeti lágyrész-szabadlebeny',
  'Mikrosebészeti csontos szabadlebeny',
  'Nem vaszkularizált csontgraft',
  'Rekonstrukciós lemez',
  'Egyéb',
];
const types = ['Kemoterápia', 'Immunterápia', 'Célzott terápia', 'Hormonterápia', 'Egyéb', 'Nem ismert'];
const congenital = [
  'Fogcsírahiány',
  'Ajakhasadék',
  'Alveolushasadék',
  'Keményszájpad-hasadék',
  'Lágyszájpad-hasadék',
  'Lágyszájpad-inszufficiencia',
  'Egyéb craniofacialis',
  'Egyéb veleszületett',
];
const side = ['Bal', 'Jobb', 'Kétoldali', 'Középvonali'];
const unknown = 'Nem ismert';
type Column = [string, string, string[]?, boolean?];
export const columns: Record<string, Column[]> = {
  accidents: [
    ['day', 'Időpont vagy év'],
    ['cause', 'Etiológia'],
    ['injury', 'Leírás'],
  ],
  surgeries: [
    ['procedure', 'Műtét megnevezése / leírása'],
    ['day', 'Időpont vagy év'],
    ['indication', 'Indikáció'],
    ['institution', 'Intézmény'],
    ['source', 'Forrás'],
    ['neck', 'Nyaki blokkdisszekció', ['Nem történt', 'Jobb', 'Bal', 'Kétoldali', unknown]],
    ['reconstruction', 'Rekonstrukció', reconstruction, true],
    ['flap', 'Lebeny neve'],
  ],
  tnm: [
    ['original', 'Eredeti TNM-jelölés'],
    ['date', 'Dátum vagy év'],
    ['edition', 'Kiadás'],
    ['source', 'Forrás'],
  ],
  radiation: [
    ['dose', 'Összdózis (Gy)'],
    ['unknown', 'Dózis', [unknown]],
    ['start', 'Kezdet vagy év'],
    ['end', 'Befejezés vagy év'],
    ['area', 'Besugárzott terület'],
    ['jaw', 'Érintett állcsontok', ['Maxilla', 'Mandibula', 'Mindkettő', 'Egyik sem', unknown]],
    ['note', 'Megjegyzés'],
  ],
  medication: [
    ['type', 'Típus', types, true],
    ['name', 'Készítmény vagy protokoll'],
    ['start', 'Kezdés'],
    ['end', 'Befejezés'],
    ['active', 'Folyamatban', yes],
    ['dose', 'Dózis és mértékegység'],
    ['note', 'Megjegyzés'],
  ],
  mronjDrugs: [
    ['name', 'Készítmény'],
    ['route', 'Alkalmazási mód', ['Szájon át', 'IV', 'SC', 'Egyéb', unknown]],
    ['start', 'Kezdés'],
    ['end', 'Befejezés'],
    ['active', 'Jelenleg is kapja', yes],
    ['last', 'Utolsó adag'],
    ['dose', 'Dózis és egység'],
    ['frequency', 'Gyakoriság'],
  ],
};
export const rowLabels: Record<string, string> = {
  accidents: 'További sérülés',
  surgeries: 'Műtét',
  tnm: 'TNM-besorolás',
  radiation: 'Sugárkezelési sorozat',
  medication: 'Onkológiai gyógyszeres kezelés',
  mronjDrugs: 'Gyógyszer',
};
export function Choices({
  value,
  options,
  onChange,
  multi = false,
}: {
  value?: string;
  options: readonly string[];
  onChange: (v: string) => void;
  multi?: boolean;
}) {
  const selected = value?.split(' · ').filter(Boolean) ?? [];
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((v) => {
        const active = selected.includes(v);
        return (
          <button
            type="button"
            key={v}
            aria-pressed={active}
            className={
              'rounded-lg border px-3 py-2 text-sm ' +
              (active
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-slate-300 hover:border-teal-600 dark:border-slate-600')
            }
            onClick={() =>
              onChange(
                multi
                  ? (active ? selected.filter((s) => s !== v) : [...selected, v]).join(' · ')
                  : active
                    ? ''
                    : v,
              )
            }
          >
            {v}
          </button>
        );
      })}
    </div>
  );
}
function TnmEditor({ row, update }: { row: FieldMap; update: (r: FieldMap) => void }) {
  const report = parseTNM(row.original || '');
  return (
    <div className="col-span-full space-y-3">
      {report.unparsed && <p className="text-sm text-amber-800">Ellenőrizendő rész · {report.unparsed}</p>}
      {report.parts.length > 0 && (
        <p className="text-xs text-slate-500">
          Felismert összetevők · {report.parts.map((x) => x.raw).join(' · ')}
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        {['T', 'N', 'M'].map((axis) => {
          const part = report.parts.find((x) => x.axis === axis);
          return (
            <div key={axis} className="flex gap-1">
              <select
                aria-label={axis + ' előtag'}
                className="form-input !w-16"
                value={row[axis + 'Prefix'] ?? part?.prefix ?? ''}
                onChange={(e) => update(editTNM(row, axis, e.target.value, true))}
              >
                {['', 'c', 'p', 'yc', 'yp', 'r'].map((x) => (
                  <option key={x} value={x}>
                    {x || '–'}
                  </option>
                ))}
              </select>
              <input
                className="form-input min-w-0"
                aria-label={axis + ' kategória és alkategória'}
                placeholder={axis}
                value={row[axis] ?? (part ? axis + part.category + part.suffix : '')}
                onChange={(e) => update(editTNM(row, axis, e.target.value, false))}
              />
            </div>
          );
        })}
      </div>
      <div className="text-sm">
        Ellenőrzött jelölés ·{' '}
        {['T', 'N', 'M']
          .map((axis) => {
            const part = report.parts.find((x) => x.axis === axis),
              v = row[axis] ?? (part ? axis + part.category + part.suffix : '');
            return v ? (row[axis + 'Prefix'] ?? part?.prefix ?? '') + v : '';
          })
          .filter(Boolean)
          .join(' ') || '—'}
      </div>
    </div>
  );
}
export function HistoryFields({
  g,
  update,
  reviews,
  focus,
}: {
  g: Guide;
  update: (g: Guide) => void;
  reviews: Review[];
  focus: string;
}) {
  const { confirm } = useToast(),
    [extra, setExtra] = useState<string[]>([]),
    f = g.fields,
    h = facts(g, reviews);
  const change = (patch: Partial<Guide>) => update({ ...g, ...patch });
  const set = async (k: string, v: string) => {
    const deps: Record<string, string[]> = {
      anticoagulant: ['drug'],
      allergy: ['allergen'],
      syndrome: ['syndromeName'],
      alcohol: ['amount'],
      smoker: ['quit'],
      defects: ['otherDefect'],
      relapse: ['relapseDay', 'relapseSite'],
      conservative: ['conservativeNote'],
    };
    const keep =
      k === 'allergy'
        ? ['Gyanú', 'Igazolt'].includes(v)
        : k === 'alcohol'
          ? ['Alkalmanként', 'Hetente', 'Naponta'].includes(v)
          : k === 'smoker'
            ? v === 'Leszokott'
            : k === 'defects'
              ? v.includes('Egyéb')
              : ['Igen', 'Gyanú'].includes(v);
    const hidden = keep ? [] : (deps[k] ?? []).filter((n) => !!f[n]);
    const removePeriods = k === 'smoker' && !['Dohányzik', 'Leszokott'].includes(v) && g.smoking.length > 0;
    const rowKey = (
      { irradiation: 'radiation', newRadiation: 'radiation', chemo: 'medication' } as Record<string, string>
    )[k];
    const removeRows = rowKey && v !== 'Igen' && g.rows[rowKey]?.length;
    const lost = hidden.map((n) => (labels[n as keyof typeof labels] ?? n) + ' · ' + f[n]);
    if (removePeriods) lost.push(...g.smoking.map((p) => p.daily + ' szál/nap, ' + p.years + ' év'));
    if (removeRows)
      lost.push(
        ...g.rows[rowKey].map((r) =>
          Object.entries(r)
            .filter(([a]) => a !== 'id')
            .map(([, b]) => b)
            .join(' · '),
        ),
      );
    if (
      lost.length &&
      !(await confirm('Az alábbi adatok kikerülnek a mai vizsgálatból. Folytatod?\n' + lost.join('\n')))
    )
      return;
    const next = structuredClone(g);
    for (const n of hidden) {
      delete next.fields[n];
      if (next.copies[n]) next.copies[n].decision = 'skipped';
    }
    if (removeRows) delete next.rows[rowKey];
    if (removePeriods) next.smoking = [];
    next.fields[k] = v;
    delete next.missing[k];
    if (next.copies[k]) next.copies[k].decision = v ? 'changed' : 'skipped';
    update(next);
  };
  function field(k: string, options?: string[], required = false, title?: string, multi = false) {
    const name = title ?? labels[k as keyof typeof labels] ?? k;
    return (
      <div key={k} id={'guide-' + k} role="group" aria-label={name} className="space-y-2 scroll-mt-32">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-sm font-semibold" htmlFor={'input-' + k}>
            {name}
            {required && <span className="text-teal-700"> *</span>}
          </label>
          {!f[k] && (
            <select
              className="max-w-40 bg-transparent text-xs text-slate-500"
              aria-label={name + ' hiányoka'}
              value={g.missing[k] || ''}
              onChange={(e) => {
                const missing = { ...g.missing };
                if (!e.target.value) delete missing[k];
                else missing[k] = e.target.value as 'refused' | 'notAsked';
                change({ missing });
              }}
            >
              <option value="">Hiány oka…</option>
              <option value="refused">Nem kíván válaszolni</option>
              <option value="notAsked">Még nem kérdezték</option>
            </select>
          )}
        </div>
        {options ? (
          <Choices options={options} multi={multi} value={f[k]} onChange={(v) => void set(k, v)} />
        ) : (
          <input
            className="form-input"
            id={'input-' + k}
            aria-label={name}
            value={f[k] ?? ''}
            onChange={(e) => void set(k, e.target.value)}
          />
        )}
      </div>
    );
  }
  function collection(k: string) {
    const rows = g.rows[k] ?? [],
      write = (rs: FieldMap[]) => change({ rows: { ...g.rows, [k]: rs } });
    return (
      <div id={'guide-' + k} className="space-y-3">
        {rows.map((row, i) => {
          const edit = (r: FieldMap) => write(rows.map((x) => (x.id === row.id ? r : x)));
          return (
            <fieldset key={row.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-bold">
                {i + 1}. {rowLabels[k]}
              </legend>
              {columns[k].map(([key, title, opts, multi]) => (
                <div key={key} className={opts ? 'space-y-1 sm:col-span-2' : ''}>
                  {opts ? (
                    <>
                      <div className="text-sm">{title}</div>
                      <Choices
                        value={row[key]}
                        options={opts}
                        multi={multi}
                        onChange={(v) => edit({ ...row, [key]: v })}
                      />
                    </>
                  ) : (
                    <label className="text-sm">
                      {title}
                      <input
                        className="form-input mt-1"
                        value={row[key] || ''}
                        onChange={(e) =>
                          edit(
                            key === 'original'
                              ? editTNMText(row, e.target.value)
                              : { ...row, [key]: e.target.value },
                          )
                        }
                      />
                    </label>
                  )}
                </div>
              ))}
              {k === 'tnm' && <TnmEditor row={row} update={edit} />}
              <button
                type="button"
                className="justify-self-start text-sm text-red-700 underline"
                onClick={async () => {
                  if (await confirm('Eltávolítod a megadott sort?'))
                    write(rows.filter((x) => x.id !== row.id));
                }}
              >
                Sor eltávolítása
              </button>
            </fieldset>
          );
        })}
        <button
          type="button"
          className="text-sm font-semibold text-teal-700 dark:text-teal-300"
          onClick={() => write([...rows, { id: crypto.randomUUID() }])}
        >
          ＋ {rowLabels[k]} hozzáadása
        </button>
      </div>
    );
  }
  const active = (i: number) =>
    [
      !!(f.injury || f.cause || f.accident || g.rows.accidents?.length),
      !!(f.defects || f.syndrome),
      !!(
        g.tumourId ||
        f.site ||
        f.irradiation ||
        f.operation ||
        g.rows.medication?.length ||
        g.rows.tnm?.length
      ),
      !!(f.indication || f.drugClass || f.jaw || g.rows.mronjDrugs?.length),
    ][i] ||
    g.reason === REASON_VALUES[i] ||
    extra.includes(REASON_VALUES[i]) ||
    (i === 0 && ['cause', 'accident', 'injury'].includes(focus)) ||
    (i === 2 &&
      [
        'site',
        'histology',
        'relapse',
        'diagnosed',
        'tnm',
        'operation',
        'irradiation',
        'radiation',
        'chemo',
        'medication',
      ].includes(focus)) ||
    (i === 1 && ['syndrome', 'defects'].includes(focus)) ||
    (i === 3 &&
      ['indication', 'onset', 'trigger', 'mronjDrugs', 'state', 'jaw', 'drugClass', 'stage'].includes(focus));
  const full = g.kind === 'full',
    smokes = ['Dohányzik', 'Leszokott'].includes(f.smoker),
    sum = packYears(g.smoking);
  const smoking = (list: Guide['smoking']) =>
    change({
      smoking: list,
      copies: g.copies.smoker
        ? { ...g.copies, smoker: { ...g.copies.smoker, decision: 'changed' } }
        : g.copies,
    });
  const tumours = reviews
    .filter((r) => r.content.guided?.tumourId)
    .filter((r, i, a) => a.findIndex((x) => x.content.guided?.tumourId === r.content.guided?.tumourId) === i);
  return (
    <div className="space-y-5">
      {g.kind === 'control' && (
        <div className="space-y-3 rounded-xl bg-teal-50 p-4 text-teal-950">
          {field('changes')}
          {g.baselineReviewId && (
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={g.unchanged}
                onChange={(e) => change({ unchanged: e.target.checked })}
              />
              A {reviews.find((x) => x.id === g.baselineReviewId)?.effectiveOn} napi leletet ellenőriztem,
              változatlan.
            </label>
          )}
        </div>
      )}
      <div id="guide-reason" className="space-y-2">
        <div className="text-sm font-semibold">Kezelés indoka {full && ' *'}</div>
        <Choices
          options={REASON_VALUES}
          value={g.reason}
          onChange={(v) => {
            if (g.reason) setExtra([...extra, g.reason]);
            change({ reason: v as Guide['reason'] });
          }}
        />
      </div>
      {field('complaint', undefined, full)}
      {field('diagnosis', undefined, full)}
      <div id="guide-bno">
        <label className="text-sm font-semibold" htmlFor="guide-code">
          BNO-kód keresése
        </label>
        <BNOAutocomplete
          id="guide-code"
          value={f.bno ?? ''}
          onChange={(code, name) =>
            change({ fields: { ...f, bno: code, ...(name && !f.diagnosis ? { diagnosis: name } : {}) } })
          }
        />
      </div>
      {field('comorbidities')}
      {field('anticoagulant', yes, full)}
      {f.anticoagulant === 'Igen' && field('drug')}
      {field('smoker', ['Soha nem dohányzott', 'Leszokott', 'Dohányzik', unknown])}
      {smokes && (
        <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
          {g.smoking.map((x, i) => (
            <div key={x.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              {(['daily', 'years'] as const).map((k) => (
                <label key={k} className="text-xs">
                  {i + 1}. {k === 'daily' ? 'szál / nap' : 'dohányzott év'}
                  <input
                    className="form-input mt-1"
                    value={x[k]}
                    inputMode="decimal"
                    onChange={(e) =>
                      smoking(g.smoking.map((r) => (x.id === r.id ? { ...x, [k]: e.target.value } : r)))
                    }
                  />
                </label>
              ))}
              <button
                type="button"
                className="p-3"
                aria-label="Időszak törlése"
                onClick={() => smoking(g.smoking.filter((r) => r.id !== x.id))}
              >
                ×
              </button>
            </div>
          ))}
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <button
              type="button"
              className="font-semibold text-teal-700"
              onClick={() => smoking([...g.smoking, { id: crypto.randomUUID(), daily: '', years: '' }])}
            >
              ＋ Időszak
            </button>
            <strong>
              {sum === null ? 'A csomagév még nem számítható.' : sum.toLocaleString('hu-HU') + ' csomagév'}
            </strong>
          </div>
          {f.smoker === 'Leszokott' && field('quit')}
        </div>
      )}
      <details>
        <summary className="cursor-pointer text-sm">Egyéb dohánytermékek</summary>
        {field('otherTobacco')}
      </details>
      {field('alcohol', ['Soha', 'Korábban fogyasztott', 'Alkalmanként', 'Hetente', 'Naponta', unknown])}
      {['Alkalmanként', 'Hetente', 'Naponta'].includes(f.alcohol) && (
        <>
          {field('amount', ['1–2', '3–4', '5–6', '7–9', '10+'])}
          <p className="text-xs text-slate-500">
            Egy egység 10 g alkohol, közelítőleg 1 dl bor, 2,5 dl sör vagy 3 cl tömény ital.
          </p>
        </>
      )}
      {field('allergy', ['Nem jelez', 'Gyanú', 'Igazolt', unknown], full)}
      {['Gyanú', 'Igazolt'].includes(f.allergy) && field('allergen')}
      {field('notes')}
      {active(0) && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="font-bold">Traumás sérülés</h4>
          {field('accident')}
          {field('cause', ['Közlekedési', 'Munkahelyi', 'Sport', 'Elesés', 'Bántalmazás', 'Egyéb', unknown])}
          {field('injury')}
          {collection('accidents')}
        </div>
      )}
      {active(1) && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="font-bold">Veleszületett eltérések</h4>
          {field('defects', congenital, full && g.reason === REASON_VALUES[1], undefined, true)}
          {f.defects?.includes('Egyéb') && field('otherDefect', undefined, true)}
          {field('side', side)}
          {field('syndrome', [...yes, 'Gyanú'])}
          {['Igen', 'Gyanú'].includes(f.syndrome) && field('syndromeName')}
          {f.defects?.includes('Fogcsírahiány') && <p>A foghelyek a fogábrán jelölhetők.</p>}
        </div>
      )}
      {active(2) && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="font-bold">Onkológiai előzmények</h4>
          {!!tumours.length && (
            <label className="block text-sm">
              Melyik daganathoz kapcsolódik a vizsgálat?
              <select
                className="form-input"
                value={g.tumourId ?? ''}
                onChange={async (e) => {
                  const tumourId = e.target.value || null;
                  const incompatible = ['operation', 'newOperation', 'irradiation', 'newRadiation', 'site'];
                  const affected = incompatible.filter((k) => !!f[k]);
                  if (affected.length || g.rows.radiation?.length) {
                    const summary = affected
                      .map((k) => labels[k as keyof typeof labels] + ' · ' + f[k])
                      .concat(
                        (g.rows.radiation ?? []).map((r) =>
                          [r.start, r.area, r.dose && r.dose + ' Gy'].filter(Boolean).join(' · '),
                        ),
                      );
                    if (
                      !(await confirm(
                        'Másik daganat kiválasztásakor az alábbi válaszokat újra meg kell adni. Folytatod?\n' +
                          summary.join('\n'),
                      ))
                    )
                      return;
                  }
                  const next = structuredClone(g);
                  next.tumourId = tumourId;
                  for (const k of incompatible) delete next.fields[k];
                  delete next.rows.radiation;
                  update(next);
                }}
              >
                <option value="">Új vagy még nem azonosított daganat</option>
                {tumours.map((r) => (
                  <option key={r.id} value={r.content.guided!.tumourId!}>
                    {r.content.guided!.fields.site || 'Korábbi daganat'} · {r.effectiveOn} ·{' '}
                    {r.episodeId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {h.site ? (
            <p>
              Primer lokalizáció · {h.site.content.guided!.fields.site} · {h.site.effectiveOn}
            </p>
          ) : (
            field('site', undefined, full && g.reason === REASON_VALUES[2])
          )}
          {field('histology')}
          {field('diagnosed')}
          {collection('tnm')}
          {field('relapse', yes)}
          {f.relapse === 'Igen' && (
            <>
              {field('relapseDay', undefined, false, 'Recidíva időpontja')}
              {field('relapseSite', undefined, false, 'Recidíva lokalizációja')}
            </>
          )}
          {h.operation
            ? field('newOperation', yes)
            : field('operation', yes, full && g.reason === REASON_VALUES[2])}
          {h.irradiation
            ? field('newRadiation', yes, false, 'Kapott azóta újabb sugárkezelést?')
            : field('irradiation', yes, full && g.reason === REASON_VALUES[2])}
          {(h.irradiation ? f.newRadiation : f.irradiation) === 'Igen' && collection('radiation')}
          {field('chemo', yes)}
          {f.chemo === 'Igen' && collection('medication')}
        </div>
      )}
      {active(3) && (
        <div className="space-y-4 border-t pt-4">
          <h4 className="font-bold">MRONJ</h4>
          {field(
            'indication',
            ['Osteoporosis', 'Onkológiai betegség', 'Egyéb', unknown],
            full && g.reason === 'MRONJ',
          )}
          {field(
            'drugClass',
            ['Biszfoszfonát', 'Denosumab', 'Angiogenezisgátló', 'Egyéb', unknown],
            full && g.reason === 'MRONJ',
          )}
          {collection('mronjDrugs')}
          {field('jaw', ['Maxilla', 'Mandibula', 'Mindkettő'], full && g.reason === 'MRONJ')}
          {field('side', side)}
          {field('onset')}
          {field('mronjDate', undefined, false, 'MRONJ diagnózisának időpontja')}
          {field('stage', ['0', '1', '2', '3', unknown])}
          {field('trigger', [
            'Fogeltávolítás',
            'Implantáció',
            'Egyéb műtét',
            'Nyálkahártya-trauma',
            'Spontán',
            'Egyéb',
            unknown,
          ])}
          {field('state', ['Aktív', 'Gyógyult', 'Recidíva', unknown])}
          {field('conservative', yes)}
          {f.conservative === 'Igen' &&
            field('conservativeNote', undefined, false, 'Konzervatív kezelés leírása')}
        </div>
      )}
      {field('surgery', yes)}
      {collection('surgeries')}
      <details className="rounded-xl border p-3">
        <summary className="cursor-pointer font-semibold">További előzmények</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          {REASON_VALUES.filter((x) => x !== g.reason).map((x) => (
            <button
              type="button"
              className="rounded-lg border px-3 py-2 text-sm"
              key={x}
              onClick={() => setExtra([...extra, x])}
            >
              ＋ {x}
            </button>
          ))}
        </div>
      </details>
    </div>
  );
}
