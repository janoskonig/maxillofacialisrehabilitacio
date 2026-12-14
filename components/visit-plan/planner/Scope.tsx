import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Expand } from 'lucide-react';
import type { ToothStatus } from '@/lib/tooth-data';
import type { ClinicalLayers } from '@/lib/prosthesis-lifecycle/model';
import { clinicalPosition } from '@/components/prosthesis-lifecycle/ClinicalArch';
import { positionLabel } from '@/lib/prosthesis-components';
import type { Patient } from '@/lib/types';
import { ToothShapeChart } from '@/components/patient-form/odontogram/ToothShapeChart';
import {
  BASE_LABELS, LOWER_ROW, UPPER_ROW, readConditions, surfacesOf,
} from '@/components/patient-form/odontogram/tooth-conditions';
import { describeSurfaces } from '@/components/patient-form/odontogram/tooth-surfaces';
import type { ToothEvent } from '@/lib/tooth-history/model';
import { ToothHistory, useToothHistory } from './ToothHistory';
import { PlannerDialog } from './PlannerDialog';
import type { PlannerVisit } from './model';

export type DentalStatus = Pick<Patient, 'meglevoFogak' | 'meglevoImplantatumok'> & {
  nemIsmertPoziciokbanImplantatum?: boolean;
  nemIsmertPoziciokbanImplantatumRészletek?: string | null;
  chartHref?: string;
  patientId?: string;
  history?: ToothEvent[];
  recordedOn?: string;
  layers?: ClinicalLayers;
  loading?: boolean;
  retry?: () => void;
};

const arches = [UPPER_ROW, LOWER_ROW];

// The chart stores only marked teeth. Keep implant positions separate from
// tooth findings, since both may be documented at the same FDI position.
function toothAt(status: DentalStatus, fdi: number) {
  const position = status.layers && clinicalPosition(status.layers, fdi);
  const value = position ? position.tooth as ToothStatus | undefined : status.meglevoFogak?.[fdi];
  const conditions = readConditions(value);
  const recordedImplant = position?.implant as { present?: boolean; description?: string } | undefined;
  const implant = position ? (recordedImplant?.present ? recordedImplant.description ?? '' : undefined)
    : status.meglevoImplantatumok?.[fdi];
  const roles = Array.from(new Set<string>(position?.prostheses.flatMap(p => p && typeof p === 'object' && 'role' in p && typeof p.role === 'string' ? [p.role] : []) ?? conditions.components ?? []));
  const prosthetic = roles.filter(role => role !== 'position_implant').map(role => positionLabel(role, true));
  const marked = value != null || recordedImplant?.present != null || implant != null || roles.length > 0;
  const drawTooth = !!value || implant != null;
  if (implant != null && !value) conditions.base = 'implant';
  const surfaces = describeSurfaces(fdi, surfacesOf(conditions));
  const explicitlySound = typeof value === 'object' && value?.base === 'sound'
    && !conditions.caries && !conditions.periapical && !conditions.mobility && !surfaces && !conditions.description;
  const label = [
    conditions.base !== 'sound' || (explicitlySound && !roles.length) ? BASE_LABELS[conditions.base] : null,
    conditions.caries && 'Szuvas', surfaces,
    conditions.periapical && 'Gyökércsúcsi elváltozás',
    conditions.mobility && 'Mobilitás ' + conditions.mobility,
    implant != null && conditions.base !== 'implant' && 'Implantátum',
    recordedImplant?.present === false && 'Nincs implantátum',
    ...prosthetic,
  ].filter(Boolean).join(' · ');
  return { fdi, conditions, implant, marked, drawTooth, prosthetic, label: label || (conditions.description ? 'Megjegyzés' : 'Nincs külön jelölés') };
}

