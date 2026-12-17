import { getDbPool } from '@/lib/db';
import type { MissingItem } from '@/lib/patient-data-completeness';
import { habitContexts, missingHabits, habitTaskFields, refreshHabitTasks } from '@/lib/portal-habits';
import { insertUserTask } from '@/lib/user-tasks';
import { resolvePatientPortalUserId, resolveTaskCreator } from '@/lib/ohip14-patient-tasks';
import { sendPushNotification } from '@/lib/push-notifications';
import { sendEmail, getBaseUrlForEmail } from '@/lib/email';
import { logger } from '@/lib/logger';

const SELFFILL_TASK_SOURCE = 'patient_selffill';
const REMINDER_COOLDOWN_DAYS = 7;

export interface SelfFillReminderResult {
  patientsWithMissing: number;
  tasksCreated: number;
  tasksClosed: number;
  emailsSent: number;
  skipped: number;
  errors: number;
  /** Leiratkozott (kerdoiv_emlekezteto_tiltva) betegek száma. */
  optedOut: number;
}

export async function sendPatientSelfFillReminders(): Promise<SelfFillReminderResult> {
  const pool = getDbPool();
  const result: SelfFillReminderResult = {
    patientsWithMissing: 0,
    tasksCreated: 0,
    tasksClosed: 0,
    emailsSent: 0,
    skipped: 0,
    errors: 0,
    optedOut: 0,
  };

  // A régi, epizód nélküli feladatot nem rendeljük át utólag egy kezeléshez.
  const retired = await pool.query(
    `UPDATE user_tasks t SET status='cancelled', completed_at=now()
      WHERE t.task_type='missing_data' AND t.assignee_kind='patient'
        AND t.status='open' AND t.metadata->>'source'=$1
        AND NOT EXISTS (
          SELECT 1 FROM patient_episodes e JOIN patients p ON p.id=e.patient_id
          WHERE e.patient_id=t.assignee_patient_id AND e.id::text=t.metadata->>'episodeId'
            AND e.status='open' AND p.halal_datum IS NULL AND p.intake_status IS DISTINCT FROM 'DELETED'
            AND NOT p.kerdoiv_emlekezteto_tiltva
        )`,
    [SELFFILL_TASK_SOURCE],
  );
  result.tasksClosed += retired.rowCount ?? 0;
  const { rows: contexts } = await pool.query<{ patientId: string; episodeId: string; optedOut: boolean }>(
    `SELECT e.patient_id AS "patientId", e.id AS "episodeId", p.kerdoiv_emlekezteto_tiltva AS "optedOut"
       FROM patient_episodes e JOIN patients p ON p.id=e.patient_id
      WHERE e.status='open' AND p.halal_datum IS NULL AND p.intake_status IS DISTINCT FROM 'DELETED'
      ORDER BY e.opened_at DESC, e.id`,
  );
  const optedOut = new Set<string>();
  const patientsWithMissing = new Set<string>();
  const baseUrl = getBaseUrlForEmail();

  for (const context of contexts) {
    const { patientId, episodeId } = context;
    try {
      if (context.optedOut) {
        optedOut.add(patientId);
        continue;
      }
      // A hosszabb küldési sor közben is változhat az epizód és a beteg döntése.
      const [current] = await habitContexts(pool, patientId, episodeId);
      if (!current?.editable || current.optedOut) continue;
      result.tasksClosed += await refreshHabitTasks(pool, current);
      const selfFillMissing = missingHabits(current);
      if (!selfFillMissing.length) continue;
      patientsWithMissing.add(patientId);

      const target = `/patient-portal/profile?habitsEpisode=${episodeId}#health-habits`;
      const created = await ensureSelfFillTask(patientId, episodeId, selfFillMissing);
      if (created) {
        result.tasksCreated += 1;
        await pushSelfFillReminder(patientId, selfFillMissing, target);
      }

      // Heti korlát betegenként, több párhuzamos régi epizód mellett is.
      const emailRes = await pool.query(
        `SELECT p.email, p.nev FROM patients p
          JOIN patient_episodes e ON e.patient_id=p.id
          WHERE p.id=$1 AND e.id=$2 AND e.status='open' AND p.halal_datum IS NULL
            AND p.intake_status IS DISTINCT FROM 'DELETED' AND p.email IS NOT NULL AND btrim(p.email) <> ''
            AND NOT p.kerdoiv_emlekezteto_tiltva
            AND NOT EXISTS (SELECT 1 FROM episode_portal_habits WHERE episode_id=e.id AND version>$3)`,
        [patientId, episodeId, current.version],
      );
      const email: string | undefined = emailRes.rows[0]?.email;
      if (!email) {
        result.skipped += 1;
        continue;
      }
      const recent = await pool.query(
        `SELECT 1 FROM patient_selffill_reminder_log
          WHERE patient_id = $1
            AND sent_at > NOW() - INTERVAL '${REMINDER_COOLDOWN_DAYS} days'
          LIMIT 1`,
        [patientId],
      );
      if (recent.rows.length > 0) {
        result.skipped += 1;
        continue;
      }

      await sendEmail({
        to: email,
        subject: 'Kérjük, egészítse ki egészségi adatait — Maxillofaciális Rehabilitáció',
        html: selfFillEmailHtml(emailRes.rows[0].nev, selfFillMissing, baseUrl + target),
        patientId,
      });
      await pool.query(
        `INSERT INTO patient_selffill_reminder_log (patient_id, email_to, missing_keys)
         VALUES ($1, $2, $3)`,
        [patientId, email, selfFillMissing.map((m) => m.key)],
      );
      result.emailsSent += 1;
    } catch (err) {
      logger.error(`[selffill-reminders] hiba (${patientId}):`, err);
      result.errors += 1;
    }
  }

  result.optedOut = optedOut.size;
  result.patientsWithMissing = patientsWithMissing.size;
  return result;
}

