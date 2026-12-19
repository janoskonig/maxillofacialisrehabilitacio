'use client';

import { Dispatch, SetStateAction, useState, type ReactNode } from 'react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import type { ToothStatus, ToothBase } from '@/hooks/usePatientAutoSave';
import { useBreakpoint } from '@/hooks/useBreakpoint';
import { MobileBottomSheet } from '@/components/mobile/MobileBottomSheet';
import { Tooth } from './Tooth';
import { ToothShape } from './ToothShape';
import { ToothShapeChart } from './ToothShapeChart';
import { ToothEditor, BaseChips } from './ToothEditor';
import { ToothSurfacePicker } from './ToothSurfacePicker';
import { PinchPan } from './PinchPan';
import { OdontogramStyleToggle, useOdontogramStyle, type OdontogramStyle } from './odontogram-style';
import {
  readConditions,
  writeConditions,
  patchToothConditions,
  archSummary,
  supportsSurfaces,
  surfacesOf,
  BASE_LABELS,
  UPPER_ROW,
  LOWER_ROW,
  UPPER_TEETH,
  LOWER_TEETH,
  type ToothConditions,
} from './tooth-conditions';
import {
  cycleSurfaceMark,
  setSurface,
  countSurfaceMarks,
  describeSurfaces,
  SURFACE_MARKS,
  SURFACE_MARK_COLORS,
  SURFACE_MARK_LABELS,
  type SurfaceKey,
} from './tooth-surfaces';
import { positionCode,positionLabel } from '@/lib/prosthesis-components';
import { normalizeToothData } from '@/lib/tooth-data';

// An episode has explicit observations. An untouched position is unknown.
export interface ExamChart {
  positions: Record<string, { label: string; locked: boolean; pending: boolean }>;
  toolbar: ReactNode;
  confirm: (message: string) => Promise<boolean>;
  editor: (position: string) => ReactNode;
}

interface OdontogramProps {
  exam?: ExamChart;
  fogak: Record<string, ToothStatus>;
  setFogak: Dispatch<SetStateAction<Record<string, ToothStatus>>>;
  editing: boolean;
  isViewOnly: boolean;
  /** Fábián–Fejérdy protetikai osztály mezők — az ívek köré renderelve, ha megadva. */
  fabianFelsoField?: UseFormRegisterReturn;
  fabianAlsoField?: UseFormRegisterReturn;
  fabianOptions?: readonly string[];
}

function FabianFejerdyControl({
  jaw,
  field,
  options,
  isViewOnly,
  className = '',
}: {
  jaw: 'felso' | 'also';
  field?: UseFormRegisterReturn;
  options?: readonly string[];
  isViewOnly: boolean;
  className?: string;
}) {
  if (!field || !options) return null;
  return (
    <div className={`flex items-center justify-end gap-2 ${className}`}>
      <span className="text-[11px] font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">
        Fábián–Fejérdy · {jaw === 'felso' ? 'felső' : 'alsó'}
      </span>
      <select
        {...field}
        disabled={isViewOnly}
        className="text-xs rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-800 dark:text-gray-100 py-1 pl-2 pr-6 focus:ring-medical-primary focus:border-medical-primary disabled:opacity-100 disabled:cursor-default"
        aria-label={`Fábián–Fejérdy protetikai osztály – ${jaw === 'felso' ? 'felső' : 'alsó'} állcsont`}
      >
        <option value="">—</option>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </div>
  );
}

function applyTooth(
  setFogak: Dispatch<SetStateAction<Record<string, ToothStatus>>>,
  tooth: string,
  patch: Partial<ToothConditions>,
  exam?: ExamChart,
) {
  setFogak((prev) => {
    const explicitSound = patch.base === 'sound' || normalizeToothData(prev[tooth])?.base === 'sound';
    const stored = patchToothConditions(prev[tooth],patch) ??
      (exam && explicitSound ? { base: 'sound' as const } : undefined);
    const ns = { ...prev };
    if (stored === undefined) delete ns[tooth];
    else ns[tooth] = stored;
    return ns;
  });
}

