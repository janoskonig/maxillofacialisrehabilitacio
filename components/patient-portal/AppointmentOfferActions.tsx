'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';

type Decision = 'approve' | 'reject';
type OfferIdentity = {
  appointmentId: string;
  offerId: string;
  channel: 'portal' | 'chat';
};

interface ActionProps extends OfferIdentity {
  startTime: string;
  onRefresh: () => void | Promise<void>;
}

export function formatPortalAppointmentTime(startTime: string) {
  return new Date(startTime).toLocaleString('hu-HU', {
    timeZone: 'Europe/Budapest',
    dateStyle: 'full',
    timeStyle: 'short',
  });
}

export async function submitAppointmentOfferDecision({
  appointmentId, offerId, channel, decision,
}: OfferIdentity & { decision: Decision }) {
  const response = await fetch(`/api/patient-portal/appointments/${encodeURIComponent(appointmentId)}/${decision}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ offerId, channel }),
  });
  const result = await response.json();
  if (!response.ok || !result?.success) {
    return {
      success: false,
      message: result?.error || 'A válasz mentése sikertelen.',
      stale: [400, 401, 403, 404, 409, 410].includes(response.status),
    };
  }
  return { success: true, message: result.message, stale: false };
}

/** A decision is bound to the displayed offer, even when its appointment ID is reused. */
export function AppointmentOfferActions(props: ActionProps) {
  return <OfferConfirmation key={props.offerId} {...props} />;
}

function OfferConfirmation({ appointmentId, offerId, startTime, channel, onRefresh }: ActionProps) {
  const { showToast } = useToast();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<string | null>(null);
  const saving = useRef(false);
  const startsAt = Date.parse(startTime);

  useEffect(() => {
    if (!Number.isFinite(startsAt)) return;
    let timer: ReturnType<typeof setTimeout>;
    function checkExpiry() {
      const remaining = startsAt - Date.now();
      if (remaining <= 0) setClosed('Az ajánlat lejárt.');
      else timer = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
    }
    checkExpiry();
    return () => clearTimeout(timer);
  }, [startsAt]);

  if (!offerId || !Number.isFinite(startsAt)) return null;
  if (closed || startsAt <= Date.now()) {
    return <p role="status" className="text-sm text-gray-600 dark:text-gray-300">{closed || 'Az ajánlat lejárt.'}</p>;
  }

  async function submit() {
    if (!decision || saving.current || startsAt <= Date.now()) return;
    saving.current = true;
    setBusy(true);
    try {
      const result = await submitAppointmentOfferDecision({ appointmentId, offerId, channel, decision });
      if (result.success || result.stale) setClosed(result.message);
      showToast(result.message, result.success ? 'success' : 'error');
    } catch {
      showToast('Nem érkezett visszaigazolás. Ellenőrizzük az ajánlat állapotát.', 'info');
    }
    try {
      // Refresh on conflicts and uncertain network outcomes as well as successful writes.
      await onRefresh();
    } catch {
      showToast('A frissítés nem sikerült. Kérjük, töltse be újra az oldalt.', 'error');
    } finally {
      saving.current = false;
      setBusy(false);
      setDecision(null);
    }
  }

  const accept = decision === 'approve';
  const base = 'min-h-[44px] flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium disabled:opacity-60';
  const primary = base + ' bg-medical-primary hover:bg-medical-primary-dark text-white';
  const secondary = base + ' border border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-800';
  return (
    <div className="space-y-2" aria-busy={busy}>
      {decision ? (
        <>
          <p aria-live="polite" className="text-sm text-gray-900 dark:text-gray-100">
            {accept ? 'Elfogadja' : 'Elutasítja'} a következő időpontot?{' '}
            <strong>{formatPortalAppointmentTime(startTime)}</strong>
            {!accept && ' Az időpont felszabadul.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={submit}
              className={accept ? primary : base + ' bg-red-700 text-white hover:bg-red-800'}>
              {busy ? 'Mentés…' : accept ? 'Igen, elfogadom' : 'Igen, elutasítom'}
            </button>
            <button type="button" disabled={busy} className={secondary + ' text-gray-800 dark:text-gray-100'}
              onClick={() => setDecision(null)}>
              Mégse
            </button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} onClick={() => setDecision('approve')}>
            <Check aria-hidden className="h-4 w-4" /> Elfogadom
          </button>
          <button type="button" className={secondary + ' text-red-700 dark:text-red-300'} onClick={() => setDecision('reject')}>
            <X aria-hidden className="h-4 w-4" /> Elutasítom
          </button>
        </div>
      )}
    </div>
  );
}
