import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { apiHandler } from '@/lib/api/route-handler';
import { listOpenTasksForPatient, type UserTaskRow } from '@/lib/user-tasks';
import { listOhipContexts, pendingOhipTimepoint } from '@/lib/ohip14-stage';
import { habitContexts, missingHabits, habitTaskFields } from '@/lib/portal-habits';
import { clinicDateKey } from '@/lib/datetime';
import { ohip14TimepointOptions } from '@/lib/types';
import {
  buildPortalTreatmentPlanSummary,
  treatmentPlanHasAnyRows,
  type PortalTreatmentPlanSummary,
} from '@/lib/patient-portal-treatment-plan';

export const dynamic = 'force-dynamic';

function taskHref(task: UserTaskRow): string {
  if (task.taskType === 'document_upload' && task.sourceMessageId) {
    return `/patient-portal/tasks#document-${task.id}`;
  }
  if (task.taskType === 'missing_data' && task.metadata?.source === 'patient_selffill') {
    return `/patient-portal/profile?habitsEpisode=${task.metadata.episodeId}#health-habits`;
  }
  if (task.taskType === 'manual' && task.metadata?.source === 'consent_nudge') {
    return '/patient-portal/profile#consent';
  }
  return '/patient-portal/documents';
}

export const GET = apiHandler(async (req) => {
  const patientId = await verifyPatientPortalSession(req);
  if (!patientId) {
    return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  }

  const pool = getDbPool();

  const [dbTasks, ttResult, tervResult] = await Promise.all([
    listOpenTasksForPatient(patientId),
    pool.query<{ code: string; label_hu: string }>(`SELECT code, label_hu FROM treatment_types`),
    pool.query<{
      kezelesi_terv_felso: unknown;
      kezelesi_terv_also: unknown;
      kezelesi_terv_arcot_erinto: unknown;
    }>(
      `SELECT kezelesi_terv_felso, kezelesi_terv_also, kezelesi_terv_arcot_erinto
       FROM patient_treatment_plans WHERE patient_id = $1`,
      [patientId]
    ),
  ]);

  const codeToLabel = new Map(
    (ttResult.rows ?? []).map((r) => [r.code, r.label_hu] as const)
  );
  const tervRow = tervResult.rows?.[0];
  const treatmentPlan: PortalTreatmentPlanSummary = buildPortalTreatmentPlanSummary(
    tervRow?.kezelesi_terv_felso ?? [],
    tervRow?.kezelesi_terv_also ?? [],
    tervRow?.kezelesi_terv_arcot_erinto ?? [],
    codeToLabel
  );

  // A generic or stale prompt must never lead to a different episode.
  const selfFill = (task: UserTaskRow) => task.taskType === 'missing_data' && task.metadata?.source === 'patient_selffill';
  const habits = dbTasks.some(selfFill) ? await habitContexts(pool, patientId) : [];
  const visibleTasks = dbTasks.flatMap(task => {
    if (!selfFill(task)) return [task];
    const episode = habits.find(e => e.episodeId === task.metadata.episodeId);
    if (!episode) return [];
    const missing = missingHabits(episode);
    if (!missing.length) return [];
    const { missingKeys, description } = habitTaskFields(missing);
    return [{ ...task, description, metadata: { ...task.metadata, missingKeys } }];
  });

  // A reminder can outlive its window. Derive one task per pending episode.
  const items: Array<Record<string, unknown>> = visibleTasks
    .filter(task => task.taskType !== 'ohip14')
    .map(task => ({
      kind: 'task',
      id: task.id,
      taskType: task.taskType,
      title: task.title,
      description: task.description,
      metadata: task.metadata,
      sourceMessageId: task.sourceMessageId,
      createdAt: task.createdAt,
      href: taskHref(task),
    }));

  let ohipStatusKnown = true;
  try {
    for (const ctx of await listOhipContexts(pool, patientId)) {
      if (ctx.reminderOptOut) continue;
      const { episodeId, deliveryDate, openedOn } = ctx;
      const tp = pendingOhipTimepoint(ctx);
      const pending = ohip14TimepointOptions.find(option => option.value === tp);
      if (episodeId && pending) {
        const date = deliveryDate ? `Átadás ${clinicDateKey(deliveryDate)}` : `Kezelés kezdete ${openedOn}`;
        const params = new URLSearchParams({ episodeId, timepoint: pending.value });
        items.unshift({
          kind: 'virtual_ohip',
          id: `virtual:ohip14:${episodeId}:${tp}`,
          taskType: 'ohip14',
          title: 'OHIP-14 kérdőív kitöltése',
          description: `${date} · ${pending.label} – ${pending.description}`,
          href: `/patient-portal/ohip14?${params}`,
          createdAt: new Date().toISOString(),
        });
      }
    }
  } catch {
    ohipStatusKnown = false;
    const reminder = dbTasks.find(task => task.taskType === 'ohip14');
    if (reminder) {
      items.unshift({
        kind: 'task',
        id: reminder.id,
        taskType: 'ohip14',
        title: 'OHIP-14 kérdőív megnyitása',
        href: '/patient-portal/ohip14',
        createdAt: reminder.createdAt,
      });
    }
  }

  return NextResponse.json({
    success: true,
    items,
    ohipStatusKnown,
    treatmentPlan,
    treatmentPlanHasRows: treatmentPlanHasAnyRows(treatmentPlan),
  });
});
