'use client';

import { useId, useMemo } from 'react';
import type { ReactNode } from 'react';
import { Eraser } from 'lucide-react';
import { normalizeDefectRaster, summarizeDefectRaster, toggleDefectCell } from '@/lib/defect-raster';
import { MANDIBULA_DEFECT_REGIONS, mandibulaRegion } from '@/lib/mandibula-defect-regions';
import type { MandibulaDefectRegionKey } from '@/lib/mandibula-defect-regions';

// Okkluzális nézet: a beteg jobb oldala a képernyő bal oldalán látható.
// A páros régiók ugyanannak a görbének a középvonalra tükrözött másai.
const LATERAL_RIDGE = 'M125 113 C92 148 72 222 66 322 L108 328 C112 254 124 192 144 151 Z';
const LABIAL_FOLD = 'M220 48 C132 48 61 85 42 190 L82 202 C93 158 109 130 125 113 Q173 89 220 89 Z';
const BUCCAL_SHELF = 'M42 190 L82 202 C73 240 68 279 66 322 L52 348 Q25 345 28 318 Z';
const PARALINGUAL = 'M121 217 L153 230 C143 268 143 308 151 342 L108 348 L108 328 C111 285 115 249 121 217 Z';
const TUBERCULUM = 'M66 322 L108 328 L108 348 Q105 372 78 368 Q52 367 52 348 Z';

type RegionShape = {
  path: string;
  label: [number, number];
  mirror?: boolean;
  tissue: 'ridge' | 'fold' | 'lingual' | 'tuberculum';
};
const SHAPES: Record<MandibulaDefectRegionKey, RegionShape> = {
  'mand-frontal-ridge': {
    path: 'M125 113 Q220 65 315 113 L296 151 Q220 116 144 151 Z',
    label: [220, 113],
    tissue: 'ridge',
  },
  'mand-lateral-ridge-left': { path: LATERAL_RIDGE, label: [101, 222], mirror: true, tissue: 'ridge' },
  'mand-lateral-ridge-right': { path: LATERAL_RIDGE, label: [101, 222], tissue: 'ridge' },
  'mand-labial-fold-right': { path: LABIAL_FOLD, label: [134, 80], tissue: 'fold' },
  'mand-labial-fold-left': { path: LABIAL_FOLD, label: [134, 80], mirror: true, tissue: 'fold' },
  // Egyetlen összefüggő terület a frenulum mindkét oldalán.
  'mand-sublingual': {
    path: 'M144 151 Q220 116 296 151 Q311 181 319 217 L287 230 Q277 181 220 179 Q163 181 153 230 L121 217 Q129 181 144 151 Z',
    label: [220, 157],
    tissue: 'lingual',
  },
  'mand-buccal-shelf-right': { path: BUCCAL_SHELF, label: [49, 271], tissue: 'fold' },
  'mand-buccal-shelf-left': { path: BUCCAL_SHELF, label: [49, 271], mirror: true, tissue: 'fold' },
  'mand-paralingual-right': { path: PARALINGUAL, label: [130, 282], tissue: 'lingual' },
  'mand-paralingual-left': { path: PARALINGUAL, label: [130, 282], mirror: true, tissue: 'lingual' },
  'mand-tuberculum-right': { path: TUBERCULUM, label: [82, 348], tissue: 'tuberculum' },
  'mand-tuberculum-left': { path: TUBERCULUM, label: [82, 348], mirror: true, tissue: 'tuberculum' },
};

const TISSUE_CLASSES = {
  ridge: 'fill-[#eee8da] stroke-[#b5aa8e] dark:fill-gray-700 dark:stroke-gray-500',
  fold: 'fill-[#f7e3de] stroke-[#ccaaa2] dark:fill-[#4a3034] dark:stroke-[#9c7478]',
  lingual: 'fill-[#deeeea] stroke-[#8aada5] dark:fill-[#263e3b] dark:stroke-[#729a92]',
  tuberculum: 'fill-[#f2e2c8] stroke-[#b8a079] dark:fill-[#4b4030] dark:stroke-[#aa936c]',
};

