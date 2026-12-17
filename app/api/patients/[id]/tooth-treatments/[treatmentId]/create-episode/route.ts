import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { logActivity } from '@/lib/activity';
import { logger } from '@/lib/logger';
import { pathwayTemplatesFromCarePathwayRow } from '@/lib/pathway-work-phases-for-episode';
import { insertWorkPhaseAudit } from '@/lib/work-phase-audit';
import {
  createEpisodeVisit,
  createEpisodeVisitsBatch,
  hasEpisodeVisitsTable,
} from '@/lib/episode-visits';

export const dynamic = 'force-dynamic';

import { EPISODE_REASON_VALUES } from '@/lib/patient-episode-create';

/**
 * POST /api/patients/:id/tooth-treatments/:treatmentId/create-episode
 *
 * Links a pending tooth treatment to an episode:
 *  - If the patient already has an open episode, the treatment is linked to it.
 *  - If no open episode exists, a new one is created.
 * Optionally auto-assigns the default pathway from the tooth treatment catalog.
 */
export const POST = roleHandler(['admin', 'beutalo_orvos', 'fogpótlástanász'], async (req, { auth, params }) => {
  const pool = getDbPool();
  const patientId = params.id;
  const treatmentId = params.treatmentId;

  const body = await req.json().catch(() => ({}));
  const reason = (body.reason as string) || null;
  if (reason && !(EPISODE_REASON_VALUES as readonly string[]).includes(reason)) {
    return NextResponse.json({ error: 'A megadott betegcsoport nem érvényes.' }, { status: 400 });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const patientResult = await client.query(
      'SELECT id, halal_datum FROM patients WHERE id = $1 FOR UPDATE',
      [patientId],
    );
    if (patientResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Beteg nem található' }, { status: 404 });
    }
    if (patientResult.rows[0].halal_datum) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        {
          error: 'Elhunyt beteghez nem nyitható új ellátási epizód.',
          code: 'DECEASED_PATIENT_EPISODE_FORBIDDEN',
        },
        { status: 409 },
      );
    }

    const ttResult = await client.query(
      `SELECT tt.id, tt.tooth_number, tt.treatment_code, tt.status, tt.episode_id,
              tc.label_hu, tc.default_care_pathway_id
       FROM tooth_treatments tt
       JOIN tooth_treatment_catalog tc ON tt.treatment_code = tc.code
       WHERE tt.id = $1 AND tt.patient_id = $2
       FOR UPDATE`,
      [treatmentId, patientId]
    );

    if (ttResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Fog-kezelési igény nem található' }, { status: 404 });
    }

    const tt = ttResult.rows[0];
    if (tt.status !== 'pending') {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Csak pending státuszú kezelési igényhez hozható létre epizód' },
        { status: 409 }
      );
    }

    // Check for existing open episode
    const existingEpisode = await client.query(
      `SELECT id, chief_complaint FROM patient_episodes WHERE patient_id = $1 AND status = 'open' FOR UPDATE`,
      [patientId]
    );

    let episodeId: string;
    let linkedToExisting = false;

    if (body.episodeId || existingEpisode.rows.length > 1) {
      const chosen = existingEpisode.rows.find(row=>row.id === body.episodeId);
      if (!chosen) {
        await client.query('ROLLBACK');
        return NextResponse.json({error:'Válaszd ki az aktív epizódot.'}, { status:409 });
      }
      episodeId = chosen.id;
      linkedToExisting = true;
    } else if (existingEpisode.rows.length > 0) {
      // Link to existing active episode
      episodeId = existingEpisode.rows[0].id;
      linkedToExisting = true;
    } else {
      // No active episode — create a new one
      const chiefComplaint = null;
      const insertResult = await client.query(
        `INSERT INTO patient_episodes (
          patient_id, reason, chief_complaint, status, opened_at, created_by
        ) VALUES ($1, $2, $3, 'open', CURRENT_TIMESTAMP, $4)
        RETURNING id`,
        [patientId, reason, chiefComplaint, auth.email]
      );
      episodeId = insertResult.rows[0]?.id;
      if (!episodeId) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Epizód létrehozása sikertelen' }, { status: 500 });
      }

      const stageEventsExists = await client.query(
        `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'stage_events'`
      );
      if (stageEventsExists.rows.length > 0) {
        await client.query(
          `INSERT INTO stage_events (patient_id, episode_id, stage_code, at, created_by)
           VALUES ($1, $2, 'STAGE_0', CURRENT_TIMESTAMP, $3)`,
          [patientId, episodeId, auth.email]
        );
      }
    }

    // Auto-assign pathway if the tooth treatment type has a default and it's not already on the episode
    let pathwayAssigned = false;
    if (tt.default_care_pathway_id) {
      const pathwayCheck = await client.query(
        'SELECT id, name, work_phases_json, steps_json FROM care_pathways WHERE id = $1',
        [tt.default_care_pathway_id]
      );
      if (pathwayCheck.rows.length > 0) {
        const epPwExists = await client.query(
          `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'episode_pathways'`
        );
        if (epPwExists.rows.length > 0) {
          // Only add if not already assigned to this episode
          const alreadyAssigned = await client.query(
            `SELECT 1 FROM episode_pathways WHERE episode_id = $1 AND care_pathway_id = $2`,
            [episodeId, tt.default_care_pathway_id]
          );
          if (alreadyAssigned.rows.length === 0) {
            const ordRow = await client.query(
              `SELECT COALESCE(MAX(ordinal), -1) + 1 as next_ord FROM episode_pathways WHERE episode_id = $1`,
              [episodeId]
            );
            const ordinal = ordRow.rows[0].next_ord;
            await client.query(
              `INSERT INTO episode_pathways (episode_id, care_pathway_id, ordinal) VALUES ($1, $2, $3)`,
              [episodeId, tt.default_care_pathway_id, ordinal]
            );

            if (ordinal === 0) {
              await client.query(
                `UPDATE patient_episodes SET care_pathway_id = $1 WHERE id = $2 AND care_pathway_id IS NULL`,
                [tt.default_care_pathway_id, episodeId]
              );
            }

            const phases = pathwayTemplatesFromCarePathwayRow(pathwayCheck.rows[0]) ?? [];
            if (phases.length > 0) {
              const ewpExists = await client.query(
                `SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'episode_work_phases'`
              );
              if (ewpExists.rows.length > 0) {
                const maxSeqRow = await client.query(
                  `SELECT COALESCE(MAX(seq), -1) as max_seq FROM episode_work_phases WHERE episode_id = $1`,
                  [episodeId]
                );
                const nextSeq: number = (maxSeqRow.rows[0].max_seq ?? -1) + 1;
                const pathwayName: string | null = pathwayCheck.rows[0]?.name ?? null;
                // WP-4.1a invariáns: minden új fázis vizitbe születik —
                // fázisonként külön (egyfős) vizit. A tábla-probe a route
                // meglévő information_schema-mintáját követi.
                const hasVisits = await hasEpisodeVisitsTable(client);
                const visitIds: Array<string | null> = hasVisits
                  ? await createEpisodeVisitsBatch(
                      client,
                      episodeId,
                      phases.map((p) => ({ daysOffset: p.default_days_offset ?? 0 }))
                    )
                  : phases.map(() => null);
                for (let i = 0; i < phases.length; i++) {
                  const p = phases[i];
                  const insertedPhase = await client.query(
                    `INSERT INTO episode_work_phases (episode_id, work_phase_code, pathway_order_index, seq, pool, duration_minutes, default_days_offset, status${hasVisits ? ', visit_id' : ''})
                     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending'${hasVisits ? ', $8' : ''})
                     RETURNING id`,
                    hasVisits
                      ? [
                          episodeId,
                          p.work_phase_code,
                          i,
                          nextSeq + i,
                          p.pool || 'work',
                          p.duration_minutes ?? 30,
                          p.default_days_offset ?? 0,
                          visitIds[i],
                        ]
                      : [
                          episodeId,
                          p.work_phase_code,
                          i,
                          nextSeq + i,
                          p.pool || 'work',
                          p.duration_minutes ?? 30,
                          p.default_days_offset ?? 0,
                        ]
                  );
                  // WP-2.1 (review minor): a default sablon fázisai itt is
                  // fázisonkénti template_apply audit sort kapnak, a route
                  // tranzakcióján belül.
                  await insertWorkPhaseAudit(client, {
                    episodeWorkPhaseId: insertedPhase.rows[0].id,
                    episodeId,
                    oldStatus: null,
                    newStatus: 'pending',
                    changedBy: auth.email ?? auth.userId ?? 'unknown',
                    changeType: 'template_apply',
                    reason: `Sablon alkalmazása: ${pathwayName ?? tt.default_care_pathway_id}`,
                  });
                }
              }
            }
            pathwayAssigned = true;
          }
        }
      }
    }

    // Link tooth treatment to episode
    await client.query(
      `UPDATE tooth_treatments SET episode_id = $1, status = 'episode_linked' WHERE id = $2`,
      [episodeId, treatmentId]
    );

    const alreadyPhase = await client.query(
      `SELECT 1 FROM episode_work_phases WHERE episode_id = $1 AND tooth_treatment_id = $2`,
      [episodeId, treatmentId]
    );
    if (alreadyPhase.rows.length === 0) {
      const stepSeqRow = await client.query(
        `SELECT COALESCE(MAX(seq), -1) + 1 AS next_seq,
                COALESCE(MAX(pathway_order_index), -1) + 1 AS next_idx
         FROM episode_work_phases WHERE episode_id = $1`,
        [episodeId]
      );
      const nextSeq: number = stepSeqRow.rows[0].next_seq;
      const nextIdx: number = stepSeqRow.rows[0].next_idx;
      const workPhaseCode = `tooth_${tt.treatment_code}`;
      const customLabel = `${tt.label_hu} – ${tt.tooth_number}`;

      // WP-4.1a invariáns: a fog-fázis is vizitbe születik (egyfős vizit).
      const hasVisitsForTooth = await hasEpisodeVisitsTable(client);
      let toothVisitId: string | null = null;
      if (hasVisitsForTooth) {
        const visit = await createEpisodeVisit(client, { episodeId, daysOffset: 7 });
        toothVisitId = visit.id;
      }

      const insertedTooth = await client.query(
        `INSERT INTO episode_work_phases
           (episode_id, work_phase_code, pathway_order_index, pool, duration_minutes, default_days_offset, seq, tooth_treatment_id, custom_label, status${hasVisitsForTooth ? ', visit_id' : ''})
         VALUES ($1, $2, $3, 'work', 30, 7, $4, $5, $6, 'pending'${hasVisitsForTooth ? ', $7' : ''})
         RETURNING id`,
        hasVisitsForTooth
          ? [episodeId, workPhaseCode, nextIdx, nextSeq, treatmentId, customLabel, toothVisitId]
          : [episodeId, workPhaseCode, nextIdx, nextSeq, treatmentId, customLabel]
      );
      // WP-2.1 (review minor): a fog-fázis létrehozása is naplózódik —
      // change_type 'create', a from-tooth-treatment route mintájára.
      await insertWorkPhaseAudit(client, {
        episodeWorkPhaseId: insertedTooth.rows[0].id,
        episodeId,
        oldStatus: null,
        newStatus: 'pending',
        changedBy: auth.email ?? auth.userId ?? 'unknown',
        changeType: 'create',
        reason: `Fogkezelésből hozzáadva: ${customLabel}`,
      });
    }

    await client.query('COMMIT');

    await logActivity(
      req,
      auth.email,
      linkedToExisting ? 'tooth_treatment_episode_linked' : 'tooth_treatment_episode_created',
      JSON.stringify({
        patientId,
        treatmentId,
        episodeId,
        toothNumber: tt.tooth_number,
        treatmentCode: tt.treatment_code,
        pathwayAssigned,
        linkedToExisting,
      })
    );

    return NextResponse.json(
      {
        episodeId,
        pathwayAssigned,
        treatmentId,
        linkedToExisting,
      },
      { status: linkedToExisting ? 200 : 201 }
    );
  } catch (txError) {
    await client.query('ROLLBACK');
    throw txError;
  } finally {
    client.release();
  }
});
