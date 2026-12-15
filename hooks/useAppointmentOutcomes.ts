'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { rebookAppointmentHref } from '@/lib/appointment-navigation';
import { isAppointmentStatus, type AppointmentStatus } from '@/lib/appointment-status';
import { isAppointmentType, type AppointmentType } from '@/lib/appointment-constants';
import { outcomePatch } from '@/lib/appointment-actions';
import { useRouter } from 'next/navigation';
import { extractApiError, formatApiError } from '@/lib/extract-api-error';

// A „mai időpontok" sor kimenetel-kezelésének teljes állapota + összes handler.
// Korábban a TodaysAppointmentsWidget-be ágyazva élt; innen használja a dedikált
// Mai időpontok oldal (AppointmentOutcomeList) — egyetlen forrásból. A fetch/PATCH
// hívások változatlanok: /api/appointments/:id/status és /attempt-outcome.

export interface OutcomeAppointment {
  id: string;
  rowVersion?: string;
  patientId: string;
  startTime: string;
  previousStartTime?: string | null;
  durationMinutes?: number | null;
  phaseLabels?: string[];
  timePrecision?: 'day' | 'exact' | null;
  patientName: string | null;
  patientTaj: string | null;
  cim: string | null;
  teremszam: string | null;
  appointmentStatus?: string | null;
  completionNotes?: string | null;
  isLate?: boolean | null;
  dentistEmail?: string | null;
  dentistName?: string | null;
  appointmentType?: string | null;
  typeLabel?: string | null;
  episodeId?: string | null;
  stepCode?: string | null;
  pool?: string | null;
  workPhaseId?: string | null;
  attemptNumber?: number | null;
  stepLabel?: string | null;
  rebookNeeded?: boolean | null;
  canRebook?: boolean;
  isDeliveryStep?: boolean;
  currentStageCode?: string | null;
  currentStageLabel?: string | null;
  stageOptions?: Array<{ code: string; labelHu: string; orderIndex: number }>;
}

/** Mentés utáni stádium-visszajelzés egy időpontsoron. */
export interface StageNotice {
  message: string;
  /** true, ha a származtatott stádiumváltás elmaradt (figyelmeztetés, nem siker). */
  skipped: boolean;
}

export interface StatusForm {
  appointmentStatus: AppointmentStatus | null;
  correctionReason: string;
  completionNotes: string;
  isLate: boolean;
  appointmentType: AppointmentType | '';
  typeLabel: string;
  clinicalEvent: '' | 'delivery';
  stageCode: string;
}

const EMPTY_FORM: StatusForm = {
  appointmentStatus: null,
  correctionReason: '',
  completionNotes: '',
  isLate: false,
  appointmentType: '',
  typeLabel: '',
  clinicalEvent: '',
  stageCode: '',
};

