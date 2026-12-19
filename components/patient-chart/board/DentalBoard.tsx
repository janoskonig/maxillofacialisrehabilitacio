'use client';

import { useId } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { isMissingBase, toothGroup } from '@/components/patient-form/odontogram/tooth-conditions';
import { normalizeDefectRaster, parseCellKey, summarizeDefectRaster, type DefectJaw } from '@/lib/defect-raster';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { Patient } from '@/lib/types';
import { useDentalSnapshot } from '../ClinicalSnapshot';
import './dental.css';

type Tooth = ReturnType<typeof useDentalSnapshot>['arches'][number][number];
type Board = ReturnType<typeof useDentalBoard>;
type History = EpisodeClinicalReview['content']['anamnesis'] | Patient;

function toothKind(tooth: Tooth) {
  if (tooth.blocked) return 'blocked';
  if (!tooth.draw) return 'unknown';
  if (tooth.implant || tooth.c.components?.includes('position_implant')) return 'implant';
  return isMissingBase(tooth.c.base) ? 'missing' : 'natural';
}

function classification(a: History, upper: boolean) {
  if (!upper) return a.kovacsDobakOsztaly ? 'Kovács–Dobák ' + a.kovacsDobakOsztaly : '';
  const vertical = a.brownFuggolegesOsztaly;
  if (!vertical) return '';
  const roman = ['', 'I', 'II', 'III', 'IV'][Number(vertical)] || vertical;
  return 'Brown ' + roman + (a.brownVizszintesKomponens || '');
}

function defect(jaw: DefectJaw, observations: { history?: History; date?: string }[]) {
  const upper = jaw === 'maxilla';
  for (const { history: a, date } of observations) {
    if (!a) continue;
    const present = upper ? a.maxilladefektusVan : a.mandibuladefektusVan;
    if (present === false) break;
    const cells = normalizeDefectRaster(jaw, upper ? a.maxillaDefektusRaszter : a.mandibulaDefektusRaszter);
    const label = classification(a, upper);
    if (present || cells.length || label) {
      return {
        cells, label, date,
        description: cells.length ? summarizeDefectRaster(jaw, cells).text : 'Kiterjedés nincs megadva',
      };
    }
  }
}

export function useDentalBoard(patient: Patient, reviews: EpisodeClinicalReview[]) {
  const snapshot = useDentalSnapshot(patient, reviews);
  const observations = reviews.length
    ? reviews.map(r => ({ history: r.content.anamnesis, date: r.effectiveOn }))
    : [{ history: patient }];
  const defects = [defect('maxilla', observations), defect('mandibula', observations)];
  const day = snapshot.referenced?.day || snapshot.review?.effectiveOn;
  const counts = { natural: 0, missing: 0, implant: 0, unknown: 0, blocked: 0 };
  for (const tooth of snapshot.arches.flat()) counts[toothKind(tooth)]++;
  return { ...snapshot, counts, defects, day };
}

const dayText = (date: string) => date.slice(0, 10).replace(/-/g, '. ') + '.';

// Coordinates are mirrored across the midline. The patient's right is on
// the viewer's left for both jaws. Anterior teeth point down in the mandible.
const arches = [
  {
    name: 'Felső állcsont',
    contour: 'M0 379 C-125 379 -198 472 -210 693 C-213 749 -175 766 -150 738 L-134 723 Q0 659 134 723 L150 738 C175 766 213 749 210 693 C198 472 125 379 0 379Z',
    // Tooth centre, inclination, and number baseline from central incisor to third molar.
    places: [
      [24,409,12,32,375], [68,424,25,88,393], [104,452,42,139,427], [131,490,58,176,474],
      [152,534,68,199,525], [164,585,76,213,584], [171,645,82,219,650], [175,704,86,224,711],
    ],
    // Grid lines in the saved raster's orientation, from incisors to soft palate.
    rows: [375,439,473,558,650,668,707],
    columns: [0,53,105,159,213],
  },
  {
    name: 'Alsó állcsont',
    contour: 'M-210 448 Q-177 394 -136 448 C-136 606 -92 703 0 703 C92 703 136 606 136 448 Q177 394 210 448 C220 664 118 793 0 793 C-118 793 -220 664 -210 448Z',
    places: [
      [24,764,12,33,812], [66,750,25,86,794], [104,722,42,135,761], [131,683,58,171,714],
      [152,640,68,192,662], [164,588,76,211,602], [171,528,82,218,539], [175,469,86,220,477],
    ],
    rows: [794,746,701,611,503,451,415],
    columns: [0,52,93,170,213],
  },
];

