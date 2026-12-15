'use client';

import { useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { appointmentDateLabel } from '@/lib/appointment-date-label';

interface Props {
  appointment: { id: string; startTime: string };
  onRefresh: () => Promise<void>;
}

export function PortalAppointmentDecision({ appointment, onRefresh }: Props) {
  const { confirm, showToast } = useToast();
  const [processing, setProcessing] = useState(false);

  async function decide(action: 'approve' | 'reject') {
    if (processing) return;
    const accept = action === 'approve';
    const agreed = await confirm(appointmentDateLabel(appointment, 'full'), {
      title: accept ? 'Elfogadja ezt az időpontot?' : 'Elutasítja ezt az időpontot?',
      confirmText: accept ? 'Elfogadom' : 'Elutasítom',
      type: accept ? 'info' : 'danger',
    });
    if (!agreed) return;
    setProcessing(true);
    try {
      const response = await fetch(`/api/patient-portal/appointments/${appointment.id}/${action}`, {
        method: 'POST', credentials: 'include',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        showToast(data.error || 'Az időpont módosítása nem sikerült.', 'error');
      } else {
        showToast(data.message || (accept ? 'Időpont elfogadva.' : 'Időpont elutasítva.'), 'success');
      }
    } catch {
      showToast('A döntés eredménye nem ellenőrizhető. Frissítjük az időpontokat.', 'error');
    } finally {
      await onRefresh();
      setProcessing(false);
    }
  }

  return (
    <div className="flex flex-col sm:flex-row gap-2">
      <button type="button" onClick={() => void decide('approve')} disabled={processing}
        className="flex items-center justify-center gap-2 px-4 py-2 bg-green-700 text-white rounded-md hover:bg-green-800 disabled:opacity-50 mobile-touch-target">
        <CheckCircle2 className="w-4 h-4" /> Elfogadom
      </button>
      <button type="button" onClick={() => void decide('reject')} disabled={processing}
        className="flex items-center justify-center gap-2 px-4 py-2 bg-red-700 text-white rounded-md hover:bg-red-800 disabled:opacity-50 mobile-touch-target">
        <XCircle className="w-4 h-4" /> Elutasítom
      </button>
    </div>
  );
}
