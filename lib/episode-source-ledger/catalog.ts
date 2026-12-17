import type { PoolClient } from 'pg';

export const RULE = 'episode-v1.4.2';
export type Category = 'proven' | 'retained' | 'review' | 'invalid';
export interface Source {
  source_table: string;
  source_key: string;
  field_path: string;
  source_version: string | null;
  source_time: string | null;
  document_id: string | null;
  original_episode_id: string | null;
  classification: Category;
  issue: string;
  fingerprint: string;
  preview: string | null;
  review_episode_id?: string | null;
}

// These are constant table names. Keep empty defaults distinct from missing
// fields. Only a digest of a value may be written to the inventory.
const patientFields = [
  'patient_anamnesis',
  'patient_referral',
  'patient_treatment_plans',
  'patient_dental_status',
]
  .map(
    (table) => `SELECT '${table}', p.patient_id::text, f.key, NULL::uuid, NULL::text, NULL::text, NULL::uuid,
    CASE WHEN f.value IN ('null','""','{}','[]','false','0') THEN 'empty_or_default' ELSE 'patient_field' END,
    f.value, CASE WHEN jsonb_typeof(f.value)='string' THEN left(f.value #>> '{}',180) END
    FROM ${table} p CROSS JOIN LATERAL jsonb_each(to_jsonb(p)-'patient_id') f WHERE p.patient_id=$1`,
  )
  .join(' UNION ALL ');

