'use client';
import { useState } from 'react';
import type { HabitSubmission } from '@/lib/portal-habits';
import { OncologyFields } from './OncologyFields';
import { Choices } from './GuideChoices';
import { Comorbidities, BloodThinners, Allergies, PortalAnswer, AlcoholCalculator } from './GeneralHistory';
export { Choices } from './GuideChoices';
import { BNOAutocomplete } from '@/components/BNOAutocomplete';
import { REASON_VALUES } from '@/lib/types/episode';
import type { Packet } from '@/lib/episode-clinical/guide-data';
import { labels, packYears, type Guide, type FieldMap, type Review } from '@/lib/episode-clinical/guide';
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
  bloodThinners: [
    ['name', 'Készítmény'],
    ['route', 'Beadás módja'],
  ],
  allergies: [
    ['name', 'Allergén'],
    ['status', 'Státusz'],
    ['reaction', 'Reakció'],
  ],
  drinks: [
    ['kind', 'Ital'],
    ['ml', 'Adag (ml)'],
    ['abv', 'Alkohol (%)'],
    ['count', 'Adagok'],
    ['period', 'Időszak'],
  ],
  relapses: [
    ['day', 'Időpont vagy év'],
    ['site', 'Lokalizáció'],
    ['type', 'Típus'],
  ],
  accidents: [
    ['day', 'Időpont vagy év'],
    ['cause', 'Etiológia'],
    ['injury', 'Leírás'],
  ],
  surgeries: [
    ['procedure', 'Műtét megnevezése / leírása'],
    ['day', 'Időpont vagy év'],
    ['indication', 'Indikáció'],
    ['region', 'Érintett anatómiai régió'],
    ['side', 'Oldaliság', side],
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
  bloodThinners: 'Vérhígító',
  allergies: 'Allergén',
  drinks: 'Ital',
  relapses: 'Recidíva',
  accidents: 'További sérülés',
  surgeries: 'Műtét',
  tnm: 'TNM-besorolás',
  radiation: 'Sugárkezelési sorozat',
  medication: 'Onkológiai gyógyszeres kezelés',
  mronjDrugs: 'Gyógyszer',
};
const refused = 'Nem kíván válaszolni';

