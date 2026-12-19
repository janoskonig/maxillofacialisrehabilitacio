'use client';

import { useState } from 'react';
import { TreatmentPlannerLauncher, type PatientMatch } from '@/components/TreatmentPlannerLauncher';
import { PlannerDialog } from '@/components/visit-plan/planner/PlannerDialog';
import type { NotificationNoticeData } from '@/components/appointments/NotificationNotice';
import type { PatientEpisode } from '@/lib/types';
import type { CalendarSlot } from '@/lib/calendar-view';
import { clinicTime, clinicDateKey } from '@/lib/datetime';
import { FlowAppointmentDialog } from './FlowAppointmentDialog';
import '@/components/visit-plan/planner/planner.css';

export function CalendarBooking({ slot, onClose, onSaved }: {
  slot?: CalendarSlot;
  onClose: () => void;
  onSaved: (notice: NotificationNoticeData) => void;
}) {
  const [selection, select] = useState<{ patient: PatientMatch; episode?: PatientEpisode }>();
  if (selection) return <FlowAppointmentDialog
    patientId={selection.patient.id} patientName={selection.patient.nev || 'Névtelen beteg'}
    episode={selection.episode} action={{ kind: 'book' }}
    initialSlot={slot && { ...slot, dentistUserId: slot.providerId }}
    onClose={onClose} onSaved={onSaved} />;
  return <div className="vp-root">
    <PlannerDialog title="Új időpont foglalása" wide onClose={onClose}>
      {slot && <div className="vp-check-date">
        <strong>{clinicDateKey(new Date(slot.startTime))} · {clinicTime(slot.startTime)} · {slot.durationMinutes || 30} perc</strong>
        <span>{slot.dentistName || slot.dentistEmail}</span>
      </div>}
      <TreatmentPlannerLauncher requireEpisode={slot?.slotPurpose === 'work'} onBook={(patient, episode) => select({ patient, episode })} />
    </PlannerDialog>
  </div>;
}
