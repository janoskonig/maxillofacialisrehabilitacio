import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { verifyPatientPortalSession } from '@/lib/patient-portal-server';
import { apiHandler } from '@/lib/api/route-handler';
import { listOpenTasksForPatient } from '@/lib/user-tasks';
import { getQuestionnaireReminderOptOut } from '@/lib/questionnaire-reminder-optout';
import { getOhipInteractionState } from '@/lib/ohip14-stage';
import { ohipHref, publishReminderCard, reminderKey } from '@/lib/patient-reminder-chat';
import { ohip14TimepointOptions } from '@/lib/types';
import {
  buildPortalTreatmentPlanSummary,
  treatmentPlanHasAnyRows,
  type PortalTreatmentPlanSummary,
} from '@/lib/patient-portal-treatment-plan';

export const dynamic = 'force-dynamic';

export const GET = apiHandler(async (req) => {
  const patientId = await verifyPatientPortalSession(req);
  if (!patientId) {
    return NextResponse.json({ error: 'Bejelentkezés szükséges' }, { status: 401 });
  }

  const pool = getDbPool();

  const [dbTasks, ttResult, tervResult, preference] = await Promise.all([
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
    getQuestionnaireReminderOptOut(pool, patientId),
  ]);
  const remindersEnabled = preference?.optedOut === false;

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

  const items: Array<Record<string, unknown>> = [];
  const profileTasks = new Set<string>();
  for (const t of dbTasks) {
    // OHIP can also exist as a virtual task. Resolve it once, against current state, below.
    if (t.taskType === 'ohip14') continue;
    const source = t.metadata.source;
    if (!remindersEnabled && source === 'patient_selffill') continue;
    const isProfileTask = source === 'patient_selffill' || source === 'consent_nudge';
    if (isProfileTask) {
      if (profileTasks.has(source)) continue;
      profileTasks.add(source);
    }
    items.push({
      kind: 'task',
      id: t.id,
      taskType: t.taskType,
      title: t.title,
      description: t.description,
      metadata: t.metadata,
      sourceMessageId: t.sourceMessageId,
      createdAt: t.createdAt,
      href: isProfileTask ? '/patient-portal/profile' : '/patient-portal/documents',
    });
  }

  try {
    const pending = remindersEnabled ? await getOhipInteractionState(pool, patientId) : null;
    if (pending) {
      const actual = dbTasks.find(t => t.taskType === 'ohip14'
        && t.metadata.episodeId === pending.episodeId && t.metadata.timepoint === pending.timepoint);
      const option = ohip14TimepointOptions.find(t => t.value === pending.timepoint);
      items.unshift({
        kind: actual ? 'task' : 'virtual_ohip',
        id: actual?.id ?? `virtual:${reminderKey(pending)}`,
        taskType: 'ohip14',
        title: 'OHIP-14 kérdőív kitöltése',
        description: option && `${option.label} – ${option.description}`,
        href: ohipHref(pending),
        createdAt: actual?.createdAt ?? new Date().toISOString(),
      });
      await publishReminderCard(pool, patientId, pending);
    }
  } catch {
    // OHIP blokk opcionális
  }

  return NextResponse.json({
    success: true,
    items,
    treatmentPlan,
    treatmentPlanHasRows: treatmentPlanHasAnyRows(treatmentPlan),
  });
});