interface Props {
  value: string[] | null | undefined;
  onChange?: (regions: string[]) => void;
  readOnly?: boolean;
  hideSummary?: boolean;
  legacyRaster?: ReactNode;
}

export function MandibulaDefectRegions({
  value,
  onChange,
  readOnly = false,
  hideSummary = false,
  legacyRaster,
}: Props) {
  const descriptionId = useId();
  const cells = useMemo(() => normalizeDefectRaster('mandibula', value), [value]);
  const regionKeys = cells.filter((key) => !!mandibulaRegion(key));
  const legacyKeys = cells.filter((key) => !mandibulaRegion(key));
  const selected = new Set(regionKeys);
  const editable = !readOnly && !!onChange;
  const summary = summarizeDefectRaster('mandibula', regionKeys);

  const toggle = (key: MandibulaDefectRegionKey) => {
    if (editable) onChange?.(toggleDefectCell('mandibula', cells, key));
  };

  return (
    <div data-testid="defect-raster-mandibula" className="space-y-3">
      <svg
        viewBox="0 0 440 400"
        role="group"
        aria-label="Mandibula defektusrégiók"
        aria-describedby={descriptionId}
        className="mx-auto h-auto w-full max-w-[440px] select-none"
      >
        <text x="28" y="24" className="fill-gray-500 text-[11px] font-semibold dark:fill-gray-400">
          JOBB
        </text>
        <text
          x="412"
          y="24"
          textAnchor="end"
          className="fill-gray-500 text-[11px] font-semibold dark:fill-gray-400"
        >
          BAL
        </text>
        <text x="220" y="24" textAnchor="middle" className="fill-gray-400 text-[10px] dark:fill-gray-500">
          elöl
        </text>
        <text x="220" y="388" textAnchor="middle" className="fill-gray-400 text-[10px] dark:fill-gray-500">
          hátul
        </text>

        {/* A nyelv csak tájékozódási pont, nem jelölhető régió. */}
        <path
          d="M162 358 C151 324 151 265 167 232 Q180 210 220 210 Q260 210 273 232 C289 265 289 324 278 358"
          className="fill-gray-50 stroke-gray-200 dark:fill-gray-800/50 dark:stroke-gray-700"
          strokeWidth="1"
        />
        <text x="220" y="299" textAnchor="middle" className="fill-gray-400 text-[11px] dark:fill-gray-500">
          nyelv
        </text>

        {MANDIBULA_DEFECT_REGIONS.map((region) => {
          const shape = SHAPES[region.key];
          const isOn = selected.has(region.key);
          const labelX = shape.mirror ? 440 - shape.label[0] : shape.label[0];
          return (
            <g
              key={region.key}
              role="checkbox"
              aria-label={`${region.number}. ${region.label} (ábra)`}
              aria-checked={isOn}
              aria-disabled={!editable || undefined}
              tabIndex={editable ? 0 : -1}
              onClick={() => toggle(region.key)}
              onKeyDown={(event) => {
                if (event.key === ' ' || event.key === 'Enter') {
                  event.preventDefault();
                  toggle(region.key);
                }
              }}
              className={`group outline-none ${editable ? 'cursor-pointer' : ''}`}
            >
              <title>{`${region.number}. ${region.label}${'description' in region ? ` – ${region.description}` : ''}`}</title>
              <path
                d={shape.path}
                transform={shape.mirror ? 'translate(440 0) scale(-1 1)' : undefined}
                strokeWidth={isOn ? 2.5 : 1.2}
                className={[
                  isOn
                    ? 'fill-rose-400 stroke-rose-700 dark:fill-rose-700 dark:stroke-rose-300'
                    : TISSUE_CLASSES[shape.tissue],
                  editable
                    ? 'group-hover:stroke-rose-600 group-hover:stroke-[2.5] group-focus-visible:stroke-medical-primary group-focus-visible:stroke-[3]'
                    : '',
                ].join(' ')}
              />
              <circle
                cx={labelX}
                cy={shape.label[1]}
                r="12"
                pointerEvents="none"
                className={isOn ? 'fill-rose-800 dark:fill-rose-100' : 'fill-white/90 dark:fill-gray-900/80'}
              />
              <text
                x={labelX}
                y={shape.label[1] + 4}
                textAnchor="middle"
                pointerEvents="none"
                className={`text-[11px] font-semibold ${isOn ? 'fill-white dark:fill-rose-900' : 'fill-gray-700 dark:fill-gray-200'}`}
              >
                {region.number}
              </text>
            </g>
          );
        })}

        <g pointerEvents="none" aria-hidden="true">
          {/* A frenulum jelzése nem osztja két külön régióra a 6-os területet. */}
          <path
            d="M220 174 L220 231"
            className="stroke-gray-400 dark:stroke-gray-500"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <text x="220" y="248" textAnchor="middle" className="fill-gray-400 text-[9px] dark:fill-gray-500">
            frenulum linguae
          </text>
          {/* A sublingualis/paralingualis határ: a linea mylohyoidea kezdete. */}
          <circle cx="121" cy="217" r="2.5" className="fill-gray-500 dark:fill-gray-400" />
          <circle cx="319" cy="217" r="2.5" className="fill-gray-500 dark:fill-gray-400" />
        </g>
      </svg>

      <p id={descriptionId} className="text-[11px] text-gray-500 dark:text-gray-400">
        Sematikus okkluzális nézet. A jobb és bal oldal a beteg nézőpontját követi.
        {editable && ' Jelölje az érintett régiókat az ábrán vagy a listában.'}
      </p>

      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2" role="group" aria-label="Mandibula régiólista">
        {MANDIBULA_DEFECT_REGIONS.map((region) => (
          <label
            key={region.key}
            className={[
              'flex items-start gap-2 rounded-md border px-2 py-2 text-xs leading-5',
              selected.has(region.key)
                ? 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-700 dark:bg-rose-950/40 dark:text-rose-100'
                : 'border-gray-200 text-gray-700 dark:border-gray-700 dark:text-gray-300',
              editable ? 'cursor-pointer hover:border-rose-400' : '',
            ].join(' ')}
          >
            <input
              type="checkbox"
              checked={selected.has(region.key)}
              disabled={!editable}
              onChange={() => toggle(region.key)}
              className="mt-1 h-3.5 w-3.5 shrink-0 accent-rose-600"
            />
            <span>
              {region.number}. {region.label}
            </span>
          </label>
        ))}
      </div>

      <div className="space-y-1 text-[11px] leading-relaxed text-gray-500 dark:text-gray-400">
        <p>
          <strong>6.</strong> Páratlan sublingualis régió a frenulum linguae két oldalán, a linea mylohyoidea
          kezdetéig.
        </p>
        <p>
          <strong>7–8.</strong> Bukkális áthajlás (buccal shelf).
        </p>
        <p>
          <strong>9–10.</strong> A linea mylohyoidea kezdetétől a tuberculum alveolare mandibulae vonaláig.
        </p>
      </div>

      {!hideSummary && (
        <div className="flex flex-wrap items-start justify-between gap-2 border-t border-gray-100 pt-2 dark:border-gray-700">
          <p
            aria-live="polite"
            data-testid="defect-raster-summary-mandibula"
            className="text-xs text-gray-600 dark:text-gray-300"
          >
            {summary.text}
          </p>
          {editable && regionKeys.length > 0 && (
            <button
              type="button"
              onClick={() => onChange?.(legacyKeys)}
              className="inline-flex shrink-0 items-center gap-1 text-xs text-gray-500 hover:text-red-600 dark:text-gray-400 dark:hover:text-red-400"
            >
              <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
              Régiójelölések törlése
            </button>
          )}
        </div>
      )}

      {legacyKeys.length > 0 && (
        <details className="rounded-md border border-gray-200 p-3 text-xs text-gray-600 dark:border-gray-700 dark:text-gray-300">
          <summary className="cursor-pointer font-medium">
            Korábbi raszterjelölés ({legacyKeys.length} mező)
          </summary>
          <p className="my-2">A korábbi jelölés megőrizve. Az új anatómiai régiók külön jelölhetők.</p>
          {legacyRaster}
        </details>
      )}
    </div>
  );
}
