import type { PoolClient } from 'pg';
import { closePatientInteraction } from '@/lib/messaging/patient-interactions';
import { probeColumnExists } from '@/lib/schema-probe';
import type { OhipInteractionState } from '@/lib/ohip14-stage';
import { completeReminderCard } from '@/lib/patient-reminder-chat';
import { getDbPool } from '@/lib/db';
import { insertUserTask } from '@/lib/user-tasks';
import { logger } from '@/lib/logger';
import type { OHIP14Timepoint } from '@/lib/types';

/**
 * OHIP-14 beteg-oldali, többcsatornás nudge segédfüggvényei.
 *
 * Az e-mailes emlékeztetők mellé:
 *  - in-app feladat a betegnek (a `/patient-portal/tasks` listában látszik),
 *  - emlékeztető a beteg és az orvos közös beszélgetésében,
 *  - eszkaláció a kezelőorvoshoz, ha a beteg több emlékeztető után sem tölt ki.
 *
 * A feladat kitöltéskor automatikusan lezárul (`completeOhipPatientTask`).
 */

type Pool = ReturnType<typeof getDbPool>;

const OHIP_TASK_SOURCE = 'ohip14_reminder';
/** Ennyi (heti) emlékeztető után a kezelőorvost is bevonjuk a beteg ösztönzésébe. */
export const OHIP_ESCALATION_AFTER = 3;

/** An entry on a historic episode must not close a newer request. */
export async function completeOhipPatientTask(
  patientId: string,
  episodeId: string,
  timepoint: OHIP14Timepoint,
  byPatient: boolean,
): Promise<void> {
  const pool = getDbPool();
  await Promise.all([
    completeReminderCard(pool, patientId, { episodeId, timepoint }, byPatient),
    pool.query(
      `UPDATE user_tasks
          SET status = 'done', completed_at = NOW()
        WHERE task_type = 'ohip14' AND status = 'open'
          AND assignee_kind = 'patient' AND assignee_patient_id = $1
          AND metadata->>'episodeId' = $2 AND metadata->>'timepoint' = $3`,
      [patientId, episodeId, timepoint],
    ).catch(error => logger.error('[ohip-tasks] feladat-zárás hiba', error)),
  ]);
}

/** Az epizód vagy az időablak lezárásakor az összes korábbi kérés lejár. */
export async function closeOpenOhipPatientTasks(
  patientId: string,
  pool: Pool | PoolClient = getDbPool(),
): Promise<number> {
  const res = await pool.query(
    `UPDATE user_tasks
        SET status = 'done', completed_at = NOW()
      WHERE task_type = 'ohip14'
        AND assignee_kind = 'patient'
        AND assignee_patient_id = $1
        AND status = 'open'`,
    [patientId],
  );
  return res.rowCount ?? 0;
}

/**
 * Called under the episode-opening transaction's patient lock. All pre-existing
 * OHIP tasks are from earlier episodes. The new one has no requests yet.
 */
export async function closePreviousOhipEpisode(
  client: PoolClient,
  patientId: string,
  newEpisodeId: string,
): Promise<void> {
  await closeOpenOhipPatientTasks(patientId, client);
  await closeOpenOhipEscalationTasks(patientId, client);

  if (!await probeColumnExists(client, 'messages', 'interaction_key')) return;
  const previous = await client.query<{ interaction_key: string }>(
    `SELECT interaction_key FROM messages
      WHERE patient_id = $1 AND interaction_key IS NOT NULL
        AND interaction->>'kind' = 'ohip' AND interaction->>'status' = 'pending'
        AND interaction->>'episodeId' IS DISTINCT FROM $2`,
    [patientId, newEpisodeId],
  );
  for (const { interaction_key } of previous.rows) {
    await closePatientInteraction(client, { patientId, key: interaction_key, status: 'closed' });
  }
}

/**
 * Nyitott kezelőorvosi OHIP-eszkalációs feladatok lezárása — új epizód
 * indításakor hívandó: az előző epizód kérdőív-utánkövetése okafogyott.
 */
export async function closeOpenOhipEscalationTasks(
  patientId: string,
  pool: Pool | PoolClient = getDbPool(),
): Promise<number> {
  const res = await pool.query(
    `UPDATE user_tasks
        SET status = 'done', completed_at = NOW()
      WHERE task_type = 'missing_data'
        AND patient_id = $1
        AND status = 'open'
        AND metadata->>'source' = 'ohip_escalation'`,
    [patientId],
  );
  return res.rowCount ?? 0;
}

/**
 * Egy érvényes `created_by_user_id` a beteg-feladathoz (a kapcsolat NOT NULL):
 * a felelős kezelőorvos, vagy ha nincs, az első admin.
 */
