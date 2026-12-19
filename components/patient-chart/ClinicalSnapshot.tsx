'use client';

import { useMemo } from 'react';
import { ScanLine, Stethoscope } from 'lucide-react';
import { clinicalPosition } from '@/components/prosthesis-lifecycle/ClinicalArch';
import { ToothShapeChart } from '@/components/patient-form/odontogram/ToothShapeChart';
import {
  BASE_LABELS, LOWER_ROW, UPPER_ROW, hasCaries, readConditions, surfacesOf,
} from '@/components/patient-form/odontogram/tooth-conditions';
import { describeSurfaces } from '@/components/patient-form/odontogram/tooth-surfaces';
import { useRemoteData } from '@/hooks/useRemoteData';
import { statuses, type Guide } from '@/lib/episode-clinical/guide';
import type { Workspace } from '@/lib/episode-clinical/guide-data';
import type { EpisodeClinicalReview as Review, EpisodeDentalStatus } from '@/lib/episode-clinical/model';
import type { PatientChart } from '@/lib/patient-chart/model';
import { positionLabel } from '@/lib/prosthesis-components';
import { replayStates, type ClinicalLayers, type StateEvidence } from '@/lib/prosthesis-lifecycle/model';
import { existingTypes } from '@/lib/prosthesis-types';
import type { ToothStatus } from '@/lib/tooth-data';
import type { Patient } from '@/lib/types';
import { clinicalFacts, finalReviews, join } from './snapshotFacts';

const panel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-900 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:p-4';
const header = 'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1';
const heading = 'flex items-center gap-2 text-base font-semibold text-teal-800 dark:text-teal-300';
const secondary = 'text-[13px] text-slate-600 dark:text-slate-300';

function source(review?: Review) {
  return review
    ? join(review.effectiveOn, review.source, review.recorder)
    : 'Korábbi betegkarton · vizsgálati dátum nélkül';
}

function toothAt(dental: Partial<EpisodeDentalStatus>, guide: Guide | undefined, fdi: number, layers?: ClinicalLayers) {
  const position = layers && clinicalPosition(layers, fdi);
  const value = position ? position.tooth as ToothStatus | undefined : dental.meglevoFogak?.[fdi];
  const fixture = position?.implant as { present?: boolean; description?: string } | undefined;
  const implant = position ? (fixture?.present ? fixture.description ?? '' : undefined) : dental.meglevoImplantatumok?.[fdi];
  const observation = guide?.teeth?.[fdi];
  const c = readConditions(value);
  const status = observation?.status;
  // Empty own-tooth markers are recorded, but never proof of a healthy tooth.
  const explicitSound = status === 'sound' || (typeof value === 'object' && value?.base === 'sound');
  if (status === 'caries') c.caries = true;
  else if (status === 'absent') c.base = 'missing';
  else if (status && status !== 'blocked') c.base = status;
  else if (value == null && implant != null) c.base = 'implant';

  const surfaces = describeSurfaces(fdi, surfacesOf(c));
  const blocked = status === 'blocked';
  const caries = hasCaries(c);
  const roles = position ? position.prostheses.flatMap(p =>
    p && typeof p === 'object' && 'role' in p && typeof p.role === 'string' ? [p.role] : []) : c.components ?? [];
  const base = blocked || status === 'absent' ? statuses[status]
    : c.base !== 'sound' ? BASE_LABELS[c.base]
    : !caries && !surfaces && !c.periapical && !c.mobility && !c.components?.length
      ? explicitSound ? BASE_LABELS.sound : value != null ? 'Meglévő fog' : ''
      : '';
  const label = join(base, !blocked && caries && 'Szuvas', !blocked && surfaces,
    !blocked && c.periapical && 'Periapikális eltérés', !blocked && c.mobility && 'Mobilitás ' + c.mobility,
    ...roles.map(role => positionLabel(role, true)), fixture?.present === false && 'Nincs implantátum',
    implant != null && 'Implantátum', implant, observation?.reason, c.description);
  const draw = !blocked && (status || value != null || implant != null);
  return { fdi, label, c, blocked, draw, implant: implant != null || c.base === 'implant' };
}

