'use client';

import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useEffect, useState } from 'react';
import { Patient, patientStageOptions, PatientStageEntry } from '@/lib/types';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { selectPatientNextStep, patientNextStepLabel } from '@/lib/patient-next-step';
import { requiresGuardian } from '@/lib/legal/legal-capacity';
import { Phone, ClipboardList, UserRound, ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { completenessEditHref } from '@/lib/completeness-deeplinks';
import { KezeloorvosDelegationWidget } from '@/components/KezeloorvosDelegationWidget';
import { PatientDemographics } from '@/components/PatientDemographics';
import { PatientRegistrationDetails } from '@/components/PatientRegistrationDetails';

interface MissingItemLite {
  key: string;
  label: string;
  /** Klinikai tételnél: 'warning' = ajánlott, nem kötelező (borostyán, nem piros). */
  severity?: 'error' | 'warning';
}

interface PatientHeaderBarProps {
  patient: Patient;
  episodeId?: string | null;
  onImpersonate?: () => void;
  onEditDetails?: () => void;
  onOpenPlan?: () => void;
  currentStage: PatientStageEntry | null;
  /** Időpont CTA / „következő lépés” kattintás → ugrás a „Kezelési terv & időpont” fülre. */
  onGoToScheduling?: (episodeId?: string, workPhaseId?: string | null) => void;
  /** A „következő lépés” kiírásához van-e jogosultság (technikus nem lát munkalistát). */
  canSeeNextStep?: boolean;
  /** Admin / fogpótlástanász delegálhat kezelőorvost. */
  canAssignDoctor?: boolean;
  /** A regisztráló adatai a technikus számára nem hozzáférhetők. */
  canSeeRegistration?: boolean;
  completenessRevision?: number;
}

const STAGE_BADGE_COLORS: Record<string, string> = {
  uj_beteg: 'bg-blue-100 text-blue-800 dark:bg-blue-950/50 dark:text-blue-300',
  onkologiai_kezeles_kesz: 'bg-purple-100 text-purple-800 dark:bg-purple-950/50 dark:text-purple-300',
  arajanlatra_var: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/50 dark:text-yellow-300',
  implantacios_sebeszi_tervezesre_var: 'bg-orange-100 text-orange-800 dark:bg-orange-950/50 dark:text-orange-300',
  fogpotlasra_var: 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
  fogpotlas_keszul: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300',
  fogpotlas_kesz: 'bg-green-100 text-green-800 dark:bg-green-950/50 dark:text-green-300',
  gondozas_alatt: 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300',
};

function getStageBadgeColor(stage: string): string {
  return STAGE_BADGE_COLORS[stage] || 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-300';
}

function getInitials(name?: string | null): string {
  if (!name) return '–';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '–';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Állandó beteg-fejléc — minden fülön látszik. Konszolidálja a korábban szétszórt
 * név + stádium-badge + személyes meta + „következő lépés” információt egy helyre.
 */
export function PatientHeaderBar({
  patient,
  episodeId,
  onImpersonate,
  onEditDetails,
  onOpenPlan,
  currentStage,
  onGoToScheduling,
  canSeeNextStep = true,
  canAssignDoctor = false,
  canSeeRegistration = true,
  completenessRevision = 0,
}: PatientHeaderBarProps) {
  const [nextStep, setNextStep] = useState<WorklistItemBackend | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [completeness, setCompleteness] = useState<{
    patientId: string;
    allergy?: { day: string; status: string; detail?: string };
    score: number;
    /** Kötelező klinikai hiányok száma (az ajánlott nem számít ide). */
    clinicalMissing: number;
    /** Ajánlott, nem kötelező hiányok (pl. email) — jelzés, nem kapu. */
    recommendedMissing: number;
    researchMissing: number;
    clinicalMissingItems: MissingItemLite[];
    researchMissingItems: MissingItemLite[];
  } | null>(null);

  useEffect(() => {
    if (!patient.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/patients/${patient.id!}/completeness`, {
          credentials: 'include',
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && typeof data.score === 'number') {
          setCompleteness({
            patientId: patient.id!,
            allergy: data.allergy,
            score: data.score,
            clinicalMissing: data.clinicalMissing ?? 0,
            recommendedMissing: data.recommendedMissing ?? 0,
            researchMissing: data.researchMissing ?? 0,
            clinicalMissingItems: data.clinicalMissingItems ?? [],
            researchMissingItems: data.researchMissingItems ?? [],
          });
        }
      } catch {
        /* non-critical */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [patient.id, patient.updatedAt, completenessRevision]);

  useEffect(() => {
    setNextStep(null);
    if (!canSeeNextStep || !patient.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/worklists/wip-next-appointments?patientId=${encodeURIComponent(patient.id!)}&readOnly=1`,
          { credentials: 'include' }
        );
        if (!res.ok) return;
        const data = await res.json();
        const items: WorklistItemBackend[] = data.items ?? [];
        const scoped = items.filter(item => !episodeId || item.episodeId === episodeId);
        const multiple = new Set(scoped.map(item => item.episodeId)).size > 1;
        const first = multiple ? null : selectPatientNextStep(scoped, patient.id!);
        if (!cancelled) setNextStep(first);
      } catch {
        /* non-critical */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [patient.id, canSeeNextStep, episodeId]);

  const stageLabel = currentStage
    ? patientStageOptions.find((opt) => opt.value === currentStage.stage)?.label || currentStage.stage
    : null;

  // Kiskorúnál a nyilatkozatokat a törvényes képviselő teszi meg — ha hiányzik,
  // passzív figyelmeztetés a fejlécben, a pótlás helyére mutató linkkel.
  const isMinor = requiresGuardian(patient.szuletesiDatum);
  const guardianName = patient.torvenyesKepviseloNev?.trim() || '';

  const missing = completeness ? completeness.clinicalMissing + completeness.researchMissing + completeness.recommendedMissing : 0;
  const groups = completeness ? [
    { title: 'Kötelező', items: completeness.clinicalMissingItems.filter(m => m.severity !== 'warning') },
    { title: 'Ajánlott', items: completeness.clinicalMissingItems.filter(m => m.severity === 'warning') },
    { title: 'Kutatási', items: completeness.researchMissingItems },
  ] : [];
  return (
    <>
      <div className="sticky top-0 z-20 flex flex-wrap items-center gap-x-4 gap-y-1 py-2 bg-[#f3f6f8] dark:bg-gray-950 [overflow-wrap:anywhere]">
        <span aria-hidden className="hidden sm:grid place-items-center w-14 h-14 rounded-full bg-[#ddf3ee] text-medical-primary dark:bg-teal-950 text-lg font-bold">{getInitials(patient.nev)}</span>
        <div className="min-w-0 flex-1 basis-44">
          <h2 className="font-bold text-lg sm:text-2xl">{patient.nev || 'Névtelen beteg'}</h2>
          {completeness?.patientId === patient.id && completeness?.allergy && (
            <p className="my-1 break-words rounded-lg border border-rose-300 bg-rose-50 px-2 py-1 text-sm text-rose-950">
              <strong>Allergia vagy gyanú</strong> · {completeness.allergy.detail || completeness.allergy.status}
              {completeness.allergy.detail && !completeness.allergy.detail.includes(completeness.allergy.status) && (
                <> · {completeness.allergy.status}</>
              )}
              <span className="ml-2 text-xs">Lelet · {completeness.allergy.day}</span>
            </p>
          )}
          <div className="text-sm text-slate-600 dark:text-slate-300 flex flex-wrap gap-x-3">
            <PatientDemographics patient={patient} className="flex gap-x-3 flex-wrap" />
            {patient.taj && <span>TAJ ••• ••• {patient.taj.slice(-3)}</span>}
          </div>
        </div>
        {onOpenPlan && <button className="btn-primary flex items-center gap-2 px-3" type="button" onClick={onOpenPlan}><ClipboardList size={17} />Kezelési terv</button>}
      </div>
      <div className="flex items-center flex-wrap gap-x-4 text-sm">
        {onEditDetails && <button className="inline-flex items-center gap-2 min-h-11 font-medium text-medical-primary" onClick={onEditDetails}><UserRound size={16}/>Törzsadatok</button>}
        <details className="group min-w-0">
          <summary className="cursor-pointer min-h-11 flex items-center gap-1">Részletek <ChevronDown size={16} className="group-open:rotate-180"/></summary>
          <div className="py-2 space-y-2 [overflow-wrap:anywhere]">
            {patient.telefonszam && <a className="inline-flex min-h-11 items-center gap-2 text-medical-primary" href={`tel:${patient.telefonszam.replace(/\s/g, '')}`}><Phone size={16} />{patient.telefonszam}</a>}
            <KezeloorvosDelegationWidget patientId={patient.id!} canAssign={canAssignDoctor} />
            {canSeeRegistration && <PatientRegistrationDetails patient={patient} />}
            {onImpersonate && <button className="btn-secondary block" onClick={onImpersonate}>Belépés betegként</button>}
            {stageLabel && <span className={`block px-2 py-1 rounded text-sm ${getStageBadgeColor(currentStage!.stage)}`} title={currentStage?.notes || stageLabel}>{stageLabel}</span>}
          </div>
        </details>
        {isMinor && (guardianName ? <span>Kiskorú · képviselő {guardianName}</span> :
          <Link className="text-red-700 dark:text-red-300 underline" href={`/patients/${patient.id}/view?tab=torzsadatok#section-szemelyes`}>Kiskorú · törvényes képviselő hiányzik</Link>)}
        {completeness && <button type="button" disabled={!missing} aria-expanded={checklistOpen} onClick={() => setChecklistOpen(v => !v)}
          className={`inline-flex items-center gap-1 min-h-11 text-left ${completeness.clinicalMissing ? 'text-amber-900 dark:text-amber-200 font-semibold' : 'text-slate-600 dark:text-slate-300'}`}>
          {completeness.clinicalMissing ? `${completeness.clinicalMissing} kötelező adat hiányzik` : 'Minden kötelező adat megvan'}
          {missing > 0 && <ChevronDown size={16} />}
        </button>}
        {canSeeNextStep && nextStep && (
          <button className="text-left min-h-11 font-medium text-medical-primary" disabled={!onGoToScheduling}
            onClick={() => onGoToScheduling?.(nextStep.episodeId, nextStep.workPhaseId)}>
            {nextStep.bookedAppointmentStartTime && (
              <PreviousAppointmentTime previousStartTime={nextStep.bookedAppointmentPreviousStartTime} startTime={nextStep.bookedAppointmentStartTime} />
            )}
            Következő lépés · {nextStep.bookedAppointmentStartTime && (
              new Date(nextStep.bookedAppointmentStartTime).toLocaleString('hu-HU', { timeZone: 'Europe/Budapest', dateStyle: 'short', timeStyle: 'short' }) + ' · '
            )}{patientNextStepLabel(nextStep)}
          </button>
        )}
      </div>
      {checklistOpen && missing > 0 && <div className="card !p-3 text-sm space-y-3">
        {groups.filter(group => group.items.length).map(group => <section key={group.title}>
          <h3 className="font-semibold">{group.title} adatok</h3>
          <div className="flex flex-wrap gap-x-4">{group.items.map(item => <Link className="inline-flex items-center min-h-11 text-medical-primary underline" key={item.key}
            href={completenessEditHref(patient.id!, item.key, episodeId)}>{item.label}</Link>)}</div>
        </section>)}
      </div>}
    </>
  );
}
