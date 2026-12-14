import type { PoolClient } from 'pg';
import type { ToothEvent } from './model';

type Stamp = Date | string;
type Treatment = {
  id: string; tooth: number; labelHu: string | null; notes: string | null;
  status: string; created: Stamp; completed: Stamp | null;
};
type Phase = {
  id: string; teeth: string[]; tooth: number | null; labelHu: string | null;
  status: string; created: Stamp | null; completed: Stamp | null;
  appointment: string | null; outcome: string | null; approval: string | null;
  attempt: number | null; reason: string | null; notes: string | null; direct: boolean;
  start: Stamp | null; previous: Stamp | null; precision: 'day' | 'exact' | null;
  occurredOn: string | null; occurredAt: Stamp | null; recorded: Stamp | null;
};

const clinicalDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Budapest' });
const previousTime = new Intl.DateTimeFormat('hu-HU', {
  timeZone: 'Europe/Budapest', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const iso = (value: Stamp) => new Date(value).toISOString();
const day = (value: Stamp) => clinicalDay.format(new Date(value));
function fdi(values: (number | string | null)[]) {
  return Array.from(new Set(values.filter(n => /^[1-4][1-8]$/.test(String(n))).map(Number))).sort((a, b) => a - b);
}

const outcomes: Record<string, string> = {
  completed: 'Megtörtént vizit', unsuccessful: 'Sikertelen próba', no_show: 'A beteg nem jelent meg',
  cancelled_by_doctor: 'Az orvos által lemondott időpont', cancelled_by_patient: 'A beteg által lemondott időpont',
};

function visitEvent(row: Phase, tooth: number, labels: Set<string>, includeNotes: boolean): ToothEvent | null {
  // Day-only retrospective entries have a technical midnight slot, never a clinical clock time.
  const instant = row.precision === 'day' ? null : row.occurredAt ?? row.start;
  const visitDay = row.occurredOn || (instant && day(instant));
  if (!visitDay) return null;
  const moved = instant && row.previous && iso(row.previous) !== iso(instant);
  const title = row.outcome ? outcomes[row.outcome] ?? 'Vizit'
    : row.approval === 'pending' ? 'Jóváhagyásra váró időpont'
    : row.approval === 'rejected' ? 'Elutasított időpont'
    : moved ? 'Áthelyezett időpont' : 'Foglalt időpont';
  const detail = Array.from(labels);
  if (row.attempt && (row.attempt > 1 || row.outcome === 'unsuccessful')) detail.push(row.attempt + '. próba');
  if (moved && row.previous) detail.push('Korábban ' + previousTime.format(new Date(row.previous)));
  const notes = new Set<string>();
  if (includeNotes) {
    if (row.outcome === 'unsuccessful' && row.reason?.trim()) notes.add(row.reason.trim());
    if (row.notes?.trim() && (row.outcome === 'completed' || row.outcome === 'unsuccessful')) notes.add(row.notes.trim());
  }
  return {
    id: 'appointment:' + row.appointment + ':' + tooth, kind: 'visit', teeth: [tooth], title,
    day: visitDay, at: instant ? iso(instant) : undefined,
    detail: detail.join(' · '), note: Array.from(notes).join('\n') || undefined,
    source: row.precision ? 'Utólag rögzített vizit' : 'Időpontnapló',
    recordedAt: row.recorded ? iso(row.recorded) : undefined,
  };
}

export async function loadToothWork(db: Pick<PoolClient, 'query'>, patientId: string): Promise<ToothEvent[]> {
  const events: ToothEvent[] = [];
  const treatments = await db.query<Treatment>(
    `SELECT t.id, t.tooth_number AS tooth, c.label_hu AS "labelHu", t.notes, t.status,
            t.created_at AS created, t.completed_at AS completed
       FROM tooth_treatments t
       LEFT JOIN tooth_treatment_catalog c ON c.code = t.treatment_code
      WHERE t.patient_id = $1`, [patientId],
  );
  for (const t of treatments.rows) {
    const teeth = fdi([t.tooth]);
    if (!teeth.length) continue;
    const base = { teeth, detail: t.labelHu?.trim() || 'Fogkezelés', source: 'Fogankénti kezelések' };
    const note = t.notes?.trim() || undefined;
    const done = t.status === 'completed' && t.completed;
    events.push({ ...base, id: 'treatment-plan:' + t.id, kind: 'plan', title: 'Kezelési igény rögzítve',
      day: day(t.created), recordedAt: iso(t.created), note: done ? undefined : note });
    if (done) {
      events.push({ ...base, id: 'treatment:' + t.id, kind: 'treatment', title: 'Elvégzett kezelés',
        day: day(done), note });
    }
  }

  // Scope all three links (phase, merged primary and visit) to the same episode.
  // JSON extraction keeps the pre-119 schema readable without a separate schema probe.
  const phases = await db.query<Phase>(
    `SELECT p.id, p.status, p.created_at AS created, p.completed_at AS completed,
            COALESCE(NULLIF(btrim(p.custom_label), ''), tc.label_hu, wc.label_hu) AS "labelHu",
            t.tooth_number AS tooth,
            ARRAY(SELECT pt.tooth_number FROM episode_work_phase_teeth pt
                  WHERE pt.episode_work_phase_id = p.id) AS teeth,
            a.id AS appointment, a.appointment_status AS outcome, a.approval_status AS approval,
            a.attempt_number AS attempt,
            (a.work_phase_id = p.id OR a.id = p.appointment_id OR
             (a.work_phase_id IS NULL AND a.id = v.appointment_id)) AS direct,
            CASE WHEN a.appointment_status = 'unsuccessful'
                 THEN COALESCE(NULLIF(btrim(a.attempt_failed_reason), ''), r.command->>'reason') END AS reason,
            CASE WHEN a.appointment_status IN ('completed','unsuccessful') THEN a.completion_notes END AS notes,
            CASE WHEN a.appointment_status IN ('cancelled_by_doctor', 'cancelled_by_patient')
                 THEN COALESCE(a.start_time, s.start_time) ELSE COALESCE(s.start_time, a.start_time) END AS start,
            to_jsonb(a)->>'previous_start_time' AS previous,
            r.time_precision AS precision, r.occurred_on::text AS "occurredOn",
            r.occurred_at AS "occurredAt", r.recorded_at AS recorded
       FROM patient_episodes e
       JOIN episode_work_phases p ON p.episode_id = e.id
       LEFT JOIN tooth_treatments t ON t.id = p.tooth_treatment_id AND t.patient_id = e.patient_id
       LEFT JOIN tooth_treatment_catalog tc ON tc.code = t.treatment_code
       LEFT JOIN work_phase_catalog wc ON wc.work_phase_code = p.work_phase_code
       LEFT JOIN episode_work_phases parent ON parent.id = p.merged_into_episode_work_phase_id
                                           AND parent.episode_id = e.id
       LEFT JOIN episode_visits v ON v.id = COALESCE(p.visit_id, parent.visit_id) AND v.episode_id = e.id
       LEFT JOIN appointments a ON a.patient_id = e.patient_id AND (a.episode_id = e.id OR a.episode_id IS NULL)
        AND (a.work_phase_id = p.id OR a.id = p.appointment_id
             OR (p.status <> 'skipped' AND (a.id = v.appointment_id OR a.work_phase_id = parent.id
                                           OR a.id = parent.appointment_id)))
       LEFT JOIN available_time_slots s ON s.id = a.time_slot_id
       LEFT JOIN retrospective_appointment_records r ON r.appointment_id = a.id AND r.patient_id = e.patient_id
      WHERE e.patient_id = $1
        AND (t.id IS NOT NULL OR EXISTS (SELECT 1 FROM episode_work_phase_teeth pt
                                         WHERE pt.episode_work_phase_id = p.id))
      ORDER BY p.seq, p.pathway_order_index, p.id`, [patientId],
  );
  const seen = new Set<string>();
  const visits = new Map<string, { row: Phase; byTooth: Map<number, Set<string>> }>();
  for (const p of phases.rows) {
    const teeth = fdi([...p.teeth, p.tooth]);
    if (!teeth.length) continue;
    const detail = p.labelHu?.trim() || 'Munkafázis';
    if (!seen.has(p.id)) {
      seen.add(p.id);
      const base = { teeth, detail, source: 'Kezelési terv', kind: 'plan' as const };
      if (p.created) {
        events.push({ ...base, id: 'phase-plan:' + p.id, title: 'Munkafázis a tervben',
          day: day(p.created), recordedAt: iso(p.created) });
      }
      if (p.status === 'completed' && p.completed) {
        events.push({ ...base, id: 'phase-done:' + p.id, title: 'Lezárt munkafázis', day: day(p.completed) });
      }
    }
    // A shared visit can have several phases. Only show labels relevant to this tooth.
    if (!p.appointment) continue;
    const visit = visits.get(p.appointment) ?? { row: p, byTooth: new Map<number, Set<string>>() };
    if (p.direct) visit.row = p;
    for (const tooth of teeth) {
      const labels = visit.byTooth.get(tooth) ?? new Set<string>();
      labels.add(detail);
      visit.byTooth.set(tooth, labels);
    }
    visits.set(p.appointment, visit);
  }
  visits.forEach(({ row, byTooth }) => {
    // Shared appointment notes can describe other teeth. Keep only direct, unambiguous notes.
    byTooth.forEach((labels, tooth) => {
      const event = visitEvent(row, tooth, labels, row.direct && byTooth.size === 1);
      if (event) events.push(event);
    });
  });
  return events;
}
