'use client';

import { useRouter } from 'next/navigation';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { useEffect } from 'react';
import { useAppointmentOutcomes, type OutcomeAppointment } from '@/hooks/useAppointmentOutcomes';
import { AppointmentOutcomeRow } from './AppointmentOutcomeRow';

interface Props {
  appointments: OutcomeAppointment[];
  onUpdate?: () => void;
  className?: string;
  nextId?: string;
  canEdit?: boolean;
  now?: number;
  onEditing?: (editing: boolean) => void;
}

export function AppointmentOutcomeList({ appointments, onUpdate, className = '', nextId, now = Date.now(), canEdit = true, onEditing }: Props) {
  const c = useAppointmentOutcomes(appointments, onUpdate);
  const editing = Boolean(c.editingId || c.retryingId);
  const router = useRouter();
  useUnsavedNavigation({ dirty: editing, saving: c.statusSaving || c.retrySaving, navigate: href => router.push(href) });
  useEffect(() => { onEditing?.(editing); }, [editing, onEditing]);
  return (
    <ul className={`divide-y divide-slate-200 dark:divide-slate-700 ${className}`}>
      {c.appointments.map(appointment => (
        <AppointmentOutcomeRow key={appointment.id} appointment={appointment} c={c} highlighted={appointment.id === nextId} canEdit={canEdit} now={now} />
      ))}
    </ul>
  );
}
