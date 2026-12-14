BEGIN;
SET LOCAL lock_timeout='5s';

-- A booking row can be moved, deleted or recycled for another patient. Keep
-- each actual proposal independently, even when its booking row is gone.
CREATE TABLE IF NOT EXISTS appointment_offers (
  id uuid PRIMARY KEY,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  time_slot_id uuid NOT NULL,
  doctor_id uuid NOT NULL,
  start_time timestamptz NOT NULL,
  dentist_name text,
  appointment_type text,
  cim text,
  teremszam text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz,
  decision_channel text CHECK (decision_channel IN ('portal','email','chat'))
);
CREATE INDEX IF NOT EXISTS appointment_offers_patient ON appointment_offers(patient_id, created_at);
CREATE INDEX IF NOT EXISTS appointment_offers_rejected ON appointment_offers(appointment_id,time_slot_id) WHERE status = 'rejected';
CREATE UNIQUE INDEX IF NOT EXISTS appointment_offers_current ON appointment_offers(appointment_id) WHERE status = 'pending';
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS offer_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS appointments_offer_id ON appointments(offer_id) WHERE offer_id IS NOT NULL;

-- This used to be the same email secret across multiple alternatives. A link
-- already sent for a different date must never select the active alternative.
UPDATE appointments SET approval_token = NULL
WHERE approval_status='pending' AND current_alternative_index IS NOT NULL AND offer_id IS NULL;

CREATE OR REPLACE FUNCTION assign_appointment_offer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.approval_status IS DISTINCT FROM 'pending' OR NEW.appointment_status IS NOT NULL THEN
    NEW.offer_id := NULL;
    NEW.approval_token := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.offer_id := gen_random_uuid();
  ELSIF OLD.offer_id IS NULL OR NEW.offer_id IS DISTINCT FROM OLD.offer_id OR
        (OLD.patient_id, OLD.time_slot_id, OLD.appointment_type, OLD.approval_token) IS DISTINCT FROM
        (NEW.patient_id, NEW.time_slot_id, NEW.appointment_type, NEW.approval_token) THEN
    IF OLD.offer_id IS NOT NULL AND NEW.approval_token IS NOT DISTINCT FROM OLD.approval_token THEN
      NEW.approval_token := NULL;
    END IF;
    NEW.offer_id := gen_random_uuid();
  END IF;
  RETURN NEW;
END $$;

-- AFTER rather than BEFORE: INSERT ... ON CONFLICT may reuse a cancelled row.
CREATE OR REPLACE FUNCTION snapshot_appointment_offer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.offer_id IS NOT DISTINCT FROM OLD.offer_id THEN RETURN NULL; END IF;
  IF TG_OP<>'INSERT' AND OLD.offer_id IS NOT NULL THEN
    UPDATE appointment_offers SET status='withdrawn', decided_at=clock_timestamp()
      WHERE id=OLD.offer_id AND status='pending';
  END IF;
  IF TG_OP<>'DELETE' AND NEW.offer_id IS NOT NULL THEN
    INSERT INTO appointment_offers (id,patient_id,appointment_id,time_slot_id,doctor_id,start_time,
                                    dentist_name,appointment_type,cim,teremszam)
    SELECT NEW.offer_id,NEW.patient_id,NEW.id,s.id,s.user_id,s.start_time,
           u.doktor_neve,NEW.appointment_type,s.cim,s.teremszam
    FROM available_time_slots s JOIN users u ON u.id=s.user_id WHERE s.id=NEW.time_slot_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing appointment slot or owner'; END IF;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS assign_appointment_offer ON appointments;
CREATE TRIGGER assign_appointment_offer BEFORE INSERT OR UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION assign_appointment_offer();
DROP TRIGGER IF EXISTS snapshot_appointment_offer ON appointments;
CREATE TRIGGER snapshot_appointment_offer AFTER INSERT OR UPDATE OR DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION snapshot_appointment_offer();

-- In-place changes (including calendar sync) also invalidate already opened forms.
CREATE OR REPLACE FUNCTION renew_moved_slot_offer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE appointments SET offer_id=NULL, approval_token=NULL
    WHERE time_slot_id=NEW.id AND offer_id IS NOT NULL;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS renew_moved_slot_offer ON available_time_slots;
CREATE TRIGGER renew_moved_slot_offer AFTER UPDATE OF start_time,user_id,cim,teremszam ON available_time_slots
  FOR EACH ROW WHEN ((OLD.start_time,OLD.user_id,OLD.cim,OLD.teremszam)
    IS DISTINCT FROM (NEW.start_time,NEW.user_id,NEW.cim,NEW.teremszam))
  EXECUTE FUNCTION renew_moved_slot_offer();

UPDATE appointments a SET offer_id=gen_random_uuid()
  FROM available_time_slots s WHERE a.time_slot_id=s.id AND s.start_time>now()
    AND a.approval_status='pending' AND a.appointment_status IS NULL AND a.offer_id IS NULL;
UPDATE appointment_offers o SET created_at=a.created_at
  FROM appointments a WHERE a.offer_id=o.id AND o.status='pending' AND a.current_alternative_index IS NULL;
COMMIT;
