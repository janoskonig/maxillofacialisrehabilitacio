'use client';

import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useContext, useEffect, useState } from 'react';
import { StaffUserContext } from '@/contexts/StaffUserContext';
import { stageDisplay } from '@/components/TreatmentPlanGantt/stage-display';
import { clinicDateKey } from '@/lib/datetime';
import { patientStageOptions, type Patient, type PatientStageEntry, type StageEventEntry } from '@/lib/types';
import type { WorklistItemBackend } from '@/lib/worklist-types';
import { selectPatientNextStep, patientNextStepLabel } from '@/lib/patient-next-step';
import { requiresGuardian } from '@/lib/legal/legal-capacity';
import { Phone, Mail, MapPin, ClipboardList, UserRound, ChevronDown } from 'lucide-react';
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
  currentStage: PatientStageEntry | StageEventEntry | null;
  stageLabel?: string | null;
  dashboard?: boolean;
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

function HeaderDate({ value }: { value: string }) {
  const date = new Date(value);
  return <time dateTime={value}>{Number.isNaN(date.getTime()) ? value : clinicDateKey(date)}</time>;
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
  stageLabel: catalogLabel,
  dashboard = false,
  onGoToScheduling,
  canSeeNextStep = true,
  canAssignDoctor = false,
  canSeeRegistration = true,
  completenessRevision = 0,
}: PatientHeaderBarProps) {
  const staff = useContext(StaffUserContext);
  const canReadDashboard = staff === undefined ? canSeeRegistration
    : !!staff && !staff.restrictedView && staff.role !== 'technikus';
  const loadCompleteness = !dashboard || canReadDashboard;
  const [failed, setFailed] = useState(false);
  const [nextStep, setNextStep] = useState<WorklistItemBackend | null>(null);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [loaded, setCompleteness] = useState<{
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

  const completeness = loaded?.patientId === patient.id ? loaded : null;
  useEffect(() => {
    if (!loadCompleteness || !patient.id) return;
    setFailed(false);
    setCompleteness(null);
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/patients/${patient.id!}/completeness`, {
          credentials: 'include', cache: 'no-store',
        });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!Number.isFinite(data?.score)) throw new Error();
        if (!cancelled) {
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
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCompleteness, patient.id, patient.updatedAt, completenessRevision]);

  useEffect(() => {
    setNextStep(null);
    if (dashboard || !canSeeNextStep || !patient.id) return;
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
  }, [dashboard, patient.id, canSeeNextStep, episodeId]);

  const event = currentStage && 'stageCode' in currentStage ? currentStage : null;
  const legacy = currentStage && 'stage' in currentStage ? currentStage : null;
  const stageLabel = catalogLabel || (event ? stageDisplay(event.stageCode).label
    : patientStageOptions.find(opt => opt.value === legacy?.stage)?.label || legacy?.stage);
  const badgeColor = event ? stageDisplay(event.stageCode).badge : getStageBadgeColor(legacy?.stage || '');
  const stageNote = event?.note || legacy?.notes;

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
  if (dashboard) {
    const phone = patient.telefonszam?.trim();
    const email = patient.email?.trim();
    const address = [[patient.iranyitoszam, patient.varos].filter(Boolean).join(' '), patient.cim].filter(Boolean).join(', ');
    const referral = [patient.beutaloOrvos, patient.beutaloIntezmeny].filter(Boolean).join(' · ');
    const stageDate = event?.at || legacy?.stageDate;
    const showStage = canReadDashboard && stageLabel && (!currentStage ||
      (currentStage.patientId === patient.id && (!episodeId || episodeId === currentStage.episodeId)));
    const linkStyle = 'inline-flex min-w-0 items-center gap-1.5 font-medium text-teal-800 hover:underline dark:text-teal-200';
    const actionStyle = 'inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800';
    const assignable = canReadDashboard && canAssignDoctor && (!staff || staff.role === 'admin' || staff.role === 'fogpótlástanász');
    return <section aria-label="Betegadatok" className="mb-3 rounded-xl border border-slate-200 bg-white text-sm text-slate-800 [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
      <div className="flex flex-wrap items-center gap-3 px-3 py-3 sm:px-4">
        <span aria-hidden className="hidden size-11 shrink-0 place-items-center rounded-full bg-teal-50 font-bold text-teal-800 dark:bg-teal-950 dark:text-teal-200 sm:grid">{getInitials(patient.nev)}</span>
        <div className="min-w-0 flex-1 basis-64">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-xl font-bold tracking-tight sm:text-2xl">{patient.nev || 'Névtelen beteg'}</h2>
            {showStage && <span className={`rounded-md px-2 py-1 text-[13px] font-medium ${badgeColor}`}>
              {stageLabel}{stageDate && <> · <HeaderDate value={stageDate} /></>}
            </span>}
          </div>
          {canReadDashboard && <div className="flex flex-wrap gap-x-3 text-slate-600 dark:text-slate-300">
            <PatientDemographics patient={patient} className="flex flex-wrap gap-x-3" />
            {patient.taj && <span>TAJ ••• ••• {patient.taj.slice(-3)}</span>}
            {isMinor && (guardianName ? <span>Kiskorú · képviselő {guardianName}</span> :
              <Link className="text-red-700 underline dark:text-red-300" href={`/patients/${patient.id}/view?tab=torzsadatok#section-szemelyes`}>Kiskorú · törvényes képviselő hiányzik</Link>)}
          </div>}
          {showStage && stageNote && <p className="text-[13px] text-slate-600 dark:text-slate-300">{stageNote}</p>}
        </div>
        {!canReadDashboard && patient.kezeleoorvos && <p>Kezelőorvos · {patient.kezeleoorvos}</p>}
        {canReadDashboard && <div className="flex flex-wrap gap-2 text-[13px]">
          {onImpersonate && (!staff || staff.role === 'admin') && <button className={actionStyle} type="button" onClick={onImpersonate}>Belépés betegként</button>}
          {onEditDetails && <button className={actionStyle} type="button" onClick={onEditDetails}><UserRound size={15} />Törzsadatok</button>}
          {onOpenPlan && <button className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-teal-700 px-3 font-semibold text-white hover:bg-teal-800" type="button" onClick={onOpenPlan}><ClipboardList size={15} />Kezelési terv</button>}
        </div>}
      </div>
      {canReadDashboard && <>
        {completeness?.allergy && <p className="mx-3 mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-950 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-100 sm:mx-4">
          <strong>Allergia vagy gyanú</strong> · {completeness.allergy.detail || completeness.allergy.status}
          {completeness.allergy.detail && !completeness.allergy.detail.includes(completeness.allergy.status) && <> · {completeness.allergy.status}</>}
          <span className="ml-2 text-[13px]">Lelet · {completeness.allergy.day}</span>
        </p>}
        <div className="grid gap-x-5 gap-y-2 border-t border-slate-100 px-3 py-2.5 text-[13px] leading-5 dark:border-slate-800 sm:grid-cols-2 sm:px-4 lg:grid-cols-3">
          <div className="min-w-0 space-y-0.5">
            <h3 className="font-semibold">Elérhetőség</h3>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5">
              {phone && <a className={linkStyle} href={`tel:${phone.replace(/\s/g, '')}`}><Phone className="shrink-0" size={14} />{phone}</a>}
              {email && <a className={linkStyle} href={`mailto:${email}`}><Mail className="shrink-0" size={14} />{email}</a>}
              {!phone && !email && <p className="text-slate-500 dark:text-slate-400">Nincs telefonszám vagy e-mail-cím.</p>}
            </div>
            {address && <p className="flex items-start gap-1.5"><MapPin className="mt-0.5 shrink-0" size={14} />{address}</p>}
          </div>
          <div className="min-w-0 space-y-0.5">
            <h3 className="font-semibold">Kezelőorvos</h3>
            {assignable && patient.id
              ? <div className="[&>button>span]:!max-w-none [&>button>span]:!whitespace-normal [&>button]:max-w-full [&>button]:text-left">
                  <KezeloorvosDelegationWidget key={patient.id} patientId={patient.id} canAssign />
                </div>
              : <p>{patient.kezeleoorvos || 'Nincs kijelölt kezelőorvos'}</p>}
            {referral && <p><span className="text-slate-500 dark:text-slate-400">Beutaló · </span>{referral}</p>}
          </div>
          {(patient.felvetelDatuma || (canSeeRegistration && (patient.createdAt || patient.createdBy))) &&
            <div className="min-w-0 space-y-0.5">
              {patient.felvetelDatuma && <p><strong className="font-semibold">Felvétel</strong> · <HeaderDate value={patient.felvetelDatuma} /></p>}
              {canSeeRegistration && patient.createdAt && <p>Regisztráció · <HeaderDate value={patient.createdAt} /></p>}
              {canSeeRegistration && patient.createdBy && <p><span className="text-slate-500 dark:text-slate-400">Regisztráló · </span>{patient.createdBy}</p>}
            </div>}
        </div>
        <div className="flex flex-wrap items-start gap-x-5 gap-y-1.5 rounded-b-xl border-t border-slate-100 bg-slate-50/80 px-3 py-2.5 text-[13px] dark:border-slate-800 dark:bg-slate-950/40 sm:px-4">
          {completeness ? <>
            <div className="flex flex-wrap items-baseline gap-x-3 lg:block">
              <strong className="font-semibold">Adatteljesség · {completeness.score}%</strong>
              <p className={completeness.clinicalMissing ? 'font-medium text-amber-900 dark:text-amber-200' : 'text-teal-800 dark:text-teal-200'}>
                {completeness.clinicalMissing ? `${completeness.clinicalMissing} kötelező adat hiányzik` : 'Minden kötelező adat megvan'}
              </p>
            </div>
            {missing > 0 && <div className="min-w-0 flex-1 basis-72 space-y-1">
              {groups.filter(group => group.items.length).map(group => <div key={group.title} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="font-medium text-slate-600 dark:text-slate-300">{group.title}</span>
                {group.items.map(item => <Link key={item.key} prefetch={false}
                  className="text-teal-800 underline decoration-teal-600/40 underline-offset-2 hover:decoration-current dark:text-teal-200"
                  href={completenessEditHref(patient.id!, item.key, episodeId)}>{item.label}</Link>)}
              </div>)}
            </div>}
          </> : <p role="status">{failed ? 'Az adatteljességet nem sikerült betölteni.' : 'Adatteljesség betöltése…'}</p>}
        </div>
      </>}
    </section>;
  }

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
            {stageLabel && <span className={`block px-2 py-1 rounded text-sm ${badgeColor}`} title={stageNote || stageLabel}>{stageLabel}</span>}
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