/**
 * Egy felszín jelölésének léptetése (ép → szuvas → tömött → ép) az íven.
 * A ciklust az updateren belül számoljuk, hogy a gyors, egymás utáni
 * koppintások ne dolgozzanak elavult állapotból.
 */
function cycleToothSurface(
  setFogak: Dispatch<SetStateAction<Record<string, ToothStatus>>>,
  tooth: string,
  surface: SurfaceKey,
  exam?: ExamChart,
) {
  setFogak((prev) => {
    const current = readConditions(prev[tooth]);
    if (!supportsSurfaces(current.base)) return prev;
    const surfaces = surfacesOf(current);
    const next: ToothConditions = {
      ...current,
      surfaces: setSurface(surfaces, surface, cycleSurfaceMark(surfaces[surface])),
    };
    const stored = exam
      ? patchToothConditions(prev[tooth], { surfaces: next.surfaces }) ??
        (normalizeToothData(prev[tooth])?.base === 'sound' ? { base: 'sound' as const } : undefined)
      : writeConditions(next);
    const ns = { ...prev };
    if (stored === undefined) delete ns[tooth];
    else ns[tooth] = stored;
    return ns;
  });
}

/** Egy alapállapotot alkalmaz több fogra egyszerre (batch). */
function applyBaseToMany(
  setFogak: Dispatch<SetStateAction<Record<string, ToothStatus>>>,
  teeth: string[],
  base: ToothBase,
  exam?: ExamChart,
) {
  setFogak((prev) => {
    const ns = { ...prev };
    for (const t of teeth) {
      const next: ToothConditions = { ...readConditions(prev[t]), base };
      const stored = writeConditions(next) ?? (exam && base === 'sound' ? { base } : undefined);
      if (stored === undefined) delete ns[t];
      else ns[t] = stored;
    }
    return ns;
  });
}

function setArchMissing(
  setFogak: Dispatch<SetStateAction<Record<string, ToothStatus>>>,
  teeth: string[]
) {
  setFogak((prev) => {
    const allMissing = teeth.every((t) => readConditions(prev[t]).base === 'missing');
    const ns = { ...prev };
    for (const t of teeth) {
      if (allMissing) {
        const finding={...(normalizeToothData(prev[t])??{})};delete finding.base;if(finding.status==='M')delete finding.status;
        if(Object.keys(finding).length)ns[t]=finding;else delete ns[t];
      } else {
        const finding={...(normalizeToothData(prev[t])??{}),base:'missing' as const};delete finding.surfaces;
        ns[t] = finding;
      }
    }
    return ns;
  });
}

const LEGEND: Array<{ base: ToothBase; label: string }> = [
  { base: 'sound', label: 'Ép' },
  { base: 'missing', label: 'Hiányzó' },
  { base: 'filled', label: 'Tömött' },
  { base: 'crown', label: 'Korona' },
  { base: 'root_canal', label: 'Gyökértömött' },
  { base: 'implant', label: 'Implantátum' },
];

// Ív-elrendezés (egyetlen, fit-to-width SVG koordinátái).
const TW = 28; // egy fog dobozszélessége
const GAP = 2; // fogak közti rés
const MID = 10; // extra rés a középvonalban (8. fog után)
const VH = 52; // viewBox magasság
const TH = 40; // egy fog dobozmagassága

/**
 * A kiválasztott fog nagyítása. Mobilon nagyobb, mert ott a felszín-mezők
 * érintéssel is célozhatók legyenek. A nagyítás mindig az ívtől ELFELÉ
 * (a fogszámoktól és a szemközti ívtől távolodva) történik, így a kinagyított
 * fog nem takarja el a fogszámot és a másik ívet.
 */
const FOCUS_SCALE_DESKTOP = 1.6;
const FOCUS_SCALE_MOBILE = 2;

function toothX(i: number): number {
  return i * (TW + GAP) + (i > 7 ? MID : 0);
}

