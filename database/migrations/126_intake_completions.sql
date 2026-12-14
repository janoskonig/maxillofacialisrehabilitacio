BEGIN;
SET LOCAL lock_timeout = '5s';

-- A várólista kézi korrekciója. A megjelölés ideje nem ellátási dátum.
-- Gyorsfelvétel esetén nincs epizód. Egy később indított epizód új sor.
CREATE TABLE IF NOT EXISTS public.intake_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL REFERENCES public.patients(id) ON DELETE CASCADE,
  episode_id uuid REFERENCES public.patient_episodes(id) ON DELETE CASCADE,
  marked_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  marked_by uuid NOT NULL,
  restored_at timestamptz,
  restored_by uuid,
  CHECK ((restored_at IS NULL) = (restored_by IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS intake_completions_episode
  ON public.intake_completions (patient_id, episode_id)
  WHERE restored_at IS NULL AND episode_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS intake_completions_registration
  ON public.intake_completions (patient_id)
  WHERE restored_at IS NULL AND episode_id IS NULL;
CREATE INDEX IF NOT EXISTS intake_completions_history
  ON public.intake_completions (patient_id, marked_at DESC);
COMMIT;
