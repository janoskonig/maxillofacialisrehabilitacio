-- Patient reports are separate from clinician observations. A legacy value
-- cannot tell us which episode it belonged to or who entered it.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS episode_portal_habits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL,
  episode_id uuid NOT NULL,
  version int NOT NULL CHECK (version > 0),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text NOT NULL DEFAULT 'patient_portal' CHECK (source='patient_portal'),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='object' AND answers <> '{}'::jsonb),
  request_key uuid NOT NULL,
  request_hash text NOT NULL,
  FOREIGN KEY (patient_id, episode_id) REFERENCES patient_episodes(patient_id, id),
  UNIQUE (episode_id, version),
  UNIQUE (patient_id, request_key)
);
DROP TRIGGER IF EXISTS immutable_entry ON episode_portal_habits;
CREATE TRIGGER immutable_entry BEFORE UPDATE OR DELETE ON episode_portal_habits
  FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record();

CREATE OR REPLACE FUNCTION check_portal_habits_episode() RETURNS trigger AS $$
BEGIN
  PERFORM 1 FROM patients WHERE id=NEW.patient_id AND halal_datum IS NULL
    AND intake_status IS DISTINCT FROM 'DELETED' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Nincs aktív betegkarton.' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM patient_episodes WHERE patient_id=NEW.patient_id AND id=NEW.episode_id AND status='open' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Az epizód nem aktív.' USING ERRCODE='23514';
  END IF;
  IF NEW.version <> (SELECT COALESCE(max(version),0) + 1 FROM episode_portal_habits WHERE episode_id=NEW.episode_id) THEN
    RAISE EXCEPTION 'A válasz verziója megváltozott.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS check_portal_habits_episode ON episode_portal_habits;
CREATE TRIGGER check_portal_habits_episode BEFORE INSERT ON episode_portal_habits
  FOR EACH ROW EXECUTE FUNCTION check_portal_habits_episode();
COMMIT;