export function useAppointmentOutcomes(initial: OutcomeAppointment[], onUpdate?: () => void) {
  const router = useRouter();
  const [appointments, setAppointments] = useState<OutcomeAppointment[]>(initial);
  const saving = useRef(false);
  // A background refresh must never upgrade the version of an open draft.
  const original = useRef<OutcomeAppointment | null>(null);
  const [statusSaving, setStatusSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryReason, setRetryReason] = useState('');
  const [retrySaving, setRetrySaving] = useState(false);
  const [statusForm, setStatusForm] = useState<StatusForm>(EMPTY_FORM);
  const [stageNotices, setStageNotices] = useState<Record<string, StageNotice>>({});

  useEffect(() => {
    setAppointments(initial);
  }, [initial]);

  // Deep-link into the patient booking flow for a reopened step.
  const rebook = useCallback((appointment: OutcomeAppointment, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!appointment.patientId || appointment.canRebook === false) return;
    router.push(rebookAppointmentHref(appointment));
  }, [router]);

  const startEdit = useCallback((appointment: OutcomeAppointment) => {
    original.current = appointment;
    setEditingId(appointment.id);
    setRetryingId(null);
    setStatusForm({
      appointmentStatus: isAppointmentStatus(appointment.appointmentStatus) ? appointment.appointmentStatus : null,
      correctionReason: '',
      completionNotes: appointment.completionNotes || '',
      isLate: appointment.isLate || false,
      appointmentType: isAppointmentType(appointment.appointmentType) ? appointment.appointmentType : '',
      typeLabel: appointment.typeLabel || '',
      // Az átadás-munkafázisból következő stádiumváltást a szerver vezeti le a
      // step_code-ból. Ha a kliens is „delivery”-t küldene, a szerver KÉRT
      // váltásként kezelné, és egy stádium-akadály (nincs epizód / lezárt epizód)
      // az egész kimenetel-mentést visszagördítené. Csak azt küldjük, amit a
      // felhasználó tényleg kiválasztott.
      clinicalEvent: '',
      stageCode: '',
    });
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setStatusForm(EMPTY_FORM);
  }, []);

  const saveStatus = useCallback(async (appointmentId: string) => {
    if (saving.current) return;
    if (statusForm.appointmentStatus === 'completed' && !statusForm.completionNotes.trim()) {
      alert('A "mi történt?" mező kitöltése kötelező sikeresen teljesült időpont esetén.');
      return;
    }
    const editedAppointment = original.current;
    if (!editedAppointment || editedAppointment.id !== editingId || appointmentId !== editingId) return;
    if (editedAppointment.appointmentStatus === 'completed' && statusForm.appointmentStatus !== 'completed' &&
        !statusForm.correctionReason) {
      alert('Adja meg a helyesbítés indokát.');
      return;
    }
    const patch = outcomePatch(editedAppointment, statusForm);
    if (patch.appointmentStatus && statusForm.completionNotes.trim()) {
      patch.completionNotes = statusForm.completionNotes.trim();
    }
    if (!Object.keys(patch).length) {
      setEditingId(null);
      return;
    }
    if (
      statusForm.appointmentStatus === 'completed' &&
      (statusForm.clinicalEvent || statusForm.stageCode) &&
      !editedAppointment?.episodeId
    ) {
      alert('Ehhez az időponthoz nincs kezelés rendelve, ezért innen nem váltható stádium.');
      return;
    }

    if (statusForm.stageCode && editedAppointment?.stageOptions?.length) {
      const current = editedAppointment.stageOptions.find(
        (option) => option.code === editedAppointment.currentStageCode,
      );
      const target = editedAppointment.stageOptions.find((option) => option.code === statusForm.stageCode);
      if (
        current &&
        target &&
        target.orderIndex < current.orderIndex &&
        !window.confirm(
          `Biztosan visszaállítja a stádiumot „${target.labelHu}” állapotra? A jelenlegi stádium: „${current.labelHu}”.`,
        )
      ) {
        return;
      }
    }
    if (editedAppointment.completionNotes?.trim() && !statusForm.completionNotes.trim() &&
        !window.confirm('Törli a korábban mentett megjegyzést?')) return;
    saving.current = true;
    setStatusSaving(true);
    try {
      const response = await fetch(`/api/appointments/${appointmentId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...patch, expectedVersion: editedAppointment.rowVersion }),
      });
      if (response.ok) {
        const data = await response.json();
        const stageTransition = data.stageTransition as
          | {
              changed?: boolean;
              skipped?: boolean;
              stageCode?: string | null;
              stageLabel?: string | null;
              message?: string | null;
            }
          | null
          | undefined;
        setAppointments((prev) => prev.map((apt) =>
          apt.id === appointmentId || (stageTransition?.changed && apt.episodeId === editedAppointment?.episodeId)
            ? {
                ...apt,
                ...(apt.id === appointmentId
                  ? {
                      rowVersion: data.appointment.rowVersion ?? apt.rowVersion,
                      appointmentStatus: data.appointment.appointmentStatus,
                      completionNotes: data.appointment.completionNotes,
                      isLate: data.appointment.isLate || false,
                      appointmentType: data.appointment.appointmentType ?? null,
                      typeLabel: data.appointment.typeLabel ?? statusForm.typeLabel ?? apt.typeLabel,
                    }
                  : {}),
                ...(stageTransition?.changed
                  ? {
                      currentStageCode: stageTransition.stageCode ?? apt.currentStageCode,
                      currentStageLabel: stageTransition.stageLabel ?? apt.currentStageLabel,
                    }
                  : {}),
              }
            : apt,
        ));
        if (stageTransition?.message) {
          setStageNotices((prev) => ({
            ...prev,
            [appointmentId]: { message: stageTransition.message!, skipped: !!stageTransition.skipped },
          }));
        } else {
          setStageNotices((prev) => {
            const next = { ...prev };
            delete next[appointmentId];
            return next;
          });
        }
        setEditingId(null);
        setStatusForm(EMPTY_FORM);
        onUpdate?.();
      } else {
        alert(formatApiError(await extractApiError(response, 'Hiba történt az időpont státuszának frissítésekor')));
      }
    } catch (error) {
      console.error('Error updating appointment status:', error);
      alert('Hiba történt az időpont státuszának frissítésekor');
    } finally {
      saving.current = false;
      setStatusSaving(false);
    }
  }, [editingId, statusForm, onUpdate]);

  // Both shortcuts prepare an editable draft. A stray tap must never release a visit.
  const quickStatus = useCallback((appointmentId: string, status: 'completed' | 'no_show') => {
    const appointment = appointments.find(a => a.id === appointmentId);
    if (!appointment) return;
    startEdit(appointment);
    setStatusForm(prev => ({ ...prev, appointmentStatus: status }));
  }, [appointments, startEdit]);

  const startRetry = useCallback((appointment: OutcomeAppointment) => {
    original.current = appointment;
    setRetryingId(appointment.id);
    setEditingId(null);
    setRetryReason('');
  }, []);

  const cancelRetry = useCallback(() => {
    setRetryingId(null);
    setRetryReason('');
  }, []);

  const saveRetry = useCallback(async (appointmentId: string) => {
    if (saving.current || retryingId !== appointmentId || original.current?.id !== appointmentId) return;
    const reason = retryReason.trim();
    if (reason.length < 5) {
      alert('Az indok megadása kötelező (legalább 5 karakter).');
      return;
    }
    saving.current = true;
    setRetrySaving(true);
    try {
      const response = await fetch(`/api/appointments/${appointmentId}/attempt-outcome`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ action: 'mark_unsuccessful', reason, expectedVersion: original.current.rowVersion }),
      });
      if (response.ok) {
        setAppointments((prev) => prev.map((apt) =>
          apt.id === appointmentId ? { ...apt, appointmentStatus: 'unsuccessful', rebookNeeded: apt.canRebook !== false } : apt,
        ));
        setRetryingId(null);
        setRetryReason('');
        onUpdate?.();
      } else {
        alert(formatApiError(await extractApiError(response, 'Hiba történt a sikertelen-jelöléskor')));
      }
    } catch (error) {
      console.error('Error marking appointment unsuccessful:', error);
      alert('Hiba történt a sikertelen-jelöléskor');
    } finally {
      saving.current = false;
      setRetrySaving(false);
    }
  }, [retryReason, retryingId, onUpdate]);

  return {
    appointments,
    editingId,
    retryingId,
    retryReason,
    setRetryReason,
    retrySaving,
    statusForm,
    setStatusForm,
    stageNotices,
    statusSaving,
    rebook,
    startEdit,
    cancelEdit,
    saveStatus,
    quickStatus,
    startRetry,
    cancelRetry,
    saveRetry,
  };
}

export type AppointmentOutcomesController = ReturnType<typeof useAppointmentOutcomes>;
