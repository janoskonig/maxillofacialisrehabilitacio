BEGIN;

-- One short-lived manual retry per failed recipient. No mail body, address,
-- patient name or approval link. A cancelled visit may no longer have a row.
CREATE TABLE IF NOT EXISTS appointment_notification_retries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  staff_role text NOT NULL,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  dentist_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  slot_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cancel', 'move', 'offer', 'replace')),
  recipient text NOT NULL CHECK (recipient IN ('patient', 'dentist')),
  fingerprint text NOT NULL,
  old_start timestamptz,
  new_start timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  CHECK ((kind = 'cancel') = (new_start IS NULL)),
  CHECK ((kind = 'offer') = (old_start IS NULL))
);
CREATE INDEX IF NOT EXISTS appointment_notification_retries_expiry
  ON appointment_notification_retries (expires_at);

COMMIT;
