BEGIN;
SET LOCAL lock_timeout = '5s';

-- Recheck the preference in the same transaction as the message. A portal
-- load or reminder job may have started before the patient opted out.
CREATE OR REPLACE FUNCTION public.guard_questionnaire_chat()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  enabled boolean;
BEGIN
  SELECT NOT p.kerdoiv_emlekezteto_tiltva AND p.halal_datum IS NULL INTO enabled
    FROM public.patients p WHERE p.id = NEW.patient_id FOR SHARE;
  IF enabled IS NOT TRUE THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS guard_questionnaire_chat ON public.messages;
CREATE TRIGGER guard_questionnaire_chat BEFORE INSERT ON public.messages
  FOR EACH ROW WHEN (
    (NEW.interaction->>'kind' IN ('ohip', 'self_fill') AND NEW.interaction->>'status' = 'pending')
    OR starts_with(NEW.interaction_key, 'reminder:ohip:')
    OR starts_with(NEW.interaction_key, 'reminder:self_fill:')
  ) EXECUTE FUNCTION public.guard_questionnaire_chat();

-- Retain the history without labelling the patient as having filled in the
-- form. A subsequent opt-in may reopen the same episode and timepoint.
CREATE OR REPLACE FUNCTION public.retire_questionnaire_chat()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.messages SET
    interaction_key = 'history:' || id,
    interaction = (interaction - 'action' - 'actionLabel' - 'href') ||
      jsonb_build_object('status', 'closed', 'decidedAt', clock_timestamp()),
    message = message || ' · Lezárva',
    read_at = COALESCE(read_at, statement_timestamp()), delivery_status = 'read'
  WHERE patient_id = NEW.id AND interaction_key IS NOT NULL
    AND interaction->>'kind' IN ('ohip', 'self_fill') AND interaction->>'status' = 'pending';
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS retire_questionnaire_chat ON public.patients;
CREATE TRIGGER retire_questionnaire_chat AFTER UPDATE OF kerdoiv_emlekezteto_tiltva ON public.patients
  FOR EACH ROW WHEN (NEW.kerdoiv_emlekezteto_tiltva IS TRUE
                      AND OLD.kerdoiv_emlekezteto_tiltva IS DISTINCT FROM TRUE)
  EXECUTE FUNCTION public.retire_questionnaire_chat();
COMMIT;