const catalog = `WITH RECURSIVE own AS (
    SELECT * FROM patient_episodes WHERE patient_id=$1
  ), ancestry AS (
    SELECT id, parent_episode_id AS parent, ARRAY[id] AS visited, false AS cycle FROM own
    UNION ALL SELECT a.id, e.parent_episode_id, a.visited||e.id, e.id=ANY(a.visited)
      FROM ancestry a JOIN own e ON e.id=a.parent WHERE NOT a.cycle
  ), broken AS (
    SELECT DISTINCT id FROM ancestry a WHERE cycle OR (parent IS NOT NULL AND NOT EXISTS(SELECT 1 FROM own o WHERE o.id=a.parent))
  ), pending_appointment AS (
    -- One missing assignment, one decision. Only the phase has a documented
    -- episode. A reciprocal same-patient link constrains the picker, never
    -- supplies an episode to the appointment or a decision on its behalf.
    SELECT a.id, w.id AS phase_id, w.episode_id
    FROM appointments a
    JOIN episode_work_phases w ON w.id=a.work_phase_id AND w.appointment_id=a.id
    JOIN own e ON e.id=w.episode_id
    WHERE a.patient_id=$1 AND a.episode_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM broken b WHERE b.id=w.episode_id)
      AND NOT EXISTS (SELECT 1 FROM episode_work_phases other WHERE other.appointment_id=a.id AND other.id<>w.id)
  ), src(source_table,source_key,field_path,original_episode_id,source_version,source_time,document_id,issue,body,preview) AS (
    ${patientFields}
    UNION ALL SELECT 'patient_episodes',e.id::text,'',e.id,e.domain_revision::text,e.opened_at::text,NULL,
      CASE WHEN (e.status='closed')<>(e.closed_at IS NOT NULL) OR e.closed_at<e.opened_at THEN 'dates'
           WHEN e.status='open' AND (e.auto_created OR (SELECT count(*) FROM own WHERE status='open')>1) THEN 'ambiguous_episode'
           WHEN coalesce(e.treatment_plan,e.treatment_plan_upper,e.treatment_plan_lower) IS NOT NULL AND NOT EXISTS
             (SELECT 1 FROM prosthesis_plan_versions v WHERE v.patient_id=$1 AND v.episode_id=e.id) THEN 'unversioned_plan'
           ELSE 'owned' END, to_jsonb(e), left(e.case_title,160) FROM own e
    UNION ALL SELECT 'episode_clinical_reviews',r.id::text,'',r.episode_id,r.version::text,r.effective_on::text,NULL,
      CASE WHEN ev.id IS NULL OR (r.source_review_id IS NOT NULL AND NOT EXISTS
         (SELECT 1 FROM episode_clinical_reviews x WHERE x.id=r.source_review_id AND x.patient_id=r.patient_id AND x.id<>r.id))
        OR jsonb_typeof(r.content)<>'object' THEN 'broken_reference' ELSE 'owned' END, to_jsonb(r), NULL
      FROM episode_clinical_reviews r LEFT JOIN prosthesis_clinical_events ev
        ON ev.id=r.event_id AND ev.patient_id=r.patient_id AND ev.episode_id=r.episode_id WHERE r.patient_id=$1
    UNION ALL SELECT 'patient_chart_revisions',r.revision::text,'',NULL,r.revision::text,r.recorded_at::text,NULL,
      CASE WHEN r.command->>'kind' IS DISTINCT FROM r.kind THEN 'broken_reference' ELSE 'patient_revision' END,
      to_jsonb(r),r.kind FROM patient_chart_revisions r WHERE r.patient_id=$1
    UNION ALL SELECT 'ohip14_responses',r.id::text,'',r.episode_id,r.updated_at::text,r.completed_at::text,NULL,
      CASE WHEN r.episode_id IS NULL THEN 'ohip_unassigned'
           WHEN r.timepoint<>'T0' AND (a.delivery_date IS NULL OR r.completed_at IS NULL
             OR a.delivery_date>(r.completed_at AT TIME ZONE 'Europe/Budapest')::date) THEN 'ohip_date'
           ELSE 'owned' END, jsonb_build_array(to_jsonb(r),a.delivery_date),r.timepoint
      FROM ohip14_responses r LEFT JOIN ohip14_episode_anchors a ON a.episode_id=r.episode_id WHERE r.patient_id=$1
    UNION ALL SELECT 'prostheses',p.id::text,'',p.episode_id,NULL,p.delivery_date::text,NULL,
      CASE WHEN EXISTS (SELECT 1 FROM prosthesis_episode_links l LEFT JOIN own e ON e.id=l.episode_id
        WHERE l.prosthesis_id=p.id AND (e.id IS NULL OR l.jaw IS DISTINCT FROM p.jaw
          OR (l.purpose='construction' AND (p.episode_id IS DISTINCT FROM l.episode_id OR p.origin<>'local'))))
        OR (p.replaces_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM prostheses x WHERE x.id=p.replaces_id
             AND x.id<>p.id AND x.patient_id=p.patient_id AND x.jaw=p.jaw)) THEN 'broken_reference'
        WHEN p.mapping_review_required OR p.role='unknown' OR p.origin='unknown'
          OR (p.origin='local' AND NOT EXISTS (SELECT 1 FROM prosthesis_episode_links l
            WHERE l.episode_id=p.episode_id AND l.prosthesis_id=p.id AND l.purpose='construction')) THEN 'device_uncertain'
        ELSE 'owned' END, to_jsonb(p), p.label FROM prostheses p WHERE p.patient_id=$1
    UNION ALL SELECT 'prosthesis_plan_versions',v.id::text,'',v.episode_id,v.version::text,(SELECT occurred_on::text FROM prosthesis_clinical_events WHERE id=v.event_id AND patient_id=$1),NULL,
      CASE WHEN NOT EXISTS (SELECT 1 FROM prosthesis_clinical_events c WHERE c.id=v.event_id AND c.patient_id=v.patient_id
        AND c.episode_id=v.episode_id) OR (v.baseline_state_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM clinical_dental_states s WHERE s.id=v.baseline_state_id AND s.patient_id=v.patient_id))
        THEN 'broken_reference' ELSE 'owned' END,to_jsonb(v),NULL
      FROM prosthesis_plan_versions v WHERE v.patient_id=$1
    UNION ALL SELECT 'prosthesis_repair_cases',r.id::text,'',r.episode_id,NULL,(SELECT occurred_on::text FROM prosthesis_clinical_events WHERE id=r.opened_event_id AND patient_id=$1),NULL,
      CASE WHEN p.id IS NULL OR NOT EXISTS (SELECT 1 FROM prosthesis_clinical_events c WHERE c.id=r.opened_event_id
        AND c.patient_id=r.patient_id AND c.prosthesis_id=r.prosthesis_id AND c.episode_id=r.episode_id)
        OR NOT EXISTS (SELECT 1 FROM prosthesis_episode_links l WHERE l.episode_id=r.episode_id
          AND l.prosthesis_id=r.prosthesis_id) THEN 'broken_reference'
        WHEN p.mapping_review_required THEN 'device_uncertain' ELSE 'owned' END,to_jsonb(r),p.label
      FROM prosthesis_repair_cases r LEFT JOIN prostheses p ON p.id=r.prosthesis_id AND p.patient_id=r.patient_id WHERE r.patient_id=$1
    UNION ALL SELECT 'appointments',a.id::text,'',a.episode_id,a.domain_revision::text,a.start_time::text,NULL,
      CASE WHEN pending.id IS NOT NULL THEN 'appointment_phase_unassigned'
        WHEN a.work_phase_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM episode_work_phases w
        WHERE w.id=a.work_phase_id AND w.episode_id=a.episode_id) THEN 'broken_reference'
        WHEN a.episode_id IS NULL THEN 'appointment_unassigned' ELSE 'owned' END,
      CASE WHEN pending.id IS NULL THEN to_jsonb(a) ELSE jsonb_build_array(to_jsonb(a),pending.episode_id) END,
      a.appointment_type
      FROM appointments a LEFT JOIN pending_appointment pending ON pending.id=a.id WHERE a.patient_id=$1
    UNION ALL SELECT 'episode_visits',v.id::text,'',v.episode_id,v.updated_at::text,v.created_at::text,NULL,
      'owned',to_jsonb(v),NULL FROM episode_visits v JOIN own e ON e.id=v.episode_id
    UNION ALL SELECT 'episode_work_phases',w.id::text,'',w.episode_id,NULL,w.created_at::text,NULL,
      CASE WHEN w.appointment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM appointments a
        WHERE a.id=w.appointment_id AND a.patient_id=$1 AND (a.episode_id=w.episode_id
          OR EXISTS (SELECT 1 FROM pending_appointment pa WHERE pa.id=a.id AND pa.phase_id=w.id)))
        OR EXISTS(SELECT 1 FROM work_phase_prostheses wp WHERE wp.work_phase_id=w.id AND NOT EXISTS
          (SELECT 1 FROM prostheses p JOIN prosthesis_episode_links l ON l.prosthesis_id=p.id
             WHERE p.patient_id=$1 AND p.id=wp.prosthesis_id AND l.episode_id=w.episode_id))
        THEN 'broken_reference' ELSE 'owned' END,to_jsonb(w),NULL
      FROM episode_work_phases w JOIN own e ON e.id=w.episode_id
    UNION ALL SELECT 'tooth_treatments',t.id::text,'',t.episode_id,NULL,t.created_at::text,NULL,
      'owned',to_jsonb(t),NULL FROM tooth_treatments t WHERE t.patient_id=$1
    UNION ALL SELECT 'stage_events',s.id::text,'',s.episode_id,NULL,s.at::text,NULL,
      'owned',to_jsonb(s),NULL FROM stage_events s WHERE s.patient_id=$1
    UNION ALL SELECT 'prosthesis_clinical_events',c.id::text,'',c.episode_id,NULL,c.occurred_on::text,NULL,
      CASE WHEN c.prosthesis_id IS NOT NULL AND (p.id IS NULL OR (c.episode_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM prosthesis_episode_links l WHERE l.episode_id=c.episode_id AND l.prosthesis_id=p.id)))
        OR (c.supersedes_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM prosthesis_clinical_events x
            WHERE x.id=c.supersedes_id AND x.patient_id=c.patient_id AND x.id<>c.id
              AND x.episode_id IS NOT DISTINCT FROM c.episode_id AND x.prosthesis_id IS NOT DISTINCT FROM c.prosthesis_id))
        THEN 'broken_reference' WHEN p.mapping_review_required OR p.role='unknown' OR p.origin='unknown'
        THEN 'device_uncertain' ELSE 'owned' END,to_jsonb(c),c.kind
      FROM prosthesis_clinical_events c LEFT JOIN prostheses p ON p.patient_id=c.patient_id AND p.id=c.prosthesis_id
      WHERE c.patient_id=$1
    UNION ALL SELECT 'clinical_dental_states',s.id::text,'',ev.episode_id,NULL,ev.occurred_on::text,NULL,
      CASE WHEN ev.id IS NULL OR (s.legacy_snapshot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dental_status_snapshots x
        WHERE x.id=s.legacy_snapshot_id AND x.patient_id=s.patient_id)) THEN 'broken_reference' ELSE 'owned' END,
      to_jsonb(s),NULL FROM clinical_dental_states s LEFT JOIN prosthesis_clinical_events ev
        ON ev.id=s.event_id AND ev.patient_id=s.patient_id WHERE s.patient_id=$1
    UNION ALL SELECT 'dental_status_snapshots',s.id::text,'',NULL,NULL,s.effective_date::text,NULL,
      CASE WHEN s.source_tooth_treatment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tooth_treatments t
        WHERE t.patient_id=s.patient_id AND t.id=s.source_tooth_treatment_id) THEN 'broken_reference' ELSE 'patient_snapshot' END,
        to_jsonb(s),s.kind FROM dental_status_snapshots s WHERE s.patient_id=$1
    UNION ALL SELECT 'patient_documents',d.id::text,'',NULL,d.updated_at::text,d.uploaded_at::text,d.id,
      'patient_document',to_jsonb(d),left(d.filename,160) FROM patient_documents d WHERE d.patient_id=$1
    UNION ALL SELECT 'clinical_document_packages',d.id::text,'',d.episode_id,d.sha256,d.created_at::text,d.id,
      CASE WHEN d.plan_version_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM prosthesis_plan_versions v
          WHERE v.id=d.plan_version_id AND v.patient_id=d.patient_id AND v.episode_id=d.episode_id)
        OR EXISTS(SELECT 1 FROM unnest(d.prosthesis_ids) p(id) WHERE NOT EXISTS (SELECT 1 FROM prostheses x
          WHERE x.id=p.id AND x.patient_id=d.patient_id AND (d.episode_id IS NULL OR EXISTS(
            SELECT 1 FROM prosthesis_episode_links l WHERE l.episode_id=d.episode_id AND l.prosthesis_id=x.id))))
        OR encode(sha256(d.archive),'hex')<>d.sha256 THEN 'broken_reference' ELSE 'owned' END,
      jsonb_build_array(d.id,d.sha256,d.manifest),NULL FROM clinical_document_packages d WHERE d.patient_id=$1
  ), classified AS (
    SELECT src.*, CASE
      WHEN issue='broken_reference' OR (original_episode_id IS NOT NULL AND
       (NOT EXISTS (SELECT 1 FROM own WHERE id=src.original_episode_id) OR EXISTS
        (SELECT 1 FROM broken WHERE id=src.original_episode_id))) THEN 'invalid'
      WHEN issue IN ('dates','ambiguous_episode','unversioned_plan','device_uncertain','ohip_unassigned','ohip_date','appointment_unassigned','appointment_phase_unassigned') THEN 'review'
      WHEN original_episode_id IS NULL THEN 'retained' ELSE 'proven' END AS classification FROM src
  )
  SELECT source_table, source_key, field_path, source_version, source_time, document_id,
    CASE WHEN classification<>'invalid' THEN original_episode_id END AS original_episode_id,
    classification, CASE WHEN classification='invalid' THEN 'broken_reference' ELSE issue END AS issue,
    encode(sha256(convert_to(jsonb_build_array(body,original_episode_id,classification,issue)::text,'UTF8')),'hex') AS fingerprint,
    CASE WHEN classification<>'invalid' THEN preview END AS preview,
    CASE WHEN issue='appointment_phase_unassigned' AND classification='review'
      THEN (SELECT pa.episode_id FROM pending_appointment pa WHERE pa.id::text=classified.source_key)
    END AS review_episode_id
  FROM classified ORDER BY source_table COLLATE "C",source_key COLLATE "C",field_path COLLATE "C"`;

// Use the very same per-patient classifier inside the release transaction.
// Only an internal SQL identifier is substituted here. No user input is interpolated.
export const releaseCatalog = `SELECT release_owner.id AS patient_id, src.source_table, src.source_key,
    src.field_path, src.source_version, src.source_time, src.document_id, src.original_episode_id,
    src.classification, src.issue, src.fingerprint
  FROM public.patients AS release_owner
  CROSS JOIN LATERAL (${catalog.replace(/\$1\b/g, 'release_owner.id')}) AS src`;

export async function collectSources(db: PoolClient, patientId: string): Promise<Source[]> {
  await db.query("SET LOCAL TIME ZONE 'UTC'");
  return (await db.query<Source>(catalog, [patientId])).rows;
}