function Arch({
  teeth,
  fogak,
  numberPosition,
  focus,
  batch,
  dim,
  onSelect,
  odoStyle,
  focusScale,
  onSurfaceClick,
  exam,
}: {
  exam?: ExamChart;
  teeth: number[];
  fogak: Record<string, ToothStatus>;
  numberPosition: 'below' | 'above';
  focus: string | null;
  batch?: Set<string>;
  dim: boolean;
  onSelect?: (t: string) => void;
  odoStyle: OdontogramStyle;
  focusScale: number;
  /** Ha megadva, a kiválasztott fog felszín-mezői közvetlenül kattinthatók. */
  onSurfaceClick?: (tooth: string, surface: SurfaceKey) => void;
}) {
  const toothY = numberPosition === 'above' ? 11 : 0;
  const numY = numberPosition === 'above' ? 8 : 48;
  // A fogszámok a felső ívnél alul, az alsónál felül vannak: a nagyítás
  // mindig az ellenkező irányba nő, hogy a szám olvasható maradjon.
  const growUp = numberPosition === 'below';
  const cx = 14;
  const W = toothX(teeth.length - 1) + TW;
  // Hely a kinagyított fognak, viewBox-egységben (így a konténer szélességétől
  // függetlenül pontos, és a mobil pinch-zoom rétege sem vágja le).
  const pad = TH * (focusScale - 1);

  function renderTooth(tooth: number, i: number) {
    const t = String(tooth);
    const x = toothX(i);
    const isFocus = focus === t;
    const isBatch = batch?.has(t) ?? false;
    const position = exam?.positions[t];
    const label = exam ? position?.label ?? 'Nincs adat' : null;
    const op = dim && !isFocus && !isBatch ? 0.28 : exam && !position && !isFocus ? 0.35 : 1;
    const s = isFocus ? focusScale : 1;
    const pivotY = growUp ? TH : 0;

    // Vízszintes korrekció: az ív szélén álló fog nagyítva se lógjon ki.
    const scaledLeft = x + cx - cx * s;
    const dx =
      scaledLeft < 0 ? -scaledLeft : Math.min(0, W - (scaledLeft + TW * s));
    const boxX = scaledLeft + dx;
    const boxY = toothY + (growUp ? TH - TH * s : 0);

    const conditions = readConditions(fogak[t]);
    const surfacesClickable = !position?.locked && isFocus && !!onSurfaceClick && supportsSurfaces(conditions.base);
    // A kiválasztott, felszín-jelölhető fogon a koppintás a felszínt jelöli —
    // ilyenkor a fogra kattintás nem szünteti meg a kiválasztást (elütés ellen).
    const handleSelect = onSelect && !surfacesClickable ? () => onSelect(t) : undefined;

    return (
      <g
        key={t}
        role={exam && onSelect ? 'button' : undefined}
        aria-label={exam ? t + '. foghely · ' + label : undefined}
        aria-pressed={exam && onSelect ? isFocus || isBatch : undefined}
        tabIndex={exam && onSelect ? 0 : undefined}
        onKeyDown={exam && onSelect ? e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(t); }
        } : undefined}
        onClick={handleSelect}
        style={onSelect ? { cursor: 'pointer' } : undefined}
      >
        <title>{t}. fog · {label ?? BASE_LABELS[conditions.base]}{conditions.components?.length?` · ${conditions.components.map(role=>positionLabel(role,true)).join('; ')}`:''}</title>
        {/* Kattintás-felület a fog teljes oszlopán — a rajz ALATT, hogy a
            felszín-mezők kattintása elérje a rajzot. */}
        {onSelect && (
          <rect x={x} y={0} width={TW} height={VH} fill="transparent">
            <title>{t} fog</title>
          </rect>
        )}
        {(isFocus || isBatch) && (
          <rect
            x={boxX + 1}
            y={boxY + 0.5}
            width={TW * s - 2}
            height={TH * s - 1}
            rx={6}
            fill={isFocus ? '#2563eb' : '#6366f1'}
            opacity={isFocus ? 0.1 : 0.18}
            stroke={isFocus ? '#2563eb' : '#6366f1'}
            strokeWidth={1.4}
          />
        )}
        <g
          opacity={op}
          transform={`translate(${x + dx}, ${toothY}) translate(${cx}, ${pivotY}) scale(${s}) translate(${-cx}, ${-pivotY})`}
          style={{ transition: 'opacity .15s' }}
        >
          {position?.locked && conditions.base !== 'missing' ? (
            <text x="14" y="26" textAnchor="middle" fill="#b45309" fontSize="18">!</text>
          ) : odoStyle === 'chart' ? (
            <ToothShapeChart
              fdi={tooth}
              conditions={conditions}
              onSurfaceClick={
                surfacesClickable ? (surface) => onSurfaceClick!(t, surface) : undefined
              }
            />
          ) : (
            <ToothShape fdi={tooth} conditions={conditions} />
          )}
        </g>
        <text
          x={x + 14}
          y={numY}
          textAnchor="middle"
          fontSize="7.5"
          fill={isFocus ? '#1e40af' : position?.pending ? '#b45309' : position ? '#08756e' : '#9ca3af'}
          fontWeight={isFocus ? 700 : 400}
        >
          {tooth}
        </text>
        {!!conditions.components?.length&&<text x={x+TW/2} y={numberPosition==='above'?51:58} textAnchor="middle" fontSize="6" fill="#0f766e">{conditions.components.length<=2?conditions.components.map(positionCode).join('+'):`P${conditions.components.length}`}</text>}
      </g>
    );
  }

  // A kiválasztott fog rajzolódjon utoljára: nagyítva átfedi a szomszédait.
  const order = teeth.map((tooth, i) => ({ tooth, i }));
  order.sort((a, b) => Number(focus === String(a.tooth)) - Number(focus === String(b.tooth)));

  return (
    <svg
      viewBox={`0 ${growUp ? -pad : 0} ${W} ${VH + pad + (teeth.some(tooth=>readConditions(fogak[String(tooth)]).components?.length)?8:0)}`}
      width="100%"
      preserveAspectRatio="xMidYMid meet"
      style={{ display: 'block', overflow: 'visible' }}
    >
      {order.map(({ tooth, i }) => renderTooth(tooth, i))}
    </svg>
  );
}

