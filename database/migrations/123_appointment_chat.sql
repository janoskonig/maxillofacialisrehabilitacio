BEGIN;
SET LOCAL lock_timeout='5s';

-- Bookings enter the chat at the two patient-facing booking entry points.
-- An INSERT trigger would also announce imports and internal slot projections.
CREATE OR REPLACE FUNCTION publish_appointment_chat(
  a appointments, event_kind text, by_patient boolean DEFAULT false,
  previous_start timestamptz DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  slot record;
  title text;
  details text;
  event_key text;
  data jsonb;
BEGIN
  IF a.approval_status IN ('pending','rejected') OR a.is_chain_reservation
     OR (a.appointment_status IS NOT NULL AND event_kind <> 'repeat')
     OR NOT EXISTS (SELECT 1 FROM patients WHERE id=a.patient_id AND halal_datum IS NULL)
     OR EXISTS (SELECT 1 FROM retrospective_appointment_records WHERE appointment_id=a.id)
  THEN RETURN NULL; END IF;

  SELECT s.start_time, s.user_id, u.doktor_neve, s.cim, s.teremszam
    INTO slot FROM available_time_slots s JOIN users u ON u.id=s.user_id
    WHERE s.id=a.time_slot_id;
  IF NOT FOUND OR (event_kind <> 'repeat' AND slot.start_time <= clock_timestamp()) THEN RETURN NULL; END IF;

  -- A projection with no patient notification is not a public appointment.
  -- A normal booking may also have an intent, so look for its actual card.
  IF event_kind NOT IN ('booked','repeat') AND NOT by_patient
     AND a.approval_status IS DISTINCT FROM 'approved' AND a.created_by <> 'patient-portal'
     AND (a.created_via IN ('migration','google_import') OR a.slot_intent_id IS NOT NULL)
     AND NOT EXISTS (
       SELECT 1 FROM messages m WHERE m.patient_id=a.patient_id
         AND m.interaction->>'appointmentId'=a.id::text
         AND m.interaction->>'kind'='appointment' AND m.interaction->>'status' IS NULL
     )
  THEN RETURN NULL; END IF;

  CASE event_kind
    WHEN 'booked' THEN title := 'Időpont lefoglalva';
    WHEN 'rescheduled' THEN
      title := 'Időpont módosítva';
      details := 'Korábbi időpont · ' || to_char(previous_start AT TIME ZONE 'Europe/Budapest','YYYY.MM.DD. HH24:MI');
    WHEN 'cancelled' THEN
      title := CASE WHEN by_patient THEN 'A páciens lemondta az időpontot' ELSE 'A rendelő lemondta az időpontot' END;
    WHEN 'reminder' THEN title := 'Időpont-emlékeztető';
    WHEN 'repeat' THEN
      title := 'Új időpont szükséges';
      details := 'A vizitet meg kell ismételni. A rendelő új időpontot ajánl majd.';
    ELSE RAISE EXCEPTION 'Unknown patient-facing appointment event';
  END CASE;

  -- Supersede the old card without rewriting the actual acceptance or its date.
  -- A cancelled row may later be reused even for a different patient.
  IF event_kind IN ('cancelled','rescheduled') THEN
    UPDATE messages SET
      interaction=(interaction-'action'-'actionLabel'-'href') || jsonb_build_object('status',event_kind),
      message=message || CASE WHEN event_kind='cancelled' THEN ' · Lemondva' ELSE ' · Módosítva' END
    WHERE patient_id=a.patient_id AND interaction->>'appointmentId'=a.id::text
      AND ((interaction->>'kind'='offer' AND interaction->>'status'='approved')
        OR (interaction->>'kind'='appointment' AND interaction->>'status' IS NULL));
  END IF;

  event_key := 'appointment:' || a.id || ':' || event_kind || ':' ||
    CASE WHEN event_kind='reminder' THEN a.time_slot_id::text || ':' || extract(epoch FROM slot.start_time)::text
         ELSE pg_current_xact_id()::text END;
  data := jsonb_build_object(
    'kind','appointment', 'appointmentId',a.id, 'title',title, 'description',details,
    'startTime',slot.start_time, 'dentistName',slot.doktor_neve, 'appointmentType',a.appointment_type,
    'cim',slot.cim, 'teremszam',slot.teremszam);
  IF event_kind='cancelled' THEN
    data := data || jsonb_build_object('status','cancelled');
  ELSE
    data := data || jsonb_build_object('action','appointments','actionLabel','Időpontjaim','href','/patient-portal/appointments');
  END IF;
  RETURN publish_patient_interaction(a.patient_id,event_key,slot.user_id,data,by_patient);
END $$;

CREATE OR REPLACE FUNCTION sync_appointment_chat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Offer decisions (including moves to the next alternative) have their own history.
  IF OLD.approval_status IN ('pending','rejected') THEN RETURN NULL; END IF;
  IF TG_OP='UPDATE' AND NEW.appointment_status='unsuccessful'
     AND NEW.attempt_failed_at IS DISTINCT FROM OLD.attempt_failed_at THEN
    PERFORM publish_appointment_chat(NEW,'repeat');
  ELSIF OLD.appointment_status IS NULL THEN
    IF TG_OP='DELETE' THEN
      PERFORM publish_appointment_chat(OLD,'cancelled');
    ELSIF NEW.appointment_status IN ('cancelled_by_doctor','cancelled_by_patient') THEN
      PERFORM publish_appointment_chat(OLD,'cancelled',NEW.appointment_status='cancelled_by_patient');
    ELSIF NEW.time_slot_id <> OLD.time_slot_id AND OLD.patient_id=NEW.patient_id THEN
      PERFORM publish_appointment_chat(NEW,'rescheduled',false,
        (SELECT start_time FROM available_time_slots WHERE id=OLD.time_slot_id));
    END IF;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sync_appointment_chat ON appointments;
CREATE TRIGGER sync_appointment_chat AFTER UPDATE OF appointment_status,time_slot_id OR DELETE ON appointments
  FOR EACH ROW EXECUTE FUNCTION sync_appointment_chat();

-- Calendar edits can change the time or address without changing the slot ID.
CREATE OR REPLACE FUNCTION sync_appointment_slot_chat() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM publish_appointment_chat(a,'rescheduled',false,OLD.start_time)
    FROM appointments a WHERE a.time_slot_id=NEW.id AND a.appointment_status IS NULL;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS sync_appointment_slot_chat ON available_time_slots;
CREATE TRIGGER sync_appointment_slot_chat AFTER UPDATE OF start_time,user_id,cim,teremszam ON available_time_slots
  FOR EACH ROW WHEN (OLD.state='booked' AND NEW.state='booked' AND
    (OLD.start_time,OLD.user_id,OLD.cim,OLD.teremszam) IS DISTINCT FROM
    (NEW.start_time,NEW.user_id,NEW.cim,NEW.teremszam))
  EXECUTE FUNCTION sync_appointment_slot_chat();

-- A cascading delete removes the slot before the appointment DELETE hook
-- can read its date. Capture it once while the original slot is still visible.
CREATE OR REPLACE FUNCTION cancel_patient_chat_for_deleted_slot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM publish_appointment_chat(a, 'cancelled')
    FROM appointments a WHERE a.time_slot_id=OLD.id AND a.appointment_status IS NULL;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS cancel_patient_chat_for_deleted_slot ON available_time_slots;
CREATE TRIGGER cancel_patient_chat_for_deleted_slot BEFORE DELETE ON available_time_slots
  FOR EACH ROW EXECUTE FUNCTION cancel_patient_chat_for_deleted_slot();

COMMIT;
