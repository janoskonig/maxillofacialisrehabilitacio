import { getDbPool } from '@/lib/db';
import { clinicalWritePaused } from '@/lib/clinical-write-stop';
import { getBaseUrlForEmail, isEmailDryRun, sendDoctorMessageNotification, sendNewMessageNotification } from '@/lib/email';
import { sendPushNotification } from '@/lib/push-notifications';
import { humanizeMessagePreview } from './message-preview-text';
import { sqlPatientEverTreated } from './patient-message-scope';

interface Job {
  id: string;
  channel: 'doctor' | 'patient';
  message_id: string;
  recipient_id: string;
  medium: 'email' | 'push';
  attempts: number;
  lease_token: string;
}
type Outcome = 'sent' | 'skipped' | 'partial' | 'queued' | 'failed';
type Delivery = {
  email: string | null;
  recipient: string | null;
  nem: string | null;
  push_user: string | null;
  patient_id: string | null;
  sender: string | null;
  sender_id: string;
  sender_type: 'patient' | 'doctor';
  group_id: string | null;
  subject: string | null;
  message: string;
};

const MAX_ATTEMPTS = 5;

// A jogosultság megszűnhet a mentés és a feldolgozás között. A sorban csak
// azonosítók vannak, a címzettet és az üzenetet kézbesítéskor oldjuk fel.
async function resolveDelivery(job: Job): Promise<Delivery | undefined> {
  const query = job.channel === 'doctor'
    ? `SELECT u.email, u.doktor_neve AS recipient, NULL AS nem, u.id AS push_user,
              NULL AS patient_id, COALESCE(m.sender_name, m.sender_email) AS sender,
              m.sender_id, 'doctor' AS sender_type, m.group_id, m.subject, m.message
         FROM doctor_messages m JOIN users u ON u.id = $2 AND u.active
        WHERE m.id = $1 AND m.sender_id <> u.id AND (
          (m.group_id IS NULL AND m.recipient_id = u.id)
          OR EXISTS (SELECT 1 FROM doctor_message_group_participants gm
                      WHERE gm.group_id = m.group_id AND gm.user_id = u.id)
        )`
    : `SELECT CASE WHEN m.sender_type = 'doctor' THEN p.email ELSE target.email END AS email,
              CASE WHEN m.sender_type = 'doctor' THEN p.nev ELSE target.doktor_neve END AS recipient,
              CASE WHEN m.sender_type = 'doctor' THEN p.nem END AS nem,
              CASE WHEN m.sender_type = 'patient' THEN target.id END AS push_user,
              m.patient_id,
              CASE WHEN m.sender_type = 'doctor' THEN COALESCE(author.doktor_neve, m.sender_email)
                   ELSE p.nev END AS sender,
              m.sender_id, m.sender_type, NULL AS group_id, m.subject, m.message
         FROM messages m
         JOIN patients p ON p.id = m.patient_id AND p.halal_datum IS NULL
         LEFT JOIN users author ON author.id = m.sender_id
         LEFT JOIN users target ON target.id = $2 AND target.active AND target.role <> 'technikus'
        WHERE m.id = $1 AND (
          (m.sender_type = 'doctor' AND m.patient_id = $2)
          OR (m.sender_type = 'patient' AND target.id IS NOT NULL AND (
            (m.recipient_doctor_id = target.id AND (target.role = 'admin' OR ${sqlPatientEverTreated('$2::uuid')}))
            OR (m.recipient_doctor_id IS NULL AND target.role = 'admin')
          ))
        )`;
  const result = await getDbPool().query<Delivery>(query, [job.message_id, job.recipient_id]);
  return result.rows[0];
}

