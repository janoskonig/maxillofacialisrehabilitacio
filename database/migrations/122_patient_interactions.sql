BEGIN;
SET LOCAL lock_timeout='5s';

-- Keep one native, searchable message per event. sender_type is the direction
-- in the existing doctor/patient thread, interaction is the system origin.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS interaction jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS interaction_key text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS interaction_updated_at timestamptz;
CREATE INDEX IF NOT EXISTS messages_interactions_by_patient ON messages(patient_id, created_at DESC)
  WHERE interaction IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS messages_patient_event ON messages(patient_id,interaction_key)
  WHERE interaction_key IS NOT NULL;

CREATE OR REPLACE FUNCTION publish_patient_interaction(
  p_patient_id uuid, p_key text, p_doctor_id uuid, p_data jsonb,
  p_by_patient boolean DEFAULT false, p_created_at timestamptz DEFAULT clock_timestamp()
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  lane uuid;
  msg_id uuid;
  preview text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM patients WHERE id=p_patient_id AND halal_datum IS NULL) THEN RETURN NULL; END IF;
  -- A named sender is the responsible participant, never a user supplied chat field.
  SELECT u.id INTO lane FROM patients p JOIN users u
    ON u.id=p_doctor_id OR u.id=p.kezeleoorvos_user_id OR u.role='admin'
    WHERE p.id=p_patient_id AND u.active IS TRUE AND u.role<>'technikus'
    ORDER BY CASE WHEN u.id=p_doctor_id THEN 0 WHEN u.id=p.kezeleoorvos_user_id THEN 1 ELSE 2 END,
             u.created_at, u.id LIMIT 1;
  IF lane IS NULL THEN
    RAISE WARNING 'No active recipient available for patient interaction';
    RETURN NULL;
  END IF;

  -- A later obligation is a new card. Preserve the earlier, completed one.
  IF p_data->>'kind' IN ('consent','self_fill') AND p_data->>'status'='pending' THEN
    UPDATE messages SET interaction_key='history:'||id
     WHERE patient_id=p_patient_id AND interaction_key=p_key AND interaction->>'status' IN ('completed','closed');
  END IF;
  preview := concat_ws(' · ', p_data->>'title',
    to_char((p_data->>'startTime')::timestamptz AT TIME ZONE 'Europe/Budapest','YYYY.MM.DD. HH24:MI'),
    p_data->>'description');

  INSERT INTO messages(patient_id,sender_type,sender_id,sender_email,recipient_doctor_id,message,created_at,
                       interaction_key,interaction)
    VALUES(p_patient_id, CASE WHEN p_by_patient THEN 'patient' ELSE 'doctor' END::sender_type_enum,
           CASE WHEN p_by_patient THEN p_patient_id ELSE lane END,'',CASE WHEN p_by_patient THEN lane END,
           preview,p_created_at,p_key,jsonb_strip_nulls(p_data))
    ON CONFLICT (patient_id,interaction_key) WHERE interaction_key IS NOT NULL DO NOTHING
    RETURNING id INTO msg_id;
  RETURN msg_id;
END $$;

CREATE OR REPLACE FUNCTION publish_offer_card(o appointment_offers) RETURNS uuid LANGUAGE sql AS $$
  SELECT publish_patient_interaction(o.patient_id,'offer:'||o.id,o.doctor_id,
    jsonb_build_object('kind','offer','title','Időpontajánlat','status','pending','action','decide',
      'appointmentId',o.appointment_id,'offerId',o.id,'startTime',o.start_time,'dentistName',o.dentist_name,
      'appointmentType',o.appointment_type,'cim',o.cim,'teremszam',o.teremszam),false,o.created_at);
$$;

CREATE OR REPLACE FUNCTION sync_offer_card() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lane uuid;
  label text;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.start_time>now() THEN PERFORM publish_offer_card(NEW); END IF;
    RETURN NULL;
  END IF;
  IF OLD.status=NEW.status THEN RETURN NULL; END IF;
  label := CASE NEW.status WHEN 'approved' THEN 'Időpont elfogadva'
                           WHEN 'rejected' THEN 'Időpont elutasítva'
                           ELSE 'Visszavont időpontajánlat' END;
  UPDATE messages SET
    interaction=(interaction-'action') || jsonb_strip_nulls(jsonb_build_object(
      'status',NEW.status,'channel',NEW.decision_channel,'decidedAt',NEW.decided_at)),
    message=label || ' · ' || to_char(NEW.start_time AT TIME ZONE 'Europe/Budapest','YYYY.MM.DD. HH24:MI'),
    read_at=COALESCE(read_at,now()),delivery_status='read'
    WHERE patient_id=NEW.patient_id AND interaction_key='offer:'||NEW.id RETURNING sender_id INTO lane;
  -- A decision also belongs in the incoming staff inbox and at its actual
  -- position in a long conversation. It never has a second set of controls.
  IF lane IS NOT NULL AND NEW.decision_channel IS NOT NULL THEN
    PERFORM publish_patient_interaction(NEW.patient_id,'decision:'||NEW.id,lane,
      jsonb_build_object('kind','activity','title',label,'startTime',NEW.start_time,
                         'channel',NEW.decision_channel),true,NEW.decided_at);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sync_offer_card ON appointment_offers;
CREATE TRIGGER sync_offer_card AFTER INSERT OR UPDATE OF status ON appointment_offers
  FOR EACH ROW EXECUTE FUNCTION sync_offer_card();

-- No mail or push on backfill. Do not copy historic correspondence.
SELECT publish_offer_card(o) FROM appointment_offers o
  JOIN appointments a ON a.offer_id=o.id AND a.patient_id=o.patient_id
  WHERE o.status='pending' AND o.start_time>now();

CREATE OR REPLACE FUNCTION stamp_patient_interaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.interaction_updated_at := clock_timestamp();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS stamp_patient_interaction ON messages;
CREATE TRIGGER stamp_patient_interaction BEFORE INSERT OR UPDATE OF interaction ON messages
  FOR EACH ROW WHEN (NEW.interaction IS NOT NULL) EXECUTE FUNCTION stamp_patient_interaction();

-- NOTIFY is delivered after commit. No message content goes through the socket.
CREATE OR REPLACE FUNCTION notify_patient_interaction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.interaction IS NOT NULL AND (TG_OP='INSERT' OR OLD.interaction IS DISTINCT FROM NEW.interaction) THEN
    PERFORM pg_notify('patient_interaction_change',json_build_object(
      'patient',NEW.patient_id,'doctor',CASE WHEN NEW.sender_type='doctor' THEN NEW.sender_id ELSE NEW.recipient_doctor_id END
    )::text);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS notify_patient_interaction ON messages;
CREATE TRIGGER notify_patient_interaction AFTER INSERT OR UPDATE OF interaction ON messages
  FOR EACH ROW EXECUTE FUNCTION notify_patient_interaction();
COMMIT;