function prostheses(dental: Partial<EpisodeDentalStatus>, legacy: boolean) {
  return (['felso', 'also'] as const).flatMap(jaw => {
    const has = jaw === 'felso' ? dental.felsoFogpotlasVan : dental.alsoFogpotlasVan;
    const types = jaw === 'felso'
      ? existingTypes(dental.felsoFogpotlasTipusok, dental.felsoFogpotlasTipus)
      : existingTypes(dental.alsoFogpotlasTipusok, dental.alsoFogpotlasTipus);
    const issue = jaw === 'felso' ? dental.felsoFogpotlasProblema : dental.alsoFogpotlasProblema;
    const value = join(has ? 'Van' : !legacy && has === false ? 'Nincs' : '', types.join(', '), issue);
    return value ? [[jaw === 'felso' ? 'Felső fogpótlás' : 'Alsó fogpótlás', value]] : [];
  });
}

function inlinePositions({ content: { dental, guided } }: Review) {
  return Object.keys(guided?.teeth ?? {}).length || Object.keys(dental?.meglevoFogak ?? {}).length ||
    Object.keys(dental?.meglevoImplantatumok ?? {}).length;
}

function useReferencedStatus(patientId: string | undefined, review?: Review) {
  const id = review && !inlinePositions(review) ? review.content.baselineStateId : null;
  const remote = useRemoteData<{ states: Array<StateEvidence & { patient_id?: string }> }>(
    id && patientId ? '/api/patients/' + encodeURIComponent(patientId) + '/prosthesis-lifecycle' : null,
  );
  const day = review?.effectiveOn;
  return useMemo(() => {
    if (!id) return null;
    if (remote.status === 'loading') return { message: 'A kapcsolt fogstátusz betöltése…' };
    const states = remote.data?.states ?? [];
    const state = states.find(s => s.id === id);
    if (!state || !day || state.occurred_on > day || states.some(s => s.patient_id && s.patient_id !== patientId)) {
      return { message: 'A vizsgálathoz kapcsolt fogstátusz nem érhető el.' };
    }
    // The referenced event can be a change. Reconstruct the recorded status
    // through that event, excluding all later observations and proposed work.
    const result = replayStates(states, id);
    if (result.conflicts.length) return { message: 'A kapcsolt fogstátusz ellentmondásos, felülvizsgálat szükséges.' };
    return { layers: result.layers, day: state.occurred_on, source: join(state.occurred_on, state.source, state.recorder) };
  }, [day, id, patientId, remote.data, remote.status]);
}

export function useDentalSnapshot(patient: Patient, reviews: Review[]) {
  // A partial examination is still one observation. Never fill gaps on its
  // diagram with teeth or implants from a different day.
  const review = reviews.find(item => {
    const d = item.content.dental;
    return item.content.baselineStateId || inlinePositions(item) || d?.nemIsmertPoziciokbanImplantatum ||
      d?.nemIsmertPoziciokbanImplantatumRészletek || (d && prostheses(d, false).length);
  });
  const referenced = useReferencedStatus(patient.id, review);
  const dental: Partial<EpisodeDentalStatus> = review?.content.dental ?? (reviews.length ? {} : patient);
  const arches = [UPPER_ROW, LOWER_ROW].map(row =>
    row.map(fdi => toothAt(dental, review?.content.guided, fdi, referenced?.layers)));
  const groups = new Map<string, number[]>();
  for (const { fdi, label } of arches.flat()) {
    if (label) groups.set(label, [...(groups.get(label) ?? []), fdi]);
  }
  const details = prostheses(dental, !review);
  if (dental.nemIsmertPoziciokbanImplantatum || dental.nemIsmertPoziciokbanImplantatumRészletek) {
    details.push(['Ismeretlen helyű implantátum', dental.nemIsmertPoziciokbanImplantatumRészletek || 'Van']);
  }
  return { review, arches, details, groups, referenced };
}

