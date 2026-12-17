import type { Pool, PoolClient } from 'pg';

export type RecordData = Record<string, unknown>;
export type ChartRecords = Record<string, RecordData[]>;
export function object(value: unknown): RecordData {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordData) : {};
}
export function list(value: unknown): RecordData[] {
  return Array.isArray(value) ? value.map(object) : [];
}

export function timeline(row: RecordData) {
  const instant =
    row.effective_on ??
    row.occurred_on ??
    row.delivery_date ??
    row.effective_date ??
    row.opened_at ??
    row.completed_at ??
    row.assessed_on ??
    row.requested_on ??
    row.start_time ??
    row.at ??
    row.datuma ??
    row.included_at ??
    row.submitted_at ??
    row.changed_at ??
    row.uploaded_at ??
    row.recorded_at ??
    row.created_at ??
    row.occurredOn ??
    row.day ??
    row.date ??
    row.start ??
    row.from;
  return String(instant ?? '');
}
export function chronological(a: RecordData, b: RecordData) {
  return (
    timeline(a).localeCompare(timeline(b)) ||
    String(a.recorded_at ?? a.created_at ?? '').localeCompare(String(b.recorded_at ?? b.created_at ?? '')) ||
    Number(a.version ?? 0) - Number(b.version ?? 0) ||
    String(a.id ?? a.prosthesis_id ?? a.revision ?? '').localeCompare(
      String(b.id ?? b.prosthesis_id ?? b.revision ?? ''),
    )
  );
}

// All table names and fragments are constants. No client-supplied SQL identifiers.
// PostgreSQL's JSON conversion keeps calendar dates as ISO days and decimals as numbers.
const clinical = {
  epizod: 'patient_episodes',
  v: 'clinical_visits',
  p: 'prostheses',
  ohip: 'ohip14_responses',
  esemeny: 'prosthesis_clinical_events',
  finanszirozas: 'episode_financing_events',
  fogkezeles: 'tooth_treatments',
  gondozas: 'prosthesis_care_encounters',
  kovetes: 'clinical_followup_tasks',
  stadium: 'stage_events',
  merfoldko: 'patient_milestones',
};
const clinicalJoins = {
  ohip_alap: `SELECT ep.patient_id,to_jsonb(a) AS data FROM ohip14_episode_anchors a JOIN patient_episodes ep ON ep.id=a.episode_id`,
  vizsgalat: `SELECT r.patient_id,to_jsonb(r) || jsonb_build_object(
    'exam_id',l.exam_id,'plan_id',l.plan_id,'supersedes_review_id',l.supersedes_review_id,
    'evidence',l.evidence,'current_review_id',x.current_review_id,
    'interventions',(SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM clinical_interventions i WHERE i.review_id=r.id)
    ) AS data FROM episode_clinical_reviews r
    LEFT JOIN clinical_review_links l ON l.review_id=r.id
    LEFT JOIN clinical_exams x ON x.id=l.exam_id AND x.patient_id=r.patient_id AND x.episode_id=r.episode_id`,
  j: `SELECT r.patient_id, to_jsonb(r) || jsonb_build_object('occurred_on',ev.occurred_on) AS data
    FROM prosthesis_repair_cases r JOIN prosthesis_clinical_events ev ON ev.id=r.opened_event_id AND ev.patient_id=r.patient_id`,
  terv: `SELECT r.patient_id, to_jsonb(r) || jsonb_build_object('occurred_on',ev.occurred_on) AS data
    FROM prosthesis_plan_versions r JOIN prosthesis_clinical_events ev ON ev.id=r.event_id AND ev.patient_id=r.patient_id`,
  fogallapot: `SELECT r.patient_id, to_jsonb(r) || jsonb_build_object('episode_id',ev.episode_id,'occurred_on',ev.occurred_on) AS data
    FROM clinical_dental_states r JOIN prosthesis_clinical_events ev ON ev.id=r.event_id AND ev.patient_id=r.patient_id`,
  fazis: `SELECT ep.patient_id, to_jsonb(w) || jsonb_build_object(
      'teeth',(SELECT jsonb_agg(t.tooth_number ORDER BY t.tooth_number) FROM episode_work_phase_teeth t WHERE t.episode_work_phase_id=w.id),
      'devices',(SELECT jsonb_agg(to_jsonb(d) ORDER BY d.prosthesis_id) FROM work_phase_prostheses d WHERE d.work_phase_id=w.id),
      'dependencies',(SELECT jsonb_agg(c.requires_phase_id ORDER BY c.requires_phase_id) FROM clinical_work_dependencies c WHERE c.work_phase_id=w.id)
    ) AS data FROM episode_work_phases w JOIN patient_episodes ep ON ep.id=w.episode_id`,
};
const personal = {
  lelet: 'clinical_exams',
  piszkozat: 'exam_drafts',
  modositas: 'patient_chart_revisions',
  beutalas: 'patient_referral',
  anamnezis: 'patient_anamnesis',
  fogazat: 'patient_dental_status',
  kezelesi_terv: 'patient_treatment_plans',
  hiany: 'patient_field_na',
  parodontium: 'perio_charts',
  regi_statusz: 'dental_status_snapshots',
  beleegyezes: 'patient_consent_events',
  kartonvaltozat: 'patient_snapshots',
  valtozas: 'patient_changes',
  cel: 'episode_prosthesis_goals',
  javitasi_fazis: 'prosthesis_repair_work_phases',
  gondozasi_igeny: 'aftercare_requests',
  arajanlat: 'lab_quote_requests',
  kutatasi_kapcsolat: 'consent_export_manifest',
  felvetel: 'intake_completions',
  visszamenoleges_idopont: 'retrospective_appointment_records',
};
const personalJoins = {
  portal: `SELECT h.patient_id, to_jsonb(h) - 'request_key' - 'request_hash' AS data
    FROM episode_portal_habits h
    JOIN patient_episodes e ON e.id=h.episode_id AND e.patient_id=h.patient_id`,
  beteg: `SELECT id AS patient_id, to_jsonb(r) AS data FROM
    (SELECT id,nev,szuletesi_datum,nem,taj,telefonszam,email,cim,varos,iranyitoszam,halal_datum,
      torvenyes_kepviselo_nev,torvenyes_kepviselo_kapcsolat,torvenyes_kepviselo_email,
      kezeleoorvos,kezeleoorvos_intezete,kezeleoorvos_user_id,felvetel_datuma,intake_status,
      consent_status,consent_version_id,consent_granted_at,consent_withdrawn_at,research_usable_until,
      legacy_compliance_status,domain_revision,kerdoiv_emlekezteto_tiltva,kerdoiv_emlekezteto_tiltva_at,
      kerdoiv_emlekezteto_tiltva_by,created_by,updated_by,created_at,updated_at FROM patients) r`,
  piszkozat_verzio: `SELECT d.patient_id, to_jsonb(v) || jsonb_build_object('episode_id',d.episode_id) AS data
    FROM exam_draft_versions v JOIN exam_drafts d ON d.id=v.draft_id`,
  idopont: `SELECT a.patient_id, to_jsonb(a) || jsonb_build_object('start_time',COALESCE(a.start_time,t.start_time),
    'end_time',COALESCE(a.end_time,t.start_time + COALESCE(t.duration_minutes,30)*interval '1 minute')) AS data FROM appointments a LEFT JOIN available_time_slots t ON t.id=a.time_slot_id`,
  dokumentum: `SELECT patient_id, to_jsonb(d) AS data FROM
    (SELECT id,patient_id,filename,mime_type,file_size,description,tags,uploaded_by,uploaded_at,updated_at,lab_quote_request_id FROM patient_documents) d`,
  csomag: `SELECT patient_id,to_jsonb(d) AS data FROM
    (SELECT id,patient_id,episode_id,plan_version_id,status_state_id,prosthesis_ids,supplements_id,manifest,created_at FROM clinical_document_packages) d`,
  utankovetes: `SELECT p.patient_id, to_jsonb(r) || jsonb_build_object('episode_id',p.episode_id) AS data
    FROM prosthesis_followups r JOIN prostheses p ON p.id=r.prosthesis_id`,
  ...Object.fromEntries(
    Object.entries({
      tervezett_vizit: 'episode_visits',
      utvonal: 'episode_pathways',
      kapcsolat: 'prosthesis_episode_links',
      lezaras: 'clinical_episode_closures',
      tervtetel: 'episode_plan_items',
      fazisnaplo: 'prosthesis_workload_history',
    }).map(([key, table]) => [
      key,
      `SELECT ep.patient_id, to_jsonb(r) AS data FROM ${table} r JOIN patient_episodes ep ON ep.id=r.episode_id`,
    ]),
  ),
};