/** Nyitott önkitöltési feladat biztosítása (epizódonként egy). */
async function ensureSelfFillTask(
  patientId: string,
  episodeId: string,
  missing: MissingItem[],
): Promise<boolean> {
  const pool = getDbPool();
  const existing = await pool.query(
    `SELECT 1 FROM user_tasks
      WHERE task_type = 'missing_data'
        AND assignee_kind = 'patient'
        AND assignee_patient_id = $1
        AND status = 'open'
        AND metadata->>'source' = $2 AND metadata->>'episodeId' = $3
      LIMIT 1`,
    [patientId, SELFFILL_TASK_SOURCE, episodeId],
  );
  if (existing.rows.length > 0) return false;

  const creator = await resolveTaskCreator(pool, patientId);
  if (!creator) return false;

  const { missingKeys, description } = habitTaskFields(missing);
  await insertUserTask({
    assigneeKind: 'patient',
    assigneeUserId: null,
    assigneePatientId: patientId,
    patientId,
    taskType: 'missing_data',
    title: 'Egészségi adatok kiegészítése',
    description,
    metadata: { source: SELFFILL_TASK_SOURCE, episodeId, missingKeys },
    createdByUserId: creator,
  });
  return true;
}

/** A beteg önkitöltési feladatainak lezárása, ha már nincs hiány. */
export async function closeOpenSelfFillTasks(patientId: string): Promise<number> {
  const pool = getDbPool();
  const res = await pool.query(
    `UPDATE user_tasks
        SET status = 'done', completed_at = NOW()
      WHERE task_type = 'missing_data'
        AND assignee_kind = 'patient'
        AND assignee_patient_id = $1
        AND status = 'open'
        AND metadata->>'source' = $2`,
    [patientId, SELFFILL_TASK_SOURCE],
  );
  return res.rowCount ?? 0;
}

/** Web Push a betegnek (best-effort). */
async function pushSelfFillReminder(
  patientId: string,
  missing: MissingItem[],
  target: string,
): Promise<void> {
  const pool = getDbPool();
  try {
    const uid = await resolvePatientPortalUserId(pool, patientId);
    if (!uid) return;
    await sendPushNotification(
      uid,
      {
        title: 'Egészségi adatok kiegészítése',
        body: `Kérjük, egészítse ki: ${missing.map((m) => m.label).join(', ')}.`,
        icon: '/icon-192x192.png',
        tag: 'patient-selffill',
        data: { url: target, type: 'reminder' },
      },
      { patientId },
    );
  } catch (err) {
    logger.error(`[selffill-reminders] push hiba (${patientId}):`, err);
  }
}

function selfFillEmailHtml(name: string | null, missing: MissingItem[], portalUrl: string): string {
  const greeting = (name ?? 'Betegünk').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = missing.map((m) => `<li>${m.label}</li>`).join('');
  return `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto;">
      <h2 style="color: #0f766e;">Kedves ${greeting}!</h2>
      <p>A kezelése kapcsán néhány adat még hiányzik, amelyet Ön tud a legpontosabban megadni:</p>
      <ul>${items}</ul>
      <p>Kérjük, egészítse ki a betegportálon — csak néhány percet vesz igénybe:</p>
      <p style="margin: 24px 0;">
        <a href="${portalUrl}" style="background: #0f766e; color: #fff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">
          Adataim kiegészítése
        </a>
      </p>
      <p style="color: #6b7280; font-size: 13px;">
        Ezek az adatok a kezelés eredményességének értékeléséhez szükségesek. Köszönjük a segítségét!
      </p>
    </div>
  `;
}
