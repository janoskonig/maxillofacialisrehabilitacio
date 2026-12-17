'use client';
import { useState } from 'react';
import { ToothHistory, useToothHistory } from '@/components/visit-plan/planner/ToothHistory';
import { PerioChart } from '@/components/patient-form/perio/PerioChart';
import { Undo2, Redo2 } from 'lucide-react';
import { DefectRaster } from '@/components/patient-form/DefectRaster';
import { useToast } from '@/contexts/ToastContext';
import {
  arches,
  statuses,
  fdi,
  facts,
  documented,
  type Guide,
  type Review,
} from '@/lib/episode-clinical/guide';
import { asContent, decide, type Packet } from '@/lib/episode-clinical/guide-data';
import { normalizeToothData } from '@/lib/tooth-data';
import { REASON_VALUES } from '@/lib/types/episode';
import { EpisodeClinicalFields } from '../EpisodeClinicalFields';
import { Choices } from './HistoryFields';

type Status = keyof typeof statuses;
const symbols: Record<Status, string> = {
  sound: 'É',
  filled: 'T',
  caries: 'S',
  missing: '×',
  crown: 'K',
  implant: 'I',
  absent: 'Cs',
  blocked: '!',
  root_canal: 'Gy',
  inlay: 'B',
  root_remnant: 'GyM',
  bridge_abutment: 'HP',
  bridge_pontic: 'HT',
  impacted: 'Imp',
  denture_tooth: 'M',
  necrotic: 'El',
};
export function DentalStep({
  p,
  reviews,
  onChange,
  patientId,
}: {
  p: Packet;
  patientId: string;
  reviews: Review[];
  onChange: (v: Packet) => void;
}) {
  const { confirm } = useToast();
  const [chosen, setChosen] = useState<string[]>([]),
    [why, setWhy] = useState('');
  const [legacyPerio, setLegacyPerio] = useState(false);
  const [past, setPast] = useState<Guide[]>([]),
    [redo, setRedo] = useState<Guide[]>([]);
  const g = p.guide,
    done = documented(g, reviews),
    { agenesis } = facts(g, reviews);
  const content = asContent(p, reviews, g.reason || REASON_VALUES[0]);
  const select = (ns: string[]) => setChosen(ns);
  function apply(guide: Guide) {
    setPast([...past.slice(-19), g]);
    setRedo([]);
    onChange({ ...p, guide });
    setChosen([]);
  }
  async function assign(status: Status) {
    if (!chosen.length || (status === 'blocked' && !why.trim())) return;
    const targets = chosen.filter(
      (n) =>
        chosen.length === 1 ||
        (!agenesis.has(n) && !g.teeth[n]) ||
        g.copies['tooth' + n]?.decision === 'pending',
    );
    if (!targets.length) {
      return;
    }
    if (
      targets.some((n) => agenesis.has(n)) &&
      status !== 'absent' &&
      !(await confirm('Az előzmény fogcsírahiányt jelez. Biztosan külön mai leletet adsz meg?'))
    )
      return;
    if (
      (targets.length > 1 || status === 'sound' || status === 'missing') &&
      !(await confirm(
        statuses[status] +
          ' · ' +
          targets.length +
          ' foghely\n' +
          targets.join(', ') +
          '\nRögzíted a megvizsgált helyeken?',
      ))
    )
      return;
    const next = structuredClone(g);
    targets.forEach((n) => {
      next.teeth[n] = { status, reason: status === 'blocked' ? why : '' };
      const c = next.copies['tooth' + n];
      if (c) c.decision = 'changed';
    });
    apply(next);
    setWhy('');
  }
  const single = chosen.length === 1 ? chosen[0] : null;
  const toothHistory = useToothHistory(single ? patientId : undefined);
  const pending = fdi.filter((n) => g.copies['tooth' + n]?.decision === 'pending');
  const group = (title: string, ns: string[]) => (
    <button
      type="button"
      className="rounded-lg border border-slate-300 px-2.5 py-1.5 hover:border-teal-600"
      key={title}
      onClick={() => select(ns)}
    >
      {title}
    </button>
  );
  return (
    <div id="guide-teeth" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="rounded-lg bg-teal-50 px-3 py-1.5 text-sm text-teal-900">
          {done.length} / 32 foghely
        </strong>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!past.length}
            aria-label="Visszavonás"
            className="rounded-lg border p-2 disabled:opacity-40"
            onClick={() => {
              setRedo([...redo, g]);
              onChange({ ...p, guide: past[past.length - 1] });
              setPast(past.slice(0, -1));
            }}
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            disabled={!redo.length}
            aria-label="Újraalkalmazás"
            className="rounded-lg border p-2 disabled:opacity-40"
            onClick={() => {
              setPast([...past, g]);
              onChange({ ...p, guide: redo[redo.length - 1] });
              setRedo(redo.slice(0, -1));
            }}
          >
            <Redo2 size={16} />
          </button>
        </div>
      </div>
      <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-2 dark:bg-slate-900">
        {arches.map((arch, a) => (
          <div key={a} className="grid grid-cols-8 gap-1 lg:grid-cols-[repeat(16,minmax(0,1fr))]">
            {arch.map((n) => {
              const status = g.teeth[n]?.status ?? (agenesis.has(n) ? 'absent' : null),
                copy = g.copies['tooth' + n],
                selected = chosen.includes(n);
              const state = selected
                ? 'border-teal-900 bg-slate-800 text-white'
                : copy?.decision === 'pending'
                  ? 'border-blue-500 bg-blue-50 text-blue-900'
                  : copy?.decision === 'changed'
                    ? 'border-amber-500 bg-amber-50 text-amber-900'
                    : status
                      ? 'border-emerald-500 bg-emerald-50 text-emerald-900'
                      : 'border-dashed border-slate-400 bg-white text-slate-700';
              return (
                <button
                  type="button"
                  key={n}
                  aria-pressed={selected}
                  title={n + ' · ' + (status ? statuses[status] : 'Még nem vizsgált')}
                  aria-label={n + '. foghely · ' + (status ? statuses[status] : 'Még nem vizsgált')}
                  className={
                    'flex !min-w-0 min-h-14 flex-col items-center justify-between rounded-lg border py-1 text-xs ' +
                    state
                  }
                  onClick={() => select(selected ? chosen.filter((x) => x !== n) : [...chosen, n])}
                >
                  <span className="font-bold">{n}</span>
                  <svg
                    viewBox="0 0 24 24"
                    className={'h-6 w-6 ' + (a ? 'rotate-180' : '')}
                    aria-hidden="true"
                  >
                    {status === 'missing' || status === 'absent' ? (
                      <path d="M5 5L19 19M5 19L19 5" stroke="currentColor" fill="none" />
                    ) : (
                      <path
                        stroke="currentColor"
                        strokeWidth="1.15"
                        fill={status === 'filled' ? '#86b4e5' : 'none'}
                        d="M4 13 Q2 21 6 22 Q10 23 12 21 Q15 23 18 22 Q22 21 20 13 L18 3 Q16 0 14 4 L12 11 L9 4 Q7 0 6 4Z M4 14H20"
                      />
                    )}
                  </svg>
                  <span>{status ? symbols[status] : '–'}</span>
                </button>
              );
            })}
          </div>
        ))}
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          Szaggatott · vizsgálatlan　 Kék · átemelt　 Zöld · dokumentált　 Narancs · módosított
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5 text-xs">
        {group('Felső', arches[0])}
        {group('Alsó', arches[1])}
        {[1, 2, 3, 4].map((q) =>
          group(
            q + '. kvadráns',
            fdi.filter((n) => n[0] === String(q)),
          ),
        )}
        {group('Mind', fdi)}
        {group(
          'Üresek',
          fdi.filter((n) => !done.includes(n) && !pending.includes(n)),
        )}
        {group('Kijelölés törlése', [])}
      </div>
      {!!pending.length && (
        <button
          type="button"
          className="btn-secondary"
          onClick={async () => {
            const ns = pending.filter((n) => !chosen.length || chosen.includes(n));
            if (
              ns.length &&
              (await confirm(
                'Megvizsgáltad és változatlannak találtad ezeket a foghelyeket?\n' + ns.join(', '),
              ))
            )
              apply(ns.reduce((s, n) => decide(s, 'tooth' + n, 'confirmed'), g));
          }}
        >
          Átemelt helyek ellenőrzése ({pending.filter((n) => !chosen.length || chosen.includes(n)).length})
        </button>
      )}
      {!chosen.length ? (
        <p className="text-sm text-slate-500">
          Jelöld ki a vizsgált foghelyeket, majd válassz állapotot. A kijelölés még nem lelet.
        </p>
      ) : (
        <div className="space-y-3">
          <strong className="block text-sm">
            {chosen.length} kijelölt hely · {chosen.join(', ')}
          </strong>
          {chosen.length > 1 && (
            <p className="text-xs text-slate-500">
              A csoportos jelölés a már dokumentált helyeket kihagyja. Egy foghelyet külön kijelölve
              módosíthatsz.
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(statuses) as Status[])
              .filter((s) => s !== 'blocked')
              .map((s) => (
                <button
                  type="button"
                  key={s}
                  onClick={() => void assign(s)}
                  className="rounded-lg border bg-white px-3 py-2 text-sm text-slate-800 hover:border-teal-600"
                >
                  {statuses[s]}
                </button>
              ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              className="form-input min-w-0 flex-1"
              placeholder="Vizsgálati akadály indoka"
              value={why}
              onChange={(e) => setWhy(e.target.value)}
            />
            <button
              type="button"
              className="btn-secondary"
              disabled={!why.trim()}
              onClick={() => void assign('blocked')}
            >
              Nem vizsgálható
            </button>
          </div>
          {single && (
            <details>
              <summary className="cursor-pointer">Parodontális mérések · {single}</summary>
              <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6">
                {['MB', 'B', 'DB', 'ML', 'L', 'DL'].map((site) => {
                  const key = 'perio' + single + site;
                  return (
                    <label key={site} className="text-xs">
                      {site} (mm)
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        className="form-input mt-1"
                        value={g.fields[key] ?? ''}
                        onChange={(e) =>
                          onChange({ ...p, guide: { ...g, fields: { ...g.fields, [key]: e.target.value } } })
                        }
                      />
                    </label>
                  );
                })}
              </div>
            </details>
          )}
        </div>
      )}
      {single && (
        <div className="space-y-2 rounded-xl border p-3 text-sm [&_li]:border-t [&_li]:py-2 [&_svg]:inline [&_svg]:w-4">
          <strong>{single}. foghely</strong>
          {reviews
            .filter(
              (r) =>
                r.content.guided?.teeth[single] ||
                Object.keys(r.content.guided?.fields ?? {}).some((k) => k.startsWith('perio' + single)),
            )
            .map((r) => {
              const x = r.content.guided!,
                t = x.teeth[single];
              const pd = ['MB', 'B', 'DB', 'ML', 'L', 'DL'].map((s) => x.fields['perio' + single + s] || '–');
              return (
                <p key={r.id}>
                  {r.effectiveOn} · {r.episodeId.slice(0, 8)} · {t && statuses[t.status]}{' '}
                  {pd.some((v) => v !== '–') ? ' · Tasakmélység (mm) ' + pd.join(' / ') : ''}
                </p>
              );
            })}
          <ToothHistory key={single} fdi={Number(single)} {...toothHistory} />
        </div>
      )}
      {agenesis.size > 0 && (
        <p className="text-sm">
          Igazolt fogcsírahiány · {Array.from(agenesis).join(', ')}. A pótlás állapotát külön ellenőrizd.
        </p>
      )}
      <details className="rounded-xl border p-3">
        <summary className="cursor-pointer font-semibold">
          Fogfelszínek, mobilitás, implantátumok és pótlások
        </summary>
        <EpisodeClinicalFields
          dentalOnly
          content={{ ...content, dental: content.dental ?? p.dental }}
          onChange={(c) => {
            const d = c.dental!,
              next = structuredClone(g);
            for (const n of fdi) {
              const x = normalizeToothData(d.meglevoFogak?.[n]),
                prev = normalizeToothData(content.dental?.meglevoFogak?.[n]);
              if (JSON.stringify(x) !== JSON.stringify(prev)) {
                const status = x?.caries ? 'caries' : x?.base;
                if (status) next.teeth[n] = { status, reason: '' };
                else if (prev) delete next.teeth[n];
                if (next.copies['tooth' + n])
                  next.copies['tooth' + n].decision = status ? 'changed' : 'skipped';
              }
            }
            onChange({ ...p, dental: d, guide: next });
          }}
        />
        {(['felso', 'also'] as const).map((jaw) => (
          <div key={jaw} className="mt-4 space-y-3">
            <strong>{jaw === 'felso' ? 'Felső' : 'Alsó'} fogpótlás</strong>
            {(['Mikor', 'Keszito', 'Problema', 'Tipus'] as const).map((suffix, i) => {
              const key = (jaw + 'Fogpotlas' + suffix) as keyof Packet['dental'];
              return (
                <label key={key} className="block text-sm">
                  {['Készítés ideje', 'Készítő', 'Panasz', 'Típus'][i]}
                  <input
                    className="form-input"
                    value={String(p.dental[key] ?? '')}
                    onChange={(e) =>
                      onChange({
                        ...p,
                        dental: { ...p.dental, [key]: e.target.value, [jaw + 'FogpotlasVan']: true },
                      })
                    }
                  />
                </label>
              );
            })}
            <span className="text-sm">Elégedett a pótlással?</span>
            <Choices
              options={['Igen', 'Nem']}
              value={
                p.dental[(jaw + 'FogpotlasElegedett') as keyof Packet['dental']] == null
                  ? ''
                  : p.dental[(jaw + 'FogpotlasElegedett') as keyof Packet['dental']]
                    ? 'Igen'
                    : 'Nem'
              }
              onChange={(v) =>
                onChange({
                  ...p,
                  dental: { ...p.dental, [jaw + 'FogpotlasElegedett']: v ? v === 'Igen' : null },
                })
              }
            />
          </div>
        ))}
      </details>
      <details
        className="min-w-0 overflow-auto rounded-xl border p-3"
        onToggle={(e) => setLegacyPerio(e.currentTarget.open)}
      >
        <summary className="cursor-pointer font-semibold">Korábbi parodontális státusz</summary>
        {legacyPerio && <PerioChart patientId={patientId} isViewOnly />}
      </details>
      <details className="rounded-xl border p-3">
        <summary className="cursor-pointer font-semibold">Állcsontdefektusok és funkció</summary>
        {(['maxilla', 'mandibula'] as const).map((j) => {
          const key = j === 'maxilla' ? 'maxillaDefektusRaszter' : 'mandibulaDefektusRaszter',
            flag = j === 'maxilla' ? 'maxilladefektusVan' : 'mandibuladefektusVan';
          return (
            <DefectRaster
              key={j}
              jaw={j}
              value={p.ancillary[key]}
              onChange={(v) =>
                onChange({ ...p, ancillary: { ...p.ancillary, [key]: v, [flag]: v.length ? true : null } })
              }
            />
          );
        })}
        {(
          [
            'fabianFejerdyProtetikaiOsztalyFelso',
            'fabianFejerdyProtetikaiOsztalyAlso',
            'nyalmirigyAllapot',
          ] as const
        ).map((k, i) => (
          <label key={k} className="mt-3 block text-sm">
            {['Fábián–Fejérdy · felső', 'Fábián–Fejérdy · alsó', 'Nyálmirigy állapota'][i]}
            <input
              className="form-input"
              value={p.ancillary[k] || ''}
              onChange={(e) => onChange({ ...p, ancillary: { ...p.ancillary, [k]: e.target.value } })}
            />
          </label>
        ))}
        {(['nyelvmozgásokAkadályozottak', 'gombocosBeszed'] as const).map((k, i) => (
          <div className="mt-3 space-y-1 text-sm" key={k}>
            {i ? 'Gombócos beszéd' : 'Akadályozott nyelvmozgások'}
            <Choices
              options={['Igen', 'Nem']}
              value={p.ancillary[k] == null ? '' : p.ancillary[k] ? 'Igen' : 'Nem'}
              onChange={(v) =>
                onChange({ ...p, ancillary: { ...p.ancillary, [k]: v ? v === 'Igen' : null } })
              }
            />
          </div>
        ))}
      </details>
    </div>
  );
}
