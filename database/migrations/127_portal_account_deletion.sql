BEGIN;

-- Self-service deletion retains a restricted patient record with no contact data.
-- This is a terminal state, not a selectable intake stage.
ALTER TABLE patients DROP CONSTRAINT IF EXISTS patients_intake_status_check;
ALTER TABLE patients ADD CONSTRAINT patients_intake_status_check
  CHECK (intake_status IN ('JUST_REGISTERED', 'NEEDS_TRIAGE', 'TRIAGED', 'IN_CARE', 'DELETED'));

COMMIT;