type Db = Pick<PoolClient, 'query'>;
export async function collectRecords(db: Db, ids: string[], mode: 'patient' | 'research') {
  const charts = new Map<string, ChartRecords>();
  for (const id of ids) charts.set(id, {});
  const sources: Record<string, string> =
    mode === 'patient' ? { ...clinicalJoins, ...personalJoins } : { ...clinicalJoins };
  const tables = mode === 'patient' ? { ...clinical, ...personal } : clinical;
  for (const [key, table] of Object.entries(tables)) {
    // Review content is already fetched from its immutable source. Do not duplicate its entire command.
    const data =
      key === 'esemeny'
        ? "CASE WHEN r.kind='episode_clinical_reviewed' THEN to_jsonb(r) #- '{payload,command}' ELSE to_jsonb(r) END"
        : 'to_jsonb(r)';
    sources[key] = `SELECT patient_id, ${data} AS data FROM ${table} r`;
  }
  const sql = Object.entries(sources)
    .map(
      ([key, source]) =>
        `SELECT '${key}' AS section, s.patient_id, s.data FROM (${source}) s WHERE s.patient_id=ANY($1::uuid[])`,
    )
    .join('\nUNION ALL\n');
  const results = await db.query<{ section: string; patient_id: string; data: RecordData }>(sql, [ids]);
  for (const { section, patient_id, data } of results.rows) {
    const chart = charts.get(patient_id);
    if (!chart || (data.patient_id && data.patient_id !== patient_id)) continue;
    (chart[section] ??= []).push(data);
  }
  for (const chart of Array.from(charts.values())) {
    for (const entries of Object.values(chart)) entries.sort(chronological);
  }
  return charts;
}

/** One MVCC snapshot for every section. This operation never flushes the form or modifies a patient. */
export async function readPatientRecords(pool: Pool, patientId: string) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const chart = (await collectRecords(db, [patientId], 'patient')).get(patientId);
    await db.query('COMMIT');
    return chart?.beteg?.length ? chart : null;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
