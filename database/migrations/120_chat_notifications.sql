BEGIN;
SET LOCAL lock_timeout = '5s';

-- Csak az ezt kérő INSERT készít feladatokat. A korábbi szerverpéldányok,
-- importok és egyéb üzenetforrások működése a migrációtól nem változik.
ALTER TABLE public.messages ADD COLUMN IF NOT EXISTS queue_notifications boolean NOT NULL DEFAULT false;
ALTER TABLE public.doctor_messages ADD COLUMN IF NOT EXISTS queue_notifications boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.chat_notification_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL CHECK (channel IN ('doctor','patient')),
  message_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  medium text NOT NULL CHECK (medium IN ('email','push')),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','sent','skipped','partial','failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (channel, message_id, recipient_id, medium)
);
CREATE INDEX IF NOT EXISTS chat_notification_ready ON public.chat_notification_outbox (available_at, id)
  WHERE status IN ('queued','processing');

CREATE OR REPLACE FUNCTION public.enqueue_chat_notifications()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  target_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'doctor_messages' THEN
    INSERT INTO public.chat_notification_outbox (channel, message_id, recipient_id, medium)
    SELECT 'doctor', NEW.id, u.id, n.medium
      FROM public.users u CROSS JOIN (VALUES ('email'), ('push')) AS n(medium)
      WHERE u.active AND u.id <> NEW.sender_id AND (
        (NEW.group_id IS NULL AND u.id = NEW.recipient_id)
        OR EXISTS (
          SELECT 1 FROM public.doctor_message_group_participants gm
          WHERE gm.group_id = NEW.group_id AND gm.user_id = u.id
        )
      )
      ON CONFLICT DO NOTHING;
  ELSE
    IF NEW.sender_type = 'doctor' THEN
      target_id := NEW.patient_id;
    ELSE
      target_id := NEW.recipient_doctor_id;
      IF target_id IS NULL THEN
        SELECT u.id INTO target_id FROM public.users u
          WHERE u.active AND u.role = 'admin' ORDER BY u.id LIMIT 1;
      END IF;
    END IF;
    IF target_id IS NOT NULL THEN
      INSERT INTO public.chat_notification_outbox (channel, message_id, recipient_id, medium)
      VALUES ('patient', NEW.id, target_id, 'email'), ('patient', NEW.id, target_id, 'push')
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS enqueue_chat_notifications ON public.messages;
CREATE TRIGGER enqueue_chat_notifications AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.queue_notifications)
  EXECUTE FUNCTION public.enqueue_chat_notifications();
DROP TRIGGER IF EXISTS enqueue_chat_notifications ON public.doctor_messages;
CREATE TRIGGER enqueue_chat_notifications AFTER INSERT ON public.doctor_messages
  FOR EACH ROW WHEN (NEW.queue_notifications)
  EXECUTE FUNCTION public.enqueue_chat_notifications();

COMMIT;