export function Odontogram({
  fogak,
  setFogak,
  editing,
  isViewOnly,
  fabianFelsoField,
  fabianAlsoField,
  fabianOptions,
  exam,
}: OdontogramProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [batch, setBatch] = useState<Set<string>>(new Set());
  const [mobileWarningDismissed, setMobileWarningDismissed] = useState(false);
  // Mobilon a fog kiválasztása még nem nyitja meg a teljes szerkesztőt: előbb
  // az íven lehet felszínt jelölni, a részletes szerkesztő gombbal hívható.
  const [mobileEditorOpen, setMobileEditorOpen] = useState(false);
  const [odoStyle] = useOdontogramStyle();
  const breakpoint = useBreakpoint();
  const isMobile = breakpoint === 'mobile';
  const canEdit = editing && !isViewOnly;

  const upper = archSummary(fogak, UPPER_TEETH);
  const lower = archSummary(fogak, LOWER_TEETH);
  const sel = selected ? readConditions(fogak[selected]) : null;
  const observation = selected ? exam?.positions[selected] : undefined;
  const selectionLabel = exam ? observation?.label ?? 'Nincs adat' : sel ? BASE_LABELS[sel.base] : undefined;
  const available = (teeth: string[]) => teeth.filter(t => !exam?.positions[t]?.locked);
  const selSurfaces = sel ? surfacesOf(sel) : {};
  const selSurfaceCount = countSurfaceMarks(selSurfaces);

  function handleSelect(t: string) {
    if (batchMode) {
      if (exam?.positions[t]?.locked) return;
      setBatch((prev) => {
        const ns = new Set(prev);
        if (ns.has(t)) ns.delete(t);
        else ns.add(t);
        return ns;
      });
    } else {
      setSelected((prev) => (prev === t ? null : t));
      setMobileEditorOpen(false);
    }
  }

  function closeSelection() {
    setSelected(null);
    setMobileEditorOpen(false);
  }

  function exitBatch() {
    setBatchMode(false);
    setBatch(new Set());
  }

  async function toggleArch(teeth: string[]) {
    const targets = available(teeth);
    if (!targets.length) return;
    if (exam && targets.some(t => exam.positions[t])) {
      const clear = targets.every(t => readConditions(fogak[t]).base === 'missing');
      const message = clear ? 'Törlöd a hiány jelölését az alábbi foghelyeken?' :
        'Hiányzóként jelölöd az alábbi fogakat? Ezzel a korábbi fogfelszíni jelöléseiket is törlöd.';
      if (!await exam.confirm(message + '\n' + targets.join(', '))) return;
    }
    setArchMissing(setFogak, targets);
  }

  async function applyBatch(base: ToothBase) {
    const targets = available(Array.from(batch));
    if (exam && targets.some(t => exam.positions[t]) &&
      !await exam.confirm('Módosítod a kijelölt foghelyek állapotát (' + BASE_LABELS[base] + ')?\n' + targets.join(', '))) return;
    applyBaseToMany(setFogak, targets, base, exam);
    exitBatch();
  }

  const focusForArch = canEdit && !batchMode ? selected : null;
  const dim = canEdit && (!!selected || batch.size > 0);
  const focusScale = isMobile ? FOCUS_SCALE_MOBILE : FOCUS_SCALE_DESKTOP;
  // A grafikus nézetben a kiválasztott fog felszínei közvetlenül jelölhetők.
  const archSurfaceClick =
    canEdit && !batchMode && odoStyle === 'chart'
      ? (tooth: string, surface: SurfaceKey) => cycleToothSurface(setFogak, tooth, surface, exam)
      : undefined;
  const selSurfacesEditable = !observation?.locked && !!sel && supportsSurfaces(sel.base) && odoStyle === 'chart';

  const archBlock = (
    <>
      <Arch
        exam={exam}
        teeth={UPPER_ROW}
        fogak={fogak}
        numberPosition="below"
        focus={focusForArch}
        batch={batchMode ? batch : undefined}
        dim={dim}
        onSelect={canEdit ? handleSelect : undefined}
        odoStyle={odoStyle}
        focusScale={focusScale}
        onSurfaceClick={archSurfaceClick}
      />
      <div className="flex items-center gap-2 my-1">
        <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
        <span className="text-[10px] text-gray-400 dark:text-gray-500">jobb · bal</span>
        <div className="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
      </div>
      <Arch
        exam={exam}
        teeth={LOWER_ROW}
        fogak={fogak}
        numberPosition="above"
        focus={focusForArch}
        batch={batchMode ? batch : undefined}
        dim={dim}
        onSelect={canEdit ? handleSelect : undefined}
        odoStyle={odoStyle}
        focusScale={focusScale}
        onSurfaceClick={archSurfaceClick}
      />
    </>
  );

  // A mobil szerkesztő sheet csak külön kérésre nyílik (a kiválasztás önmagában
  // az íven enged felszínt jelölni — a sheet elfedné az ívet).
  const sheetOpen = isMobile && canEdit && !batchMode && !!selected && mobileEditorOpen;
  const batchSheetOpen = isMobile && canEdit && batchMode && batch.size > 0;

  return (
    <div>
      <div className="bg-gray-50 dark:bg-gray-800/40 rounded-lg p-3 sm:p-4 overflow-x-clip">
        <div className="max-w-xl mx-auto min-w-0">
          <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
            <OdontogramStyleToggle />
            <FabianFejerdyControl jaw="felso" field={fabianFelsoField} options={fabianOptions} isViewOnly={isViewOnly} />
          </div>
          {isMobile ? <PinchPan>{archBlock}</PinchPan> : archBlock}
          <FabianFejerdyControl jaw="also" field={fabianAlsoField} options={fabianOptions} isViewOnly={isViewOnly} className="mt-2" />
        </div>
      </div>

      {/* Mobil: a kiválasztott fog kompakt sávja közvetlenül az ív alatt —
          a felszínek az íven jelölhetők, a teljes szerkesztő gombbal nyílik. */}
      {isMobile && canEdit && !batchMode && selected && sel && (
        <div className="mt-3 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/60 dark:bg-blue-950/30 p-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Tooth fdi={selected} conditions={sel} size={22} showNumber={false} />
            <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{selected}. fog</span>
            <span className="text-xs text-gray-500 dark:text-gray-400">{selectionLabel}</span>
          </div>
          {!!sel.components?.length&&<p className="mt-2 text-xs text-teal-700 dark:text-teal-300">{sel.components.map(role=>positionLabel(role,true)).join(' · ')}</p>}
          {selSurfacesEditable && (
            <>
              <p className="text-[11px] text-gray-600 dark:text-gray-300 mt-1.5">
                Koppintson a felszínekre a kinagyított fogon vagy az alábbi jelölőn.
                {selSurfaceCount > 0 && ` — ${describeSurfaces(selected, selSurfaces)}`}
              </p>
              <div className="mt-2">
                <ToothSurfacePicker
                  fdi={selected}
                  conditions={sel}
                  onChange={(surfaces) => applyTooth(setFogak, selected, { surfaces }, exam)}
                  touch
                />
              </div>
            </>
          )}
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              onClick={() => setMobileEditorOpen(true)}
              className="flex-1 min-h-[44px] px-3 text-sm rounded-md bg-medical-primary text-white font-medium"
            >
              Részletes szerkesztés
            </button>
            <button
              type="button"
              onClick={closeSelection}
              className="min-h-[44px] px-4 text-sm rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-200"
            >
              Kész
            </button>
          </div>
        </div>
      )}

      {/* Jelmagyarázat + összegzés */}
      <div className="flex items-center gap-x-4 gap-y-1 flex-wrap mt-3 text-xs text-gray-600 dark:text-gray-300 max-w-full min-w-0">
        {LEGEND.map((l) => (
          <span key={l.base} className="inline-flex items-center gap-1.5">
            <Tooth fdi={11} conditions={{ base: l.base, caries: false, periapical: false, mobility: 0 }} size={16} showNumber={false} />
            {l.label}
          </span>
        ))}
        {odoStyle === 'chart' &&
          SURFACE_MARKS.map((mark) => (
            <span key={mark} className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="inline-block w-3 h-3 rounded-sm border border-gray-400 dark:border-gray-500"
                style={{ backgroundColor: SURFACE_MARK_COLORS[mark] }}
              />
              {SURFACE_MARK_LABELS[mark].toLowerCase()} felszín
            </span>
          ))}
        {exam ? exam.toolbar : <span className="basis-full sm:basis-auto sm:ml-auto min-w-0 text-gray-500 dark:text-gray-400">
          Felső: {upper.present} megvan · {upper.missing} hiányzó · Alsó: {lower.present} megvan · {lower.missing} hiányzó
        </span>}
      </div>

      {!canEdit&&Object.entries(fogak).some(([,value])=>readConditions(value).components?.length)&&<details className="mt-3 rounded-xl border p-3 text-sm"><summary className="cursor-pointer font-medium">Megfigyelt fogpótlási elemek foghelyenként</summary><ul className="mt-2 space-y-2 text-xs">{Object.entries(fogak).sort(([a],[b])=>Number(a)-Number(b)).flatMap(([tooth,value])=>(readConditions(value).components??[]).map(role=><li key={`${tooth}:${role}`}>{tooth}. foghely · {positionLabel(role,true)}</li>))}</ul></details>}

      {canEdit && (
        <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2">
          {batchMode
            ? 'Koppintson a fogakra a kijelöléshez, majd válasszon egy közös státuszt.'
            : isMobile
              ? selSurfacesEditable
                ? 'A kiválasztott fog felszíneire koppintva jelölhet · két ujjal nagyíthat a pontos célzáshoz.'
                : 'Koppintson egy fogra a kiválasztáshoz · két ujjal nagyíthat a pontos célzáshoz.'
              : selSurfacesEditable
                ? 'A kiválasztott fog felszíneire kattintva jelölhet szuvas / tömött felszínt (ép → szuvas → tömött).'
                : 'Kattintson egy fogra a státusza beállításához.'}
        </p>
      )}

      {/* Szerkesztő eszköztár */}
      {canEdit && (
        <div className="mt-4 border-t border-gray-200 dark:border-gray-700 pt-4">
          <div className="flex flex-wrap gap-2 mb-3">
            <button
              type="button"
              onClick={() => void toggleArch(UPPER_TEETH)}
              className="px-3 py-1.5 text-xs rounded border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-700 dark:hover:bg-gray-800/50"
            >
              Felső teljes fogatlanság
            </button>
            <button
              type="button"
              onClick={() => void toggleArch(LOWER_TEETH)}
              className="px-3 py-1.5 text-xs rounded border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-700 dark:hover:bg-gray-800/50"
            >
              Alsó teljes fogatlanság
            </button>
            <button
              type="button"
              onClick={() => {
                if (batchMode) exitBatch();
                else {
                  setBatchMode(true);
                  closeSelection();
                }
              }}
              className={`px-3 py-1.5 text-xs rounded border transition-colors ${
                batchMode
                  ? 'bg-indigo-600 text-white border-indigo-600'
                  : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-700 dark:hover:bg-gray-800/50'
              }`}
            >
              {batchMode ? `Több fog mód kész (${batch.size})` : 'Több fog egyszerre'}
            </button>
          </div>

          {/* Batch panel (desktop/tablet inline) */}
          {batchMode && !isMobile && (
            <div className="rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3">
              {batch.size === 0 ? (
                <p className="text-sm text-indigo-700 dark:text-indigo-300">
                  Jelöljön ki fogakat az íven, majd válasszon egy közös státuszt.
                </p>
              ) : (
                <>
                  <div className="text-xs text-indigo-700 dark:text-indigo-300 mb-2 font-medium">
                    {batch.size} fog kijelölve — válasszon közös státuszt:
                  </div>
                  <BaseChips value={null} onPick={applyBatch} />
                </>
              )}
            </div>
          )}

          {/* Egy fog szerkesztője (desktop/tablet inline) */}
          {!batchMode && !isMobile && selected && sel && (
            <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-3">
              <div className="flex items-center gap-2 mb-3">
                <Tooth fdi={selected} conditions={sel} size={22} showNumber={false} />
                <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{selected}. fog</span>
                <span className="text-xs text-gray-400 dark:text-gray-500">({selectionLabel})</span>
                <button
                  type="button"
                  onClick={closeSelection}
                  className="ml-auto text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  Bezárás
                </button>
              </div>
              {exam?.editor(selected)}
              {!observation?.locked && <ToothEditor
                unrecorded={!!exam && !normalizeToothData(fogak[selected])?.base}
                fdi={selected}
                conditions={sel}
                onChange={(patch) => applyTooth(setFogak, selected, patch, exam)}
              />}
            </div>
          )}

          {!batchMode && !isMobile && !selected && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Kattintson egy fogra a státusza beállításához.
            </p>
          )}
        </div>
      )}

      {/* Mobil: egy fog szerkesztője bottom sheetben */}
      <MobileBottomSheet
        open={sheetOpen}
        onOpenChange={(o) => { if (!o) setMobileEditorOpen(false); }}
        title={selected ? `${selected}. fog` : undefined}
        description={selectionLabel}
      >
        {sel && selected && (
          <div>
            {!mobileWarningDismissed && (
              <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/40 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-300">
                <span aria-hidden>⚠️</span>
                <span className="flex-1">
                  Mobilon a pontos fogstátusz-szerkesztés nehézkes — gyors módosításra jó,
                  részletes felvételhez asztali gép ajánlott.
                </span>
                <button
                  type="button"
                  onClick={() => setMobileWarningDismissed(true)}
                  className="text-amber-600 dark:text-amber-400"
                  aria-label="Figyelmeztetés elrejtése"
                >
                  ✕
                </button>
              </div>
            )}
            {exam?.editor(selected)}
            {!observation?.locked && <ToothEditor
              unrecorded={!!exam && !normalizeToothData(fogak[selected])?.base}
              fdi={selected}
              conditions={sel}
              onChange={(patch) => applyTooth(setFogak, selected, patch, exam)}
              touch
            />}
          </div>
        )}
      </MobileBottomSheet>

      {/* Mobil: batch közös státusz bottom sheetben */}
      <MobileBottomSheet
        open={batchSheetOpen}
        onOpenChange={(o) => { if (!o) setBatch(new Set()); }}
        title={`${batch.size} fog közös státusza`}
        description="Válasszon egy állapotot, amit minden kijelölt fogra alkalmazunk."
      >
        <BaseChips value={null} onPick={applyBatch} touch />
      </MobileBottomSheet>
    </div>
  );
}
