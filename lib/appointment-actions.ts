import type { AppointmentStatus } from '@/lib/appointment-status';
import type { AppointmentType } from '@/lib/appointment-constants';

export interface AppointmentActionState {
  startTime: string | Date;
  appointmentStatus?: string | null;
  approvalStatus?: string | null;
  recordedAt?: string | Date | null;
  patientDeceased?: boolean;
  slotStatus?: string | null;
}

/** Pending offers may be withdrawn, but must never become confirmed on a move or download. */
export function canCancelAppointment(a: AppointmentActionState, now = Date.now()): boolean {
  return (a.slotStatus == null || a.slotStatus === 'booked') && !a.recordedAt && a.appointmentStatus == null && a.approvalStatus !== 'rejected'
    && new Date(a.startTime).getTime() > now;
}

export function canMoveAppointment(a: AppointmentActionState, now = Date.now()): boolean {
  return !a.patientDeceased && canCancelAppointment(a, now) && (a.approvalStatus == null || a.approvalStatus === 'approved');
}

export const canDownloadCalendar = canMoveAppointment;

export function visitDuration(minutes?: number | null): number {
  return minutes && Number.isFinite(minutes) && minutes > 0 ? minutes : 30;
}

export const correctionReasons = [
  'Téves státuszválasztás',
  'Másik vizithez tartozó bejegyzés',
  'Utólag pontosított részvétel',
] as const;

interface OutcomeFields {
  appointmentStatus?: string | null;
  appointmentType?: string | null;
  completionNotes?: string | null;
  isLate?: boolean | null;
  typeLabel?: string | null;
}

interface OutcomeEdit extends OutcomeFields {
  appointmentStatus: AppointmentStatus | null;
  appointmentType: AppointmentType | '' | null;
  correctionReason?: string;
  clinicalEvent?: string;
  stageCode?: string;
}

/** Do not replay an outcome and its side effects when only editing metadata. */
export function outcomePatch(before: OutcomeFields, form: OutcomeEdit) {
  const changeStatus = (before.appointmentStatus ?? null) !== form.appointmentStatus;
  const sendStatus = changeStatus || !!form.stageCode || !!form.clinicalEvent;
  const sendNotes = (sendStatus && form.appointmentStatus === 'completed') ||
    (!!form.appointmentStatus && (form.completionNotes ?? '') !== (before.completionNotes ?? ''));
  return {
    ...(sendStatus && { appointmentStatus: form.appointmentStatus }),
    ...(sendNotes && { completionNotes: form.completionNotes }),
    ...(!!form.isLate !== !!before.isLate && { isLate: !!form.isLate }),
    ...((form.appointmentType || null) !== (before.appointmentType || null) &&
        { appointmentType: form.appointmentType || null }),
    ...(form.typeLabel !== undefined && form.typeLabel !== (before.typeLabel ?? '') && { typeLabel: form.typeLabel }),
    ...(form.stageCode && { stageCode: form.stageCode }),
    ...(form.clinicalEvent && { clinicalEvent: form.clinicalEvent }),
    ...(changeStatus && before.appointmentStatus === 'completed' && { correctionReason: form.correctionReason }),
  };
}