const shapes = {
  incisor: {
    rim: 'M-20 -9 Q-22 -17 0 -17 Q22 -17 20 -9 L16 10 Q0 26 -16 10 Z',
    fissure: 'M-11 -3 Q0 10 11 -3',
  },
  canine: {
    rim: 'M-22 -6 Q-21 -15 -10 -18 Q0 -25 10 -18 Q21 -15 22 -6 Q25 15 0 22 Q-25 15 -22 -6 Z',
    fissure: 'M-13 -6 Q0 0 13 -6 M-10 9 Q0 3 10 9',
  },
  premolar: {
    rim: 'M-22 0 Q-24 -23 -6 -24 Q0 -27 6 -24 Q24 -23 22 0 C21 33 -21 33 -22 0Z',
    fissure: 'M-12 -8 Q0 -3 12 -8 M0 -5 V6 M-11 10 Q0 2 11 10',
  },
  molar: {
    rim: 'M-27 4 Q-32 -28 -13 -28 Q-6 -30 0 -28 Q28 -32 27 -12 Q30 0 27 9 Q29 31 7 28 Q0 27 -7 28 Q-29 31 -27 4Z',
    fissure: 'M-17 -12 L-9 -2 H10 L17 -12 M-9 -2 L-13 12 M10 -2 L15 12 M1 -17 V15',
  },
};

function Position({ tooth, index }: { tooth: Tooth; index: number }) {
  const { fdi, label } = tooth;
  const number = fdi % 10;
  const sign = fdi < 20 || fdi > 40 ? -1 : 1;
  const [x, y, angle, tx, ty] = arches[index].places[number - 1];
  const kind = toothKind(tooth);
  const shape = shapes[toothGroup(fdi)];
  const scale = number === 8 ? 0.94 : 1;
  return <g className={'mrd-' + kind} role="img" aria-label={fdi + ' · ' + (label || 'Nincs adat')}>
    <g transform={`translate(${x * sign} ${y})`}>
      <g transform={`scale(${sign * scale} ${index ? -scale : scale}) rotate(${angle})`}>
        <path className="mrd-rim" d={shape.rim} />
        {kind === 'natural' && <path d={shape.fissure} stroke="#9cbabc" strokeWidth="2.5" fill="none" />}
        {kind === 'missing' && <path d="M-8 -8 L8 8 M-8 8 L8 -8" stroke="currentColor" strokeWidth="2.8" />}
      </g>
      {kind === 'implant' && <>
        <circle r="16" stroke="currentColor" fill="none" strokeWidth="3" />
        <path d="M0 -10 L9 -5 V5 L0 10 L-9 5 V-5Z" fill="currentColor" />
      </>}
      {kind === 'blocked' && <text y="8">?</text>}
      {kind === 'unknown' && <path d="M-7 0 H7" stroke="#9eb5b7" strokeWidth="2.5" />}
    </g>
    <text x={tx * sign} y={ty}>{fdi}</text>
  </g>;
}

// Named mandibular regions are distinct from the original raster. Only
// explicitly selected regions are shaded, independently of tooth status.
const regions: Record<string, string> = {
  'mand-frontal-ridge': 'M-103 743 L-85 668 Q0 779 85 668 L103 743 Q0 817 -103 743Z',
  'mand-sublingual': 'M-85 668 L-77 631 H77 L85 668 Q0 779 -85 668Z',
  'mand-lateral-ridge': 'M85 668 Q139 582 135 488 H204 Q198 633 103 743Z',
  'mand-labial-fold': 'M0 780 Q55 778 103 743 L112 780 L0 800Z',
  'mand-buccal-shelf': 'M103 743 Q198 633 204 488 H219 V750 L112 780Z',
  'mand-paralingual': 'M85 668 Q139 582 135 488 H100 L77 631Z',
  'mand-tuberculum': 'M129 411 H217 V488 H129Z',
};