export function HistoryFields({
  g,
  update,
  reviews,
  focus,
  portalHabits,
  chartEdit = false,
  ancillary,
  onAncillary,
}: {
  chartEdit?: boolean;
  ancillary?: Packet['ancillary'];
  onAncillary?: (value: Packet['ancillary']) => void;
  g: Guide;
  update: (g: Guide) => void;
  reviews: Review[];
  focus: string;
  portalHabits?: HabitSubmission[];
}) {
  const { confirm } = useToast(),
    [extra, setExtra] = useState<string[]>([]),
    f = g.fields;
  const change = (patch: Partial<Guide>) => update({ ...g, ...patch });
  const set = async (k: string, v: string) => {
    const deps: Record<string, string[]> = {
      anticoagulant: ['drug'],
      allergy: ['allergen'],
      syndrome: ['syndromeName'],
      alcohol: ['amount', 'alcoholLitres'],
      smoker: ['quit'],
      defects: ['otherDefect'],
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
      {
        irradiation: 'radiation',
        newRadiation: 'radiation',
        chemo: 'medication',
        anticoagulant: 'bloodThinners',
        allergy: 'allergies',
        alcohol: 'drinks',
        surgery: 'surgeries',
      } as Record<string, string>
    )[k];
    const removeRows =
      rowKey && !keep
        ? (g.rows[rowKey] ?? []).filter((row) => rowKey !== 'surgeries' || row.category !== 'oncology')
        : [];
    const lost = hidden.map((n) => (labels[n as keyof typeof labels] ?? n) + ' · ' + f[n]);
    if (removePeriods) lost.push(...g.smoking.map((p) => p.daily + ' szál/nap, ' + p.years + ' év'));
    if (removeRows.length)
      lost.push(
        ...removeRows.map((r) =>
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
    if (removeRows.length) {
      next.rows[rowKey] = g.rows[rowKey].filter((row) => !removeRows.includes(row));
      if (!next.rows[rowKey].length) delete next.rows[rowKey];
    }
    if (removePeriods) next.smoking = [];
    if (v === refused && (k === 'smoker' || k === 'alcohol')) {
      delete next.fields[k];
      next.missing[k] = 'refused';
    } else {
      next.fields[k] = v;
      delete next.missing[k];
    }
    if (next.copies[k]) next.copies[k].decision = next.fields[k] ? 'changed' : 'skipped';
    update(next);
  };
  // These are visit-specific free text fields. Derived values such as the diagnosis,
  // TNM and radiotherapy still go through their structured guide controls.
  function note(key: 'kortortenetiOsszefoglalo' | 'szakorvosiVelemény' | 'chemoterapiaLeiras' |
    'veleszuletettMutetekLeirasa' | 'primerMutetLeirasa' | 'mutetIdeje' | 'nyakiBlokkdisszekcio', label: string) {
    if (!chartEdit || !ancillary || !onAncillary) return null;
    return (
      <label className="block min-w-0 text-sm font-semibold">
        {label}
        <textarea
          className="form-input mt-1 font-normal"
          rows={key === 'mutetIdeje' || key === 'nyakiBlokkdisszekcio' ? 1 : 2}
          maxLength={10000}
          value={ancillary[key] ?? ''}
          onChange={event => onAncillary({ ...ancillary, [key]: event.target.value || null })}
        />
      </label>
    );
  }
  function field(k: string, options?: string[], required = false, title?: string, multi = false) {
    const name = title ?? labels[k as keyof typeof labels] ?? k;
    const multiline = chartEdit && ['complaint', 'injury', 'notes', 'cause', 'changes', 'conservativeNote'].includes(k);
    const grouped = !chartEdit || (!!options && !multiline);
    return (
      <div key={k} id={'guide-' + k} role={grouped ? 'group' : undefined}
        aria-label={grouped ? name : undefined} className="space-y-2 scroll-mt-32">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-sm font-semibold" htmlFor={'input-' + k}>
            {name}
            {required && <span className="text-teal-700"> *</span>}
          </label>
        </div>
        {multiline ? (
          <textarea
            id={'input-' + k}
            className="form-input"
            rows={2}
            maxLength={10000}
            aria-label={name}
            value={f[k] ?? ''}
            onChange={(e) => void set(k, e.target.value)}
          />
        ) : options ? (
          <Choices
            options={options}
            multi={multi}
            value={f[k] || (g.missing[k] === 'refused' ? refused : '')}
            onChange={(v) => void set(k, v)}
          />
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
    const all = g.rows[k] ?? [];
    const rows = k === 'surgeries' ? all.filter((r) => r.category !== 'oncology') : all;
    function write(rs: FieldMap[]) {
      const byId = new Map(rs.map((r) => [r.id, r]));
      const merged = all
        .flatMap((r) => {
          if (k === 'surgeries' && r.category === 'oncology') return [r];
          const replacement = byId.get(r.id);
          byId.delete(r.id);
          return replacement ? [replacement] : [];
        })
        .concat(Array.from(byId.values()));
      change({
        rows: { ...g.rows, [k]: merged },
        ...(k === 'surgeries' && rs.length ? { fields: { ...f, surgery: 'Igen' } } : {}),
      });
    }
    return (
      <div id={'guide-' + k} className="space-y-3">
        {rows.map((row, i) => {
          const edit = (r: FieldMap) => write(rows.map((x) => (x.id === row.id ? r : x)));
          return (
            <fieldset key={row.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
              <legend className="px-1 text-sm font-bold">
                {i + 1}. {rowLabels[k]}
              </legend>
              {columns[k].filter(([key]) => !chartEdit || key !== 'source').map(([key, title, opts, multi]) => (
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
                        onChange={(e) => edit({ ...row, [key]: e.target.value })}
                      />
                    </label>
                  )}
                </div>
              ))}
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
          disabled={all.length >= 200}
          onClick={() => write([...rows, { id: crypto.randomUUID() }])}
        >
          ＋ {rowLabels[k]} hozzáadása
        </button>
      </div>
    );
  }
  const active = (i: number) =>
    (chartEdit && [
      false,
      !!(ancillary?.veleszuletettMutetekLeirasa || f.otherDefect || f.syndromeName),
      !!(ancillary?.chemoterapiaLeiras || ancillary?.primerMutetLeirasa || ancillary?.mutetIdeje ||
        ancillary?.nyakiBlokkdisszekcio || f.chemo || f.newRadiation || f.newOperation || g.rows.radiation?.length),
      !!(f.state || f.onset || f.mronjDate || f.stage || f.trigger || f.conservative || f.conservativeNote),
    ][i]) ||
    [
      !!(f.injury || f.cause || f.accident || g.rows.accidents?.length),
      !!(f.defects || f.syndrome),
      !!(
        g.tumourId ||
        f.site ||
        f.irradiation ||
        f.operation ||
        f.histology ||
        f.diagnosed ||
        f.tumourSide ||
        f.relapse ||
        g.rows.relapses?.length ||
        g.rows.surgeries?.some((row) => row.category === 'oncology') ||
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
        'relapses',
        'tumourSide',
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
  const extras = REASON_VALUES.filter((x, i) => chartEdit ? !active(i) : x !== g.reason);
  const ExtraSection = chartEdit ? 'section' : 'details';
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
        <div className="text-sm font-semibold">{chartEdit ? 'Kezelésre érkezés indoka' : 'Kezelés indoka'} {full && ' *'}</div>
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
      <div className={chartEdit ? 'grid gap-4 md:grid-cols-2' : 'space-y-5'}>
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
      </div>
      {chartEdit && <div className="grid gap-4 md:grid-cols-2">
        {note('kortortenetiOsszefoglalo', 'Kórtörténeti összefoglaló')}
        {note('szakorvosiVelemény', 'Szakorvosi vélemény')}
      </div>}
      {chartEdit && <h4 className="border-t pt-4 font-bold">Általános anamnézis</h4>}
      <Comorbidities g={g} update={update} />
      {field('anticoagulant', yes, full, 'Szed vérhígítót?')}
      {(f.anticoagulant === 'Igen' || (chartEdit && !!(f.drug || g.rows.bloodThinners?.length))) && (
        <BloodThinners g={g} update={update} />
      )}
      <PortalAnswer submission={portalHabits?.[0]} field="dohanyzasSzam" />
      {field('smoker', ['Soha nem dohányzott', 'Leszokott', 'Dohányzik', unknown, refused])}
      {(smokes || (chartEdit && !!g.smoking.length)) && (
        <div className="space-y-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-900">
          {g.smoking.map((x, i) => (
            <div key={x.id} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              {(['daily', 'years'] as const).map((k) => (
                <label key={k} className="text-xs">
                  {i + 1}. {k === 'daily' ? 'szál / nap' : 'dohányzott év'}
                  <input
                    className="form-input mt-1"
                    maxLength={10}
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
              {g.smoking.length > 1 && (
                <div className="col-span-full text-xs">
                  {i + 1}. időszak · {packYears([x])?.toLocaleString('hu-HU') ?? '—'} csomagév
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <button
              type="button"
              className="font-semibold text-teal-700"
              disabled={g.smoking.length >= 100}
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
      {chartEdit ? field('otherTobacco') : (
        <details>
          <summary className="cursor-pointer text-sm">Egyéb dohánytermékek</summary>
          {field('otherTobacco')}
        </details>
      )}
      <PortalAnswer submission={portalHabits?.[0]} field="alkoholfogyasztas" />
      {field('alcohol', [
        'Soha',
        'Korábban fogyasztott',
        'Alkalmanként',
        'Hetente',
        'Naponta',
        unknown,
        refused,
      ])}
      {(['Alkalmanként', 'Hetente', 'Naponta'].includes(f.alcohol) || (chartEdit && !!g.rows.drinks?.length)) && (
        <>
          <AlcoholCalculator g={g} update={update} chartEdit={chartEdit} />
          {field('amount', ['1–2', '3–4', '5–6', '7–9', '10+'])}
          <p className="text-xs text-slate-500">
            Egy egység 10 g alkohol, közelítőleg 1 dl bor, 2,5 dl sör vagy 3 cl tömény ital.
          </p>
        </>
      )}
      <Allergies g={g} update={update} setStatus={(v) => void set('allergy', v)} />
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
          {field('defects', chartEdit ? Array.from(new Set([...congenital, ...(f.defects?.split(' · ').filter(Boolean) ?? [])])) : congenital,
            full && g.reason === REASON_VALUES[1], undefined, true)}
          {(f.defects?.includes('Egyéb') || (chartEdit && f.otherDefect)) && field('otherDefect', undefined, true)}
          {field('side', side)}
          {field('syndrome', [...yes, 'Gyanú'])}
          {(['Igen', 'Gyanú'].includes(f.syndrome) || (chartEdit && f.syndromeName)) && field('syndromeName')}
          {f.defects?.includes('Fogcsírahiány') && <p>A foghelyek a fogábrán jelölhetők.</p>}
          {note('veleszuletettMutetekLeirasa', 'Műtétek leírása, legutolsó beavatkozás')}
        </div>
      )}
      {active(2) && (
        <>
          <OncologyFields g={g} update={update} reviews={reviews} field={field} collection={collection} chartEdit={chartEdit} />
          {chartEdit && (ancillary?.primerMutetLeirasa || ancillary?.mutetIdeje || ancillary?.nyakiBlokkdisszekcio) && (
            <div className="space-y-3">
              {note('primerMutetLeirasa', 'Korábbi primer műtét leírása')}
              <div className="grid gap-4 md:grid-cols-2">
                {note('mutetIdeje', 'Korábbi műtét ideje')}
                {note('nyakiBlokkdisszekcio', 'Korábbi nyaki blokkdisszekció')}
              </div>
            </div>
          )}
          {(f.chemo === 'Igen' || !!ancillary?.chemoterapiaLeiras) && note('chemoterapiaLeiras', 'Kemoterápia leírása')}
        </>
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
          {(f.conservative === 'Igen' || (chartEdit && f.conservativeNote)) &&
            field('conservativeNote', undefined, false, 'Konzervatív kezelés leírása')}
        </div>
      )}
      {chartEdit && <h4 className="border-t pt-4 font-bold">Műtéti előzmények</h4>}
      {field('surgery', yes, false, active(2) ? 'Egyéb korábbi műtét' : undefined)}
      {collection('surgeries')}
      {extras.length > 0 && <ExtraSection className="rounded-xl border p-3">
        {chartEdit ? <h4 className="font-semibold">További előzmények</h4> :
          <summary className="cursor-pointer font-semibold">További előzmények</summary>}
        <div className="mt-2 flex flex-wrap gap-2">
          {extras.map((x) => (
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
      </ExtraSection>}
    </div>
  );
}
