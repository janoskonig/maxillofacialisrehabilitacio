import { getDbPool } from '@/lib/db';
import { sendOhipReminderEmail } from '@/lib/email';
import { queueAdminNotification } from '@/lib/email/admin-notification-queue';
import { getOhipPatientContext, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { getTimepointAvailability } from '@/lib/ohip14-timepoint-stage';
import {
  ensurePatientOhipTask,
  pushPatientOhipReminder,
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
  /** Leiratkozott (kerdoiv_emlekezteto_tiltva) betegek száma — nekik semmi nem megy. */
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

  // 1) Both active cases and clinically closed episodes with follow-up are eligible.
  const patientsRes = await pool.query(`
    SELECT
      p.id AS patient_id,
      p.nev,
      p.nem,
      p.email,
      p.kerdoiv_emlekezteto_tiltva AS opted_out,
      pe.id AS episode_id
    FROM patients p
    JOIN patient_episodes pe ON pe.patient_id = p.id
    LEFT JOIN ohip14_episode_anchors a ON a.episode_id=pe.id
    WHERE p.email IS NOT NULL AND p.email != ''
      AND p.halal_datum IS NULL
      AND (pe.status='open' OR a.episode_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM user_tasks t WHERE t.patient_id=p.id AND t.status='open'
        AND t.metadata->>'episodeId'=pe.id::text AND t.metadata->>'source' IN ('ohip14_reminder','ohip_escalation')
      ))
    ORDER BY p.id
  `);

  if (patientsRes.rows.length === 0) return result;

  // 2) For each patient, determine pending timepoints
  const optedOut = new Set<string>();
  for (const row of patientsRes.rows) {
    try {
      const { patient_id, nev, nem, email, episode_id } = row;

      // A beteg nem kér kérdőív-emlékeztetőt → se e-mail, se push/portál-feladat,
      // se orvosi eszkaláció; a már nyitott feladatokat lezárjuk.
      if (row.opted_out === true) {
        if (optedOut.has(patient_id)) continue;
        optedOut.add(patient_id);
        await closeOpenOhipPatientTasks(patient_id);
        await closeOpenOhipEscalationTasks(patient_id);
        result.optedOut++;
        result.skipped++;
        continue;
      }

      const ctx = await getOhipPatientContext(pool, patient_id, episode_id);
      const now = new Date();
      const pendingTp = ctx.reminderOptOut ? null : pendingOhipTimepoint(ctx, now);
      await closeOpenOhipPatientTasks(patient_id, episode_id, pendingTp ?? undefined);
      await closeOpenOhipEscalationTasks(patient_id, episode_id, pendingTp ?? undefined);
      if (!pendingTp) {
        result.skipped++;
        continue;
      }
      const pendingAvail = getTimepointAvailability(pendingTp, ctx.stageCode, ctx.deliveryDate, now, ctx);

      // In-app feladat + Web Push a betegnek — a heti e-mail cooldown-tól
      // FÜGGETLENÜL, hogy a portálon mindig látható maradjon a teendő.
      const taskCreated = await ensurePatientOhipTask(pool, patient_id, pendingTp, episode_id);
      if (taskCreated) {
        result.tasksCreated++;
        await pushPatientOhipReminder(pool, patient_id, pendingTp, episode_id);
      }

      // Eszkaláció a kezelőorvoshoz, ha a beteg több emlékeztető után sem töltött ki.
      const priorCountRes = await pool.query(
        `SELECT count(*)::int AS c FROM ohip_reminder_log WHERE patient_id = $1 AND timepoint = $2 AND episode_id = $3`,
        [patient_id, pendingTp, episode_id]
      );
      const priorCount = (priorCountRes.rows[0]?.c as number) ?? 0;
      if (await escalateOhipToKezeloorvos(pool, patient_id, nev, pendingTp, episode_id, priorCount)) {
        result.escalated++;
      }

      // Check cooldown (already sent in last 7 days?)
      const recentRes = await pool.query(
        `SELECT 1 FROM ohip_reminder_log
         WHERE patient_id = $1 AND timepoint = $2 AND episode_id = $3
           AND sent_at > NOW() - INTERVAL '${REMINDER_COOLDOWN_DAYS} days'
         LIMIT 1`,
        [patient_id, pendingTp, episode_id]
      );
      if (recentRes.rows.length > 0) {
        result.skipped++;
        continue;
      }

      const portalUrl = `${baseUrl}/patient-portal/ohip14?episodeId=${episode_id}&timepoint=${pendingTp}`;
      await sendOhipReminderEmail(
        email,
        nev,
        nem,
        pendingTp,
        pendingAvail.closesAt ?? null,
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

      result.sent++;
    } catch (err) {
      console.error(`[ohip-reminders] Error for patient ${row.patient_id}:`, err);
      result.errors++;
    }
  }

  return result;
}
