-- Sidecar only. No protected source or clinical row is changed, even on a retry.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE IF NOT EXISTS episode_inventory_batches (
  run_id uuid NOT NULL,
  patient_id uuid NOT NULL REFERENCES patients(id),
  rule_version text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  operator_name text NOT NULL DEFAULT current_user,
  fingerprint text NOT NULL CHECK (length(fingerprint)=64),
  total integer NOT NULL CHECK(total>=0),
  proven integer NOT NULL, retained integer NOT NULL, review integer NOT NULL, invalid integer NOT NULL,
  by_source jsonb NOT NULL,
  PRIMARY KEY(run_id,patient_id),
  CHECK (total=proven+retained+review+invalid)
);
CREATE TABLE IF NOT EXISTS episode_source_inventory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL, patient_id uuid NOT NULL, rule_version text NOT NULL,
  source_table text NOT NULL, source_key text NOT NULL, field_path text NOT NULL DEFAULT '',
  source_version text, source_time text, document_id uuid,
  original_episode_id uuid,
  fingerprint text NOT NULL CHECK(length(fingerprint)=64),
  classification text NOT NULL CHECK(classification IN ('proven','retained','review','invalid')),
  issue text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(run_id,patient_id) REFERENCES episode_inventory_batches(run_id,patient_id),
  UNIQUE (patient_id,source_table,source_key,field_path,fingerprint,rule_version),
  UNIQUE (patient_id,id)
);
CREATE INDEX IF NOT EXISTS episode_source_review_pending ON episode_source_inventory(patient_id,classification);
CREATE TABLE IF NOT EXISTS episode_source_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL, source_id uuid NOT NULL,
  previous_id uuid UNIQUE,
  decision text NOT NULL CHECK(decision IN ('proven','retained','review','invalid','linked','separate','deferred')),
  episode_id uuid,
  reason text NOT NULL CHECK(length(btrim(reason))>0),
  decided_by uuid REFERENCES users(id),
  request_key uuid UNIQUE,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (source_id,id),
  FOREIGN KEY(patient_id,source_id) REFERENCES episode_source_inventory(patient_id,id),
  FOREIGN KEY(patient_id,episode_id) REFERENCES patient_episodes(patient_id,id),
  FOREIGN KEY(source_id,previous_id) REFERENCES episode_source_decisions(source_id,id),
  CHECK ((decision IN ('proven','linked'))=(episode_id IS NOT NULL)),
  CHECK ((decision IN ('linked','separate','deferred'))=(decided_by IS NOT NULL)),
  CHECK ((decided_by IS NULL)=(request_key IS NULL) AND (decided_by IS NULL)=(previous_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS episode_source_first_decision ON episode_source_decisions(source_id) WHERE previous_id IS NULL;
CREATE OR REPLACE FUNCTION guard_episode_source_decision() RETURNS trigger AS $$
DECLARE s episode_source_inventory%ROWTYPE;
BEGIN
  SELECT * INTO STRICT s FROM episode_source_inventory WHERE id=NEW.source_id AND patient_id=NEW.patient_id;
  IF (NEW.previous_id IS NULL AND NEW.decision<>s.classification)
     OR (NEW.previous_id IS NOT NULL AND s.classification NOT IN ('retained','review'))
     OR (NEW.episode_id IS NOT NULL AND s.original_episode_id IS NOT NULL AND NEW.episode_id<>s.original_episode_id)
     OR (NEW.decision='proven' AND NEW.episode_id IS DISTINCT FROM s.original_episode_id)
     OR (NEW.previous_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM users WHERE id=NEW.decided_by AND active IS TRUE AND role IN ('admin','fogpótlástanász'))) THEN
    RAISE EXCEPTION 'Invalid source decision or role' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS guard_episode_source_decision ON episode_source_decisions;
CREATE TRIGGER guard_episode_source_decision BEFORE INSERT ON episode_source_decisions
  FOR EACH ROW EXECUTE FUNCTION guard_episode_source_decision();
DO $$ DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['episode_inventory_batches','episode_source_inventory','episode_source_decisions'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS immutable_ledger_entry ON %I',tab);
    EXECUTE format('CREATE TRIGGER immutable_ledger_entry BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record()',tab);
  END LOOP;
END $$;
COMMIT;
