import type { SendEmailOptions } from './email/config';

export type NotificationStatus = 'submitted' | 'failed' | 'no_address' | 'blocked' | 'dry_run' | 'deferred';
export interface AppointmentNotifications {
  patient?: NotificationStatus;
  dentist?: NotificationStatus;
  retryIds?: Partial<Record<'patient' | 'dentist', string>>;
}

/** A booking has already committed. A rejected mail promise must not turn it into a failed booking. */
export async function trackNotification(
  send: ((onSkipped: NonNullable<SendEmailOptions['onSkipped']>) => Promise<void>) | null,
): Promise<NotificationStatus> {
  if (!send) return 'no_address';
  let status: NotificationStatus = 'submitted';
  try {
    await send(reason => { status = reason; });
    return status;
  } catch {
    // The mail transport already logs failures. Don't expose SMTP errors to clients.
    return 'failed';
  }
}

export function notificationSummary(notifications?: AppointmentNotifications): string {
  const labels: Record<NotificationStatus, string> = {
    submitted: 'e-mail átadva a levelezőszervernek',
    failed: 'az e-mail küldése sikertelen',
    no_address: 'nincs e-mail cím, az értesítés elmaradt',
    blocked: 'az értesítés letiltva',
    deferred: 'az értesítés a következő összefoglalóba kerül',
    dry_run: 'tesztüzem, nem ment ki e-mail',
  };
  return (['patient', 'dentist'] as const).map(recipient => {
    const status = notifications?.[recipient];
    if (!status) return '';
    return `
${recipient === 'patient' ? 'Páciens' : 'Orvos'}: ${labels[status]}.`;
  }).join('');
}