export function Scope({ visit = { title: '', jaws: [], teeth: [] }, status, patientName }: {
  visit?: Pick<PlannerVisit, 'title' | 'jaws' | 'teeth'>;
  status?: DentalStatus;
  patientName: string;
}) {
  const [detail, setDetail] = useState<number | null>(null);
  const history = useToothHistory(detail !== null ? status?.patientId : undefined, status?.history);
  const active = detail === 0 ? history.events[0]?.teeth[0] ?? 0 : detail;
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selectedButton.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  const upper = visit.jaws.includes('felso') || visit.jaws.includes('mindketto');
  const lower = visit.jaws.includes('also') || visit.jaws.includes('mindketto');
  const included = (fdi: number) => (fdi < 30 ? upper : lower) || visit.teeth.includes(String(fdi));
  const scope = [upper && lower ? 'Mindkét állcsont' : upper ? 'Felső állcsont' : lower ? 'Alsó állcsont' : '', visit.teeth.join(', ')].filter(Boolean).join(' · ');
  if (!status) return scope ? <span className="vp-scope">{scope}</span> : null;

  const rows = arches.map(row => row.map(fdi => toothAt(status, fdi)));
  const marked = rows.flat().filter(t => t.marked);
  const selected = rows.flat().find(t => t.fdi === active);
  const first = rows.flat().find(t => visit.teeth.includes(String(t.fdi))) ?? marked.find(t => included(t.fdi)) ?? marked[0];
  const source = status.recordedOn ? 'Dokumentált státusz · ' + status.recordedOn : 'Korábban rögzített kartonadatok';
  const unavailable = status.loading ? 'Státusz betöltése…' : status.retry ? 'Státusz nem elérhető' : '';

  return <>
    <button type="button" className="vp-scope" aria-label="Fogazati státusz megnyitása" title={unavailable || source}
      onClick={() => setDetail(first?.fdi ?? 0)}>
      {marked.length ? <svg className="vp-dentition" viewBox="0 0 456 94" aria-hidden="true">
        {rows.map((row, i) => row.map(({ fdi, conditions, implant, label, drawTooth, prosthetic }, j) =>
          <g key={fdi} transform={`translate(${j * 28 + (j > 7 ? 8 : 0)}, ${i ? 50 : 4})`} data-fdi={fdi}>
            <title>{fdi} · {label}</title>
            {included(fdi) && <rect y={i ? 40 : -4} width="28" height="4" fill="var(--vp-blue)" />}
            {drawTooth ? <ToothShapeChart fdi={fdi} conditions={conditions} />
              : <text x="14" y="25" textAnchor="middle" fontSize="16" fill="var(--vp-muted)">?</text>}
            {prosthetic.length > 0 && <rect x="6" y={i ? 7 : 26} width="16" height="7" rx="2" fill="#8061c0" />}
            {implant != null && <circle cx="14" cy={i ? 36 : 4} r="4" fill="var(--vp-green)" />}
          </g>))}
      </svg> : null}
      <span>{unavailable || (marked.length ? 'Fogazati státusz' : 'Nincs fogazati jelölés')} <Expand /></span>
    </button>
    {detail != null && <PlannerDialog title="Fogazati státusz" onClose={() => setDetail(null)} wide>
      <p className="vp-kicker">{[patientName, visit.title].filter(Boolean).join(' · ')}</p>
      {unavailable ? <p role="status">{unavailable} {status.retry && <button className="underline" onClick={status.retry} type="button">Újrapróbálás</button>}</p>
        : marked.length > 0 && <p>{source}</p>}
      {scope && <p className="vp-scope-label">Az alkalomhoz tartozik · {scope}</p>}
      {marked.length > 0 || history.events.length > 0 ? <>
        <div className="vp-arches">
          {rows.map((row, i) => <div key={i} className="vp-arch" role="group" aria-label={i ? 'Alsó állcsont' : 'Felső állcsont'}>
            {row.map(({ fdi, conditions, label, implant, drawTooth, prosthetic }) => (
              <button type="button" key={fdi} title={label} aria-label={fdi + ' · ' + label} data-scope={included(fdi)}
                ref={active === fdi ? selectedButton : null} aria-pressed={active === fdi} onClick={() => setDetail(fdi)}>
                <svg className="vp-dentition" viewBox="0 0 28 40" aria-hidden="true">
                  {drawTooth ? <ToothShapeChart fdi={fdi} conditions={conditions} />
              : <text x="14" y="25" textAnchor="middle" fontSize="16" fill="var(--vp-muted)">?</text>}
            {prosthetic.length > 0 && <rect x="6" y={i ? 7 : 26} width="16" height="7" rx="2" fill="#8061c0" />}
                </svg>
                <span>{fdi}</span>
                {implant != null && <i />}
              </button>))}
          </div>)}
        </div>
        {selected && <div className="vp-tooth-detail" aria-live="polite">
          <strong>{selected.fdi}. fog · {selected.label}</strong>
          {selected.conditions.description && <p>{selected.conditions.description}</p>}
          {selected.implant && <p>{selected.implant}</p>}
        </div>}
        {selected && <ToothHistory key={(status.patientId ?? '') + selected.fdi} {...history} fdi={selected.fdi} />}
        <p className="vp-tooth-hint">Válassz fogat az előzményekhez.{scope && ' A kék sáv az alkalom területét mutatja.'}{marked.some(t => t.implant != null) && ' A zöld pont az implantátum helye.'}{marked.some(t => t.prosthetic.length) && ' A lila jelölés fogpótlást jelez.'}</p>
      </> : !unavailable && <p className="vp-notice">A betegkartonon nincs fogankénti jelölés.</p>}
      {!marked.length && !history.events.length && <>
        {history.loading && <p role="status">Előzmények betöltése…</p>}
        {history.error && <p role="alert">{history.error} <button type="button" className="vp-gap" onClick={history.retry}>Újrapróbálás</button></p>}
      </>}
      {status.nemIsmertPoziciokbanImplantatum && <p className="vp-notice">
        A kartonon ismeretlen helyzetű implantátum szerepel. {status.nemIsmertPoziciokbanImplantatumRészletek}
      </p>}
      <div className="vp-dialog-actions">
        <button type="button" className="vp-secondary" onClick={() => setDetail(null)}>Vissza</button>
        {status.chartHref && <a className="vp-primary" href={status.chartHref}>Betegvizsgálat <ArrowRight /></a>}
      </div>
    </PlannerDialog>}
  </>;
}
