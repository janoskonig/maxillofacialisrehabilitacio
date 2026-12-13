-- No import, conversion or update of existing records. Clinical reviews stay immutable.
BEGIN;
CREATE TABLE IF NOT EXISTS patient_chart_revisions (
  revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_id uuid NOT NULL REFERENCES patients(id),
  request_key uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('reason', 'surgery', 'history', 'referral')),
  command jsonb NOT NULL CHECK (jsonb_typeof(command) = 'object'),
  previous jsonb,
  recorded_by uuid NOT NULL REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (patient_id, request_key)
);
CREATE INDEX IF NOT EXISTS patient_chart_revisions_patient ON patient_chart_revisions (patient_id, revision DESC);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgrelid = 'patient_chart_revisions'::regclass
      AND tgname = 'immutable_patient_chart_revision'
  ) THEN
    CREATE TRIGGER immutable_patient_chart_revision BEFORE UPDATE OR DELETE
      ON patient_chart_revisions FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record();
  END IF;
END $$;
COMMIT;