export async function resolveTaskCreator(pool: Pool, patientId: string): Promise<string | null> {
  const k = await pool.query(`SELECT kezeleoorvos_user_id FROM patients WHERE id = $1`, [patientId]);
  const kid = k.rows[0]?.kezeleoorvos_user_id as string | null | undefined;
  if (kid) return kid;
  const a = await pool.query(
    `SELECT id FROM users WHERE role = 'admin' AND active IS NOT FALSE ORDER BY created_at ASC LIMIT 1`,
  );
  return a.rows[0]?.id ?? null;
}

/**
 * Nyitott OHIP beteg-feladat biztosítása (idempotens: betegenként egy nyitott).
 * Visszatérés: true, ha most jött létre.
 */
export async function ensurePatientOhipTask(
  pool: Pool,
  patientId: string,
  pending: OhipInteractionState,
): Promise<boolean> {
  const { episodeId, timepoint } = pending;
  const creator = await resolveTaskCreator(pool, patientId);
  if (!creator) return false;

  // Serialize concurrent cron/manual runs for this patient.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM patients WHERE id = $1 FOR UPDATE', [patientId]);
    await client.query(
      `UPDATE user_tasks SET status = 'done', completed_at = NOW()
        WHERE task_type = 'ohip14' AND status = 'open'
          AND assignee_kind = 'patient' AND assignee_patient_id = $1
          AND (metadata->>'episodeId' IS DISTINCT FROM $2 OR metadata->>'timepoint' IS DISTINCT FROM $3)`,
      [patientId, episodeId, timepoint],
    );
    const inserted = await client.query(
      `INSERT INTO user_tasks
        (assignee_kind, assignee_patient_id, patient_id, task_type, status, title, description, metadata, created_by_user_id)
       SELECT 'patient', $1, $1, 'ohip14', 'open', $2, $3, $4::jsonb, $5
        WHERE NOT EXISTS (
          SELECT 1 FROM user_tasks WHERE task_type = 'ohip14' AND status = 'open'
            AND assignee_kind = 'patient' AND assignee_patient_id = $1
        )`,
      [
        patientId,
        `OHIP-14 kérdőív kitöltése (${timepoint})`,
        'Kérjük, töltse ki az életminőség-kérdőívet a betegportálon.',
        JSON.stringify({ source: OHIP_TASK_SOURCE, timepoint, episodeId }),
        creator,
      ],
    );
    await client.query('COMMIT');
    return inserted.rowCount === 1;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Eszkaláció a kezelőorvoshoz, ha a beteg `OHIP_ESCALATION_AFTER`+ emlékeztető
 * után sem töltött ki. A felelős kezelőorvos kap egy `missing_data` feladatot,
 * hogy személyesen ösztönözze a beteget. Idempotens (egy nyitott eszkalációs
 * feladat per beteg+orvos). Visszatérés: true, ha most jött létre.
 */
export async function escalateOhipToKezeloorvos(
  pool: Pool,
  patientId: string,
  patientName: string | null,
  timepoint: OHIP14Timepoint,
  priorReminderCount: number,
): Promise<boolean> {
  if (priorReminderCount < OHIP_ESCALATION_AFTER) return false;

  const k = await pool.query(
    `SELECT u.id, COALESCE(u.doktor_neve, u.email) AS name
       FROM patients p
       JOIN users u ON u.id = p.kezeleoorvos_user_id AND u.active IS NOT FALSE
      WHERE p.id = $1
      LIMIT 1`,
    [patientId],
  );
  const doc = k.rows[0];
  if (!doc) return false;

  const existing = await pool.query(
    `SELECT 1 FROM user_tasks
      WHERE task_type = 'missing_data'
        AND status = 'open'
        AND patient_id = $1
        AND assignee_user_id = $2
        AND metadata->>'source' = 'ohip_escalation'
      LIMIT 1`,
    [patientId, doc.id],
  );
  if (existing.rows.length > 0) return false;

  const label = patientName?.trim() || 'beteg';
  await insertUserTask({
    assigneeKind: 'staff',
    assigneeUserId: doc.id,
    assigneePatientId: null,
    patientId,
    taskType: 'missing_data',
    title: `Beteg személyes megkérése – OHIP-14 (${timepoint}) – ${label}`,
    description: `A beteg ${priorReminderCount} emlékeztető után sem töltötte ki a(z) ${timepoint} OHIP-14 kérdőívet. Kérjük, személyesen ösztönözze a kitöltésre.`,
    metadata: { source: 'ohip_escalation', timepoint },
    createdByUserId: doc.id,
  });
  return true;
}
