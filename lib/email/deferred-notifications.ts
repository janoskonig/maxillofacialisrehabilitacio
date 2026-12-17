import { getDbPool } from '../db';
import { clinicalWritePaused } from '../clinical-write-stop';
import { ensureAdminNotificationQueueSchema } from './notification-queue-schema';

// Never copy subjects, bodies, patient identifiers, attachments or links into the
// digest. Store one category per suppressed delivery, independent of device count.
const DEFERRED_LABELS: Record<string, string> = {
  mail_generic: 'Egyéb e-mail',
  mail_account: 'Fiókértesítés',
  mail_account_inactive_notice: 'Inaktív fiók',
  mail_appointment: 'Időponttal kapcsolatos e-mail',
  mail_appointment_request: 'Új időpontkérés a betegportálon',
  mail_message: 'Üzenet érkezett',
  mail_consilium_invitation: 'Konzíliumi meghívó',
  mail_consilium_prep: 'Konzílium előkészítése',
  mail_task_reminder: 'Teendő emlékeztetője e-mailben',
  mail_feedback_response: 'Válasz visszajelzésre',
  mail_lab_quote: 'Árajánlatkérés',
  mail_consent_conflict: 'Kutatási hozzájárulás megtagadása vagy visszavonása',
  mail_missing_data_escalation: 'Hiányzó adatok miatti adminisztrátori teendő',
  mail_missing_data_reminder: 'Hiányzó betegadatok',
  mail_missing_data_referrer_digest: 'Hiányzó beutalói adatok',
  mail_ohip_reminder: 'OHIP-14 emlékeztető másolata',
  push_appointment: 'Időpontértesítés (push)',
  push_message: 'Üzenetértesítés (push)',
  push_task: 'Teendő emlékeztetője (push)',
  push_feedback: 'Új visszajelzés',
  push_critical_feedback: 'Lezáratlan kritikus visszajelzések',
  push_consilium: 'Konzílium (push)',
  push_reminder: 'Emlékeztető (push)',
};

export async function deferOwnerNotification(kind: string, dedupeKey?: string): Promise<void> {
  const type = Object.prototype.hasOwnProperty.call(DEFERRED_LABELS, kind) ? kind : 'mail_generic';
  if (await clinicalWritePaused()) return;
  await ensureAdminNotificationQueueSchema();
  await getDbPool().query(
    `INSERT INTO admin_notification_queue (notification_type, summary_text, pending_for, dedupe_key)
     VALUES ($1, $2, 'personal', $3)
     ON CONFLICT DO NOTHING`,
    [type, DEFERRED_LABELS[type], dedupeKey ?? null],
  );
}
