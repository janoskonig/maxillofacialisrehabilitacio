-- Keep legacy reviews and unassigned patient fields in place. No fabricated visits.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE UNIQUE INDEX IF NOT EXISTS episode_patient_pair ON patient_episodes(patient_id,id);
CREATE UNIQUE INDEX IF NOT EXISTS review_episode_pair ON episode_clinical_reviews(episode_id,id);

-- Protect every pre-cutover review with a reference, without inventing a visit.
-- New reviews already have a non-cascading FK from clinical_review_links.
CREATE TABLE IF NOT EXISTS legacy_clinical_review_refs (
 review_id uuid PRIMARY KEY REFERENCES episode_clinical_reviews(id)
);
INSERT INTO legacy_clinical_review_refs(review_id)
 SELECT id FROM episode_clinical_reviews WHERE NOT (content ? 'guided')
 ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS clinical_visits (
 id uuid PRIMARY KEY, patient_id uuid NOT NULL, episode_id uuid NOT NULL,
 occurred_on date NOT NULL, appointment_id uuid REFERENCES appointments(id),
 recorded_by uuid NOT NULL REFERENCES users(id), recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(patient_id,episode_id) REFERENCES patient_episodes(patient_id,id),
 UNIQUE(episode_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS clinical_visit_booking ON clinical_visits(appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS clinical_visit_timeline ON clinical_visits(patient_id,occurred_on,id);
CREATE TABLE IF NOT EXISTS clinical_exams (
 id uuid PRIMARY KEY, patient_id uuid NOT NULL, episode_id uuid NOT NULL, visit_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('full','control','treatment')), current_review_id uuid NOT NULL UNIQUE,
 FOREIGN KEY(patient_id,episode_id) REFERENCES patient_episodes(patient_id,id),
 FOREIGN KEY(episode_id,visit_id) REFERENCES clinical_visits(episode_id,id),
 FOREIGN KEY(episode_id,current_review_id) REFERENCES episode_clinical_reviews(episode_id,id)
);
CREATE TABLE IF NOT EXISTS exam_drafts (
 id uuid PRIMARY KEY, patient_id uuid NOT NULL, episode_id uuid NOT NULL,
 version int NOT NULL CHECK(version>0), payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), recorded_by uuid NOT NULL REFERENCES users(id),
 final_review_id uuid UNIQUE,
 FOREIGN KEY(patient_id,episode_id) REFERENCES patient_episodes(patient_id,id),
 FOREIGN KEY(episode_id,final_review_id) REFERENCES episode_clinical_reviews(episode_id,id)
);
CREATE UNIQUE INDEX IF NOT EXISTS exam_draft_open ON exam_drafts(episode_id) WHERE final_review_id IS NULL;
CREATE TABLE IF NOT EXISTS exam_draft_versions (
 draft_id uuid REFERENCES exam_drafts(id) NOT NULL, version int NOT NULL, request_key uuid NOT NULL UNIQUE,
 payload jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 recorded_by uuid NOT NULL REFERENCES users(id), PRIMARY KEY(draft_id,version)
);
CREATE TABLE IF NOT EXISTS clinical_review_links (
 review_id uuid PRIMARY KEY REFERENCES episode_clinical_reviews(id),
 exam_id uuid NOT NULL REFERENCES clinical_exams(id), supersedes_review_id uuid UNIQUE REFERENCES episode_clinical_reviews(id),
 plan_id uuid REFERENCES prosthesis_plan_versions(id), evidence jsonb NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS clinical_review_exam ON clinical_review_links(exam_id);
CREATE TABLE IF NOT EXISTS clinical_interventions (
 review_id uuid REFERENCES clinical_review_links(review_id), id uuid NOT NULL,
 prosthesis_id uuid REFERENCES prostheses(id), procedure_name text NOT NULL CHECK(length(trim(procedure_name))>0),
 result text NOT NULL, PRIMARY KEY(review_id,id)
);
DO $$ DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['legacy_clinical_review_refs','clinical_visits','exam_draft_versions','clinical_review_links','clinical_interventions'] LOOP
  EXECUTE format('DROP TRIGGER IF EXISTS immutable_entry ON %I',tab);
  EXECUTE format('CREATE TRIGGER immutable_entry BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record()',tab);
 END LOOP;
END $$;
COMMIT;
