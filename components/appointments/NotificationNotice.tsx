'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { notificationSummary, type AppointmentNotifications, type NotificationStatus } from '@/lib/appointment-notifications';

export interface NotificationNoticeData {
  patientId?: string;
  result: string;
  notifications?: AppointmentNotifications;
}

const recipients = ['patient', 'dentist'] as const;
type Recipient = typeof recipients[number];
const recipientLabel = { patient: 'Páciens', dentist: 'Orvos' };
const retryLabel = { patient: 'E-mail újraküldése a páciensnek', dentist: 'E-mail újraküldése az orvosnak' };

type RetryResult = { status?: NotificationStatus; message?: string; terminal: boolean };
type NoticeProps = { notice: NotificationNoticeData; dismiss: () => void };

export function NotificationNotice({ notice, dismiss }: {
  notice: NotificationNoticeData | null;
  dismiss: () => void;
}) {
  if (!notice) return null;
  const ids = notice.notifications?.retryIds;
  // A late response from a previous operation belongs to that operation only.
  return <NoticePanel key={JSON.stringify([notice.patientId, ids?.patient, ids?.dentist])}
    notice={notice} dismiss={dismiss} />;
}

function NoticePanel({ notice, dismiss }: NoticeProps) {
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState<Recipient | null>(null);
  const [attempts, setAttempts] = useState<Partial<Record<Recipient, RetryResult>>>({});
  const { patientId, result, notifications } = notice;
  const current: AppointmentNotifications = {
    patient: attempts.patient?.status ?? notifications?.patient,
    dentist: attempts.dentist?.status ?? notifications?.dentist,
  };
  const warn = recipients.some(target => current[target] && current[target] !== 'submitted');

  useEffect(() => {
    panel.current?.focus();
  }, [notice]);

  const retry = async (target: Recipient) => {
    const retryId = notifications?.retryIds?.[target];
    if (!retryId || current[target] !== 'failed' || attempts[target]?.terminal || pending.current) return;
    pending.current = true;
    setBusy(target);
    setAttempts(previous => ({ ...previous, [target]: undefined }));
    let outcome: RetryResult;
    try {
      // The appointment is already committed. The opaque ID identifies one
      // recipient and one email, including after a lost network response.
      const response = await fetch('/api/appointments/notifications/retry', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retryId }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok) {
        const status = data?.status as NotificationStatus | undefined;
        outcome = {
          terminal: true,
          status,
          message: status === 'failed' || !status
            ? 'Az újraküldés nem sikerült. Ellenőrizze az elérhetőséget, és egyeztessen más módon.'
            : undefined,
        };
      } else if (response.status === 409) {
        outcome = {
          terminal: true,
          message: 'Ez az újraküldési lehetőség már nem érvényes. Ellenőrizze az elérhetőséget, és egyeztessen más módon.',
        };
      } else {
        const temporary = response.status >= 500 || response.status === 408 || response.status === 429;
        const reason = typeof data?.error === 'string' ? data.error : 'Az újraküldés sikertelen.';
        outcome = {
          terminal: !temporary,
          message: reason + (temporary ? ' Próbálja újra később.' : ' Ellenőrizze az elérhetőséget.'),
        };
      }
    } catch {
      outcome = { terminal: false, message: 'Hálózati hiba. Az újraküldés eredménye nem ismert. Próbálja újra.' };
    }
    setAttempts(previous => ({ ...previous, [target]: outcome }));
    pending.current = false;
    setBusy(null);
  };

  return (
    <div ref={panel} tabIndex={-1} role={warn ? 'alert' : 'status'}
      className={`my-2 min-w-0 scroll-mt-24 rounded-md p-3 text-sm break-words ${warn
        ? 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-100'
        : 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-100'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="whitespace-pre-line"><strong>{result}</strong>{notificationSummary(current)}</p>
        <button type="button" className="min-h-11 underline" onClick={dismiss} disabled={!!busy}>Bezárás</button>
      </div>
      {recipients.map(target => {
        const attempt = attempts[target];
        const canRetry = current[target] === 'failed' && notifications?.retryIds?.[target] && !attempt?.terminal;
        if (!canRetry && !attempt?.message) return null;
        return (
          <div className="mt-2" key={target}>
            {attempt?.message && <p className="mb-1">{recipientLabel[target]}: {attempt.message}</p>}
            {canRetry && (
              <button type="button" disabled={!!busy} aria-busy={busy === target}
                className="btn-secondary inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-normal text-sm sm:w-auto"
                onClick={() => void retry(target)}>
                {busy === target && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />}
                {retryLabel[target]}
              </button>
            )}
          </div>
        );
      })}
      {patientId && (current.patient === 'failed' || current.patient === 'no_address') && (
        <Link className="mt-2 inline-flex min-h-11 items-center underline" href={`/patients/${encodeURIComponent(patientId)}/view`}>
          Páciens elérhetőségeinek megnyitása
        </Link>
      )}
    </div>
  );
}