async function deliver(job: Job): Promise<Outcome> {
  if (isEmailDryRun()) return 'skipped';
  const delivery = await resolveDelivery(job);
  if (!delivery) return 'skipped';
  const { sender, sender_type: senderType, group_id: group, patient_id: patient, subject } = delivery;
  const toPatient = job.channel === 'patient' && senderType === 'doctor';
  const preview = humanizeMessagePreview(delivery.message);
  if (job.medium === 'email') {
    if (!delivery.email) return 'skipped';
    const baseUrl = getBaseUrlForEmail();
    if (job.channel === 'doctor') {
      await sendDoctorMessageNotification(delivery.email, delivery.recipient, sender, subject, preview, baseUrl);
    } else {
      await sendNewMessageNotification(delivery.email, delivery.recipient, delivery.nem,
        sender, senderType, subject, preview, baseUrl, toPatient ? job.recipient_id : undefined);
    }
    return 'sent';
  }

  // A push-feliratkozások munkatársi azonosítóhoz kötöttek.
  if (toPatient || !delivery.push_user) return 'skipped';
  const url = job.channel === 'doctor'
    ? `/messages?tab=doctor-doctor&${group ? 'groupId=' + group : 'doctorId=' + delivery.sender_id}`
    : `/messages?tab=doctor-patient&patientId=${patient}`;
  const prefix = job.channel === 'patient' ? 'message' : group ? 'doctor-message-group-' + group : 'doctor-message';
  const result = await sendPushNotification(delivery.push_user, {
    title: group ? 'Új üzenet (csoport)' : 'Új üzenet',
    body: `${sender || (senderType === 'doctor' ? 'Orvos' : 'Beteg')}: ${subject || preview.slice(0, 50)}${!subject && preview.length > 50 ? '…' : ''}`,
    icon: '/icon-192x192.png',
    tag: `${prefix}-${job.message_id}`,
    data: { type: 'message', id: job.message_id, url },
  });
  // Részsiker után ne küldjünk ismét a már értesített eszközöknek.
  if (result.sent) return result.failed ? 'partial' : 'sent';
  if (result.failed) throw new Error('Push delivery failed');
  return 'skipped';
}

/** Egyetlen feladat lefoglalása. A hálózati hívás alatt nincs nyitott tranzakció. */
export async function processChatNotification(): Promise<boolean> {
  const pool = getDbPool();
  if (await clinicalWritePaused(pool)) return false;
  const claim = await pool.query<Job>(
    `WITH next_job AS (
       SELECT id FROM chat_notification_outbox
        WHERE status IN ('queued','processing') AND available_at <= now()
        ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE chat_notification_outbox q
        SET status = 'processing', lease_token = gen_random_uuid(),
            available_at = now() + interval '5 minutes', attempts = attempts + 1
       FROM next_job WHERE q.id = next_job.id RETURNING q.*`,
  );
  const job = claim.rows[0];
  if (!job) return false;
  let outcome: Outcome;
  try {
    outcome = job.attempts > MAX_ATTEMPTS ? 'failed' : await deliver(job);
  } catch {
    outcome = job.attempts < MAX_ATTEMPTS ? 'queued' : 'failed';
  }
  await pool.query(
    `UPDATE chat_notification_outbox
        SET status = $3, lease_token = NULL,
            available_at = now() + make_interval(secs => $4::int),
            finished_at = CASE WHEN $3 = 'queued' THEN NULL ELSE now() END
      WHERE id = $1 AND lease_token = $2`,
    [job.id, job.lease_token, outcome, outcome === 'queued' ? 30 * 2 ** (job.attempts - 1) : 0],
  );
  if (outcome === 'failed' || outcome === 'partial') {
    console.warn('[chat] Értesítés kézbesítése', job.channel, job.medium, outcome);
  }
  return true;
}

export async function startChatNotifications() {
  // A bekapcsolt sorhoz a 120-as migráció mindkét triggerére szükség van.
  // Hiányos séma esetén a régi példány maradjon forgalomban.
  const schema = await getDbPool().query(
    `SELECT tgrelid FROM pg_trigger
      WHERE tgname = 'enqueue_chat_notifications' AND tgenabled IN ('O', 'A')
        AND tgrelid IN ('public.messages'::regclass, 'public.doctor_messages'::regclass)
        AND to_regclass('public.chat_notification_outbox') IS NOT NULL`,
  );
  if (schema.rowCount !== 2) throw new Error('A chat értesítési sor sémája hiányos.');

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (let i = 0; i < 20; i++) {
        if (!await processChatNotification()) break;
      }
    } catch {
      console.error('[chat] Az értesítési sor feldolgozása sikertelen, újrapróbálás a következő ütemben.');
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, 3_000);
  timer.unref();
  return () => clearInterval(timer);
}
