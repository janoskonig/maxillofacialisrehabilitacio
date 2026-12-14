import { getDbPool } from '@/lib/db';
import { sendOhipReminderEmail } from '@/lib/email';
import { queueAdminNotification } from '@/lib/email/admin-notification-queue';
import { getOhipInteractionState } from '@/lib/ohip14-stage';
import { ohipHref, publishReminderCard, recordRepeatReminder } from '@/lib/patient-reminder-chat';
import {
  ensurePatientOhipTask,
  escalateOhipToKezeloorvos,
  closeOpenOhipPatientTasks,
  closeOpenOhipEscalationTasks,
} from '@/lib/ohip14-patient-tasks';

const REMINDER_COOLDOWN_DAYS = 7;

interface ReminderResult {
  sent: number;
  skipped: number;
  errors: number;
  /** Új in-app beteg-feladatok száma. */
  tasksCreated: number;
  /** Kezelőorvoshoz eszkalált esetek száma. */
  escalated: number;
  optedOut: number;
}

/**
 * Find all patients with a pending OHIP timepoint in its open window
 * and send weekly email reminders. Idempotent — checks ohip_reminder_log
 * so the same patient/episode/timepoint is not emailed more than once per week.
 */
export async function sendOhipReminders(): Promise<ReminderResult> {
  const pool = getDbPool();
  const result: ReminderResult = { sent: 0, skipped: 0, errors: 0, tasksCreated: 0, escalated: 0, optedOut: 0 };
  const envUrl = process.env.NEXT_PUBLIC_BASE_URL || '';
  const baseUrl = envUrl && !envUrl.includes('localhost') ? envUrl : 'https://rehabilitacios-protetika.hu';

  // 1) Get all patients with open episodes + email
  const patientsRes = await pool.query(`
    SELECT
      p.id AS patient_id,
      p.nev,
      p.nem,
      p.email,
      p.kerdoiv_emlekezteto_tiltva AS opted_out
    FROM patients p
    WHERE p.email IS NOT NULL AND btrim(p.email) <> ''
      AND p.halal_datum IS NULL
      AND EXISTS (SELECT 1 FROM patient_episodes pe WHERE pe.patient_id = p.id AND pe.status = 'open')
    ORDER BY p.id
  `);

  if (patientsRes.rows.length === 0) return result;

  // 2) For each patient, determine pending timepoints
  for (const row of patientsRes.rows) {
    try {
      const { patient_id, nev, nem, email } = row;
      // A beteg nem kér kérdőív-emlékeztetőt → se e-mail, se chatüzenet, se portál-feladat,
      // se orvosi eszkaláció; a már nyitott feladatokat lezárjuk.
      if (row.opted_out === true) {
        await closeOpenOhipPatientTasks(patient_id);
        await closeOpenOhipEscalationTasks(patient_id);
        result.optedOut++;
        result.skipped++;
        continue;
      }

      const pending = await getOhipInteractionState(pool, patient_id);
      if (!pending) {
        // Nincs nyitott, kitöltendő időpont → a nyitott in-app feladatot lezárjuk.
        await closeOpenOhipPatientTasks(patient_id);
        result.skipped++;
        continue;
      }

      // In-app feladat + chatüzenet a betegnek — a heti e-mail cooldown-tól
      // FÜGGETLENÜL, hogy a portálon mindig látható maradjon a teendő.
      const { episodeId: episode_id, timepoint: pendingTp } = pending;
      const cardCreated = await publishReminderCard(pool, patient_id, pending);
      const taskCreated = await ensurePatientOhipTask(pool, patient_id, pending);
      if (taskCreated) {
        result.tasksCreated++;
      }

      // Eszkaláció a kezelőorvoshoz, ha a beteg több emlékeztető után sem töltött ki.
      const priorCountRes = await pool.query(
        `SELECT count(*)::int AS c, max(sent_at) > NOW() - INTERVAL '${REMINDER_COOLDOWN_DAYS} days' AS recent
         FROM ohip_reminder_log WHERE patient_id = $1 AND timepoint = $2 AND episode_id = $3`,
        [patient_id, pendingTp, episode_id]
      );
      const priorCount = (priorCountRes.rows[0]?.c as number) ?? 0;
      if (await escalateOhipToKezeloorvos(pool, patient_id, nev, pendingTp, priorCount)) {
        result.escalated++;
      }

      // Check cooldown (already sent in last 7 days?)
      if (priorCountRes.rows[0]?.recent) {
        result.skipped++;
        continue;
      }

      const portalUrl = baseUrl + ohipHref(pending);
      await sendOhipReminderEmail(
        email,
        nev,
        nem,
        pendingTp,
        pending.closesAt ?? null,
        portalUrl,
        {
          patientId: patient_id,
          episodeId: episode_id,
          sentBy: 'system',
        },
        undefined,
      );

      await queueAdminNotification(
        'ohip14_reminder_sent',
        `${nev ?? 'Beteg'} (${email}) — ${pendingTp}`,
        { patientId: patient_id, episodeId: episode_id, timepoint: pendingTp, emailTo: email }
      ).catch(() => {});

      await pool.query(
        `INSERT INTO ohip_reminder_log (patient_id, episode_id, timepoint, email_to)
         VALUES ($1, $2, $3, $4)`,
        [patient_id, episode_id, pendingTp, email]
      );

      if (!cardCreated && priorCount > 0) {
        await recordRepeatReminder(pool, patient_id, pending);
      }
      result.sent++;
    } catch (err) {
      console.error(`[ohip-reminders] Error for patient ${row.patient_id}:`, err);
      result.errors++;
    }
  }

  return result;
}