function DefectCell({ code, index }: { code: string; index: number }) {
  const cell = parseCellKey(code);
  if (!cell) {
    const key = code.replace(/-(left|right)$/, '');
    return <path d={regions[key]} transform={code.endsWith('-right') ? 'scale(-1 1)' : undefined} />;
  }
  const { row, col } = cell;
  const { rows, columns } = arches[index];
  const band = col < 4 ? 3 - col : col - 4;
  // Tuber cells flank the soft palate. The terminal lower ramus
  // has only one cell per side across the full width of the branch.
  const x = index === 1 && row === 5 ? columns[2] : columns[band];
  const width = columns[band + 1] - x;
  const end = !index && row === 4 && band >= 2 ? 755 : rows[row + 1];
  return <rect x={col < 4 ? -x - width : x} y={Math.min(rows[row], end)}
    width={width} height={Math.abs(rows[row] - end)} />;
}

function Arch({ index, data }: {index: number; data: Board}) {
  const id = useId().replace(/:/g, '');
  const { name, contour } = arches[index];
  const observation = data.defects[index];
  const cells = observation?.cells;
  return <figure className="mrd-jaw">
    <figcaption>{name}</figcaption>
    <svg viewBox="-270 350 540 475" role="group" aria-label={name}>
      <path d={contour} fill="#e1efec" stroke="#b8d7d4" strokeWidth="3" />
      {!!cells?.length && <>
        <defs>
          <clipPath id={id + '-clip'}><path d={contour} /></clipPath>
          <pattern id={id + '-stripe'} width="14" height="14" patternTransform="rotate(35)" patternUnits="userSpaceOnUse">
            <rect width="14" height="14" fill="#ffe2cf" />
            <path d="M7 0 V14" stroke="#f5916c" strokeWidth="2" />
          </pattern>
        </defs>
        <g clipPath={`url(#${id}-clip)`} fill={`url(#${id}-stripe)`} role="img" aria-label={observation?.description}>
          {cells.map(code => <DefectCell key={code} index={index} code={code} />)}
        </g>
      </>}
      {!index && <path d="M0 382 V690" stroke="#8abdb8" strokeWidth="2" strokeDasharray="8 8" />}
      {data.arches[index].map(tooth => <Position key={tooth.fdi} tooth={tooth} index={index} />)}
    </svg>
    {observation?.date && observation.date !== data.day &&
      <small>Defektus · {dayText(observation.date)}</small>}
  </figure>;
}

export function DentalCard({ data, href }: { data: Board; href: string }) {
  const { defects, counts, day, referenced } = data;
  return <section className="mr-card mrd-board" aria-label="Defektus és fogazat">
    <div className="mr-card-head mrd-head">
      <h2>Defektus és fogazat</h2>
      {defects.map((d, index) => d && <span className="mrd-badge" key={index}>
        {d.label || (index ? 'Mandibuladefektus' : 'Maxilladefektus')}
      </span>)}
      {day && <time dateTime={day}>{dayText(day)}</time>}
      <Link prefetch={false} href={href} className="mr-arrow" aria-label="Odontogram megnyitása"><ArrowUpRight size={20} /></Link>
    </div>
    <div className="mrd-arches">
      <Arch index={0} data={data} />
      <Arch index={1} data={data} />
    </div>
    {referenced?.message ? <p role="status">{referenced.message}</p> :
      <div className="mrd-key">
        {counts.unknown + counts.blocked < 32 && <>
          <span className="mrd-natural">Saját fog {counts.natural}</span>
          <span className="mrd-missing">Hiányzó {counts.missing}</span>
          <span className="mrd-implant">Implantátum {counts.implant}</span>
        </>}
        {!!counts.unknown && <span className="mrd-unknown">Nincs adat {counts.unknown}</span>}
        {!!counts.blocked && <span className="mrd-blocked">Nem vizsgálható {counts.blocked}</span>}
        {defects.some(d => d?.cells.length) && <span className="mrd-stripe">Defektus</span>}
      </div>}
  </section>;
}

export function DentalNotes({ data }: {data: Board}) {
  const records = Array.from(data.groups, ([label, positions]) => [label, positions.join(', ')]);
  const details = data.defects.flatMap((d, index) => d
    ? [[index ? 'Mandibuladefektus' : 'Maxilladefektus', [d.label, d.description].filter(Boolean).join(' · ')]]
    : []);
  const rows = [...details, ...data.details, ...records];
  if (!rows.length) return null;
  return <section className="mr-card mrd-notes">
    <div className="mr-card-head"><h2>Fogászati státusz</h2></div>
    <dl>{rows.map(([name, text], i) => <div key={i}>
      <dt>{name}</dt><dd>{text}</dd>
    </div>)}</dl>
  </section>;
}