function DentalSnapshot({ patient, reviews }: {patient: Patient; reviews: Review[]}) {
  const { review, arches, details, groups, referenced } = useDentalSnapshot(patient, reviews);
  return <section className={panel} aria-label="Fogászati státusz">
    <div className={header}>
      <h3 className={heading}><ScanLine size={18} aria-hidden />Fogászati státusz</h3>
      {(review || !reviews.length) && <span className={secondary}>{referenced?.source || source(review)}</span>}
    </div>
    {referenced?.message ? <p role="status" className={'mt-2 ' + secondary}>{referenced.message}</p> :
    !groups.size ? <p className={'mt-2 ' + secondary}>Nincs foganként rögzített státusz.</p> :
      <div className="mt-3 grid items-start gap-4 lg:grid-cols-2">
        <div>
          <div className="rounded-lg bg-slate-50 p-1 dark:bg-slate-800">
            {arches.map((arch, index) => <div key={index} role="group" aria-label={index ? 'Alsó fogív' : 'Felső fogív'}
              className="grid grid-cols-[repeat(16,minmax(0,1fr))] divide-x divide-slate-200 text-center text-[11px] font-medium tabular-nums dark:divide-slate-700 sm:text-[13px]">
              {arch.map(({fdi, c, label, blocked, draw}) =>
                <div key={fdi} role="img" aria-label={join(String(fdi), label || 'Nincs adat')}
                  className={'flex min-w-0 items-center justify-between ' + (index ? 'flex-col-reverse' : 'flex-col')}>
                  <div className="grid h-9 w-full place-items-center sm:h-11">
                    {draw ? <svg viewBox="0 0 28 40" className="h-full max-h-11 w-full max-w-8" aria-hidden>
                      <ToothShapeChart fdi={fdi} conditions={c}/>
                    </svg> : <span aria-hidden>{blocked ? '?' : label ? '•' : '–'}</span>}
                  </div>
                  <span>{fdi}</span>
                </div>)}
            </div>)}
          </div>
          <p className={'mt-1 ' + secondary}>FDI · A vonal a nem dokumentált pozíciókat jelöli.</p>
        </div>
        <dl className="grid gap-1.5">
          {Array.from(groups, ([label, positions]) => <div key={label} className="flex flex-wrap items-baseline gap-x-2">
            <dt className="font-medium">{label}</dt>
            <dd className="tabular-nums text-slate-600 dark:text-slate-300">{positions.join(', ')}</dd>
          </div>)}
        </dl>
      </div>}
    {!!details.length && <dl className="mt-3 grid gap-2 border-t border-slate-200 pt-2 dark:border-slate-700 sm:grid-cols-2">
      {details.map(([label, value]) => <div key={label}>
        <dt className={secondary}>{label}</dt><dd className="font-medium">{value}</dd>
      </div>)}
    </dl>}
  </section>;
}

export function ClinicalSnapshot({ patient, chart, episodeId }: {
  patient: Patient; chart: PatientChart | null; episodeId?: string | null;
}) {
  const id = patient.id;
  const exams = id && chart?.patientId === id
    ? (chart.exams ?? []).filter(exam => !episodeId || exam.episodeId === episodeId) : [];
  const latest = exams[0];
  const remote = useRemoteData<Workspace>(id && latest?.episodeId
    ? '/api/patients/' + encodeURIComponent(id) + '/episodes/' + encodeURIComponent(latest.episodeId) + '/clinical'
    : null);
  if (!id || (chart && chart.patientId !== id)) return null;
  const reviews = finalReviews(id, exams, remote.data);
  if (latest && reviews[0]?.id !== latest.id) {
    const loading = remote.status === 'loading';
    return <section className={panel}>
      <h3 className={heading}><Stethoscope size={18} aria-hidden/>Klinikai áttekintés</h3>
      <p className="mt-2">{join(latest.effectiveOn, latest.diagnosis, latest.bno)}</p>
      <p className={'mt-1 ' + secondary} role="status">{loading ? 'A vizsgálat és a fogstátusz betöltése…'
        : 'A legutóbbi vizsgálat részletei és a fogstátusz nem érhetők el.'}</p>
    </section>;
  }
  if (episodeId && chart && !latest) return <p className={panel}>Ehhez az epizódhoz nincs véglegesített vizsgálat.</p>;
  const facts = clinicalFacts(patient, reviews);
  return <div className="grid min-w-0 gap-3">
    <section className={panel} aria-label="Klinikai áttekintés">
      <div className={header}>
        <h3 className={heading}><Stethoscope size={18} aria-hidden/>Klinikai áttekintés</h3>
        <span className={secondary}>{source(reviews[0])}</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-4">
        {facts.map(({label, value, review}) => <div key={label}
          className={'min-w-0 border-t border-slate-200 pt-1.5 dark:border-slate-700' + ((value?.length ?? 0) > 80 ? ' col-span-2' : '')}>
          <dt className={secondary}>{label}</dt>
          <dd className={value ? 'whitespace-pre-wrap font-medium' : 'text-slate-500 dark:text-slate-400'}>
            {value || 'Nincs adat'}
            {review && review !== reviews[0] && <span className={'block font-normal ' + secondary}>{source(review)}</span>}
          </dd>
        </div>)}
      </dl>
    </section>
    <DentalSnapshot patient={patient} reviews={reviews}/>
  </div>;
}
