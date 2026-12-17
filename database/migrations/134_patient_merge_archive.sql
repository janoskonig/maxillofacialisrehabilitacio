-- An administrative duplicate can leave the live patient list only if it has
-- no linked history. The original registration stays available by its UUID.
BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE IF NOT EXISTS patient_merge_archive (
  original_id uuid PRIMARY KEY,
  primary_patient_id uuid NOT NULL REFERENCES patients(id),
  original_registration jsonb NOT NULL,
  empty_forms jsonb NOT NULL,
  transferred_fields text[] NOT NULL,
  merged_by uuid NOT NULL REFERENCES users(id),
  merged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (primary_patient_id <> original_id),
  CHECK (original_registration ? 'id' AND original_registration->>'id' = original_id::text),
  CHECK (jsonb_typeof(empty_forms)='object')
);
CREATE INDEX IF NOT EXISTS patient_merge_archive_primary ON patient_merge_archive(primary_patient_id);
DROP TRIGGER IF EXISTS immutable_patient_merge ON patient_merge_archive;
CREATE TRIGGER immutable_patient_merge BEFORE UPDATE OR DELETE ON patient_merge_archive
  FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record();

-- Retired UUIDs may occur in old links and access logs. Do not assign them to
-- another person, including when registration supplies a client-generated ID.
CREATE OR REPLACE FUNCTION prevent_retired_patient_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.patient_merge_archive WHERE original_id=NEW.id) THEN
    RAISE EXCEPTION 'Retired patient ID' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS prevent_retired_patient_id ON patients;
CREATE TRIGGER prevent_retired_patient_id AFTER INSERT OR UPDATE OF id ON patients
  FOR EACH ROW EXECUTE FUNCTION prevent_retired_patient_id();

-- Even an inventory of zero sources has a permanent identity. Its FK follows
-- that exact UUID to a live registration OR to its immutable archive, never
-- to the surviving patient's UUID. No batch, source or decision is rewritten.
CREATE TABLE IF NOT EXISTS patient_inventory_owners (
  patient_id uuid PRIMARY KEY,
  active_id uuid UNIQUE REFERENCES patients(id),
  archived_id uuid UNIQUE REFERENCES patient_merge_archive(original_id),
  CHECK (num_nonnulls(active_id, archived_id)=1 AND coalesce(active_id, archived_id)=patient_id)
);
CREATE OR REPLACE FUNCTION ensure_patient_inventory_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM public.patients WHERE id=NEW.patient_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing live patient for inventory' USING ERRCODE='23503';
  END IF;
  INSERT INTO public.patient_inventory_owners(patient_id, active_id)
    VALUES (NEW.patient_id, NEW.patient_id) ON CONFLICT (patient_id) DO NOTHING;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ensure_patient_inventory_owner ON episode_inventory_batches;
CREATE TRIGGER ensure_patient_inventory_owner BEFORE INSERT ON episode_inventory_batches
  FOR EACH ROW EXECUTE FUNCTION ensure_patient_inventory_owner();

INSERT INTO patient_inventory_owners(patient_id, active_id)
  SELECT DISTINCT patient_id, patient_id FROM episode_inventory_batches
  ON CONFLICT (patient_id) DO NOTHING;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='episode_inventory_batches'::regclass
                 AND conname='episode_inventory_owner_fk') THEN
    ALTER TABLE episode_inventory_batches ADD CONSTRAINT episode_inventory_owner_fk
      FOREIGN KEY (patient_id) REFERENCES patient_inventory_owners(patient_id);
    ALTER TABLE episode_inventory_batches DROP CONSTRAINT episode_inventory_batches_patient_id_fkey;
  END IF;
END $$;
COMMIT;
