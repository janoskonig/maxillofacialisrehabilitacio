-- An episode owns one confirmed OHIP follow-up clock, independent of clinical closure.
-- Never start a new clock from a stage transition or reassign a historical response.
BEGIN;
SET LOCAL lock_timeout='5s';
CREATE TABLE IF NOT EXISTS ohip14_episode_anchors (
  episode_id uuid PRIMARY KEY REFERENCES patient_episodes(id) ON DELETE CASCADE,
  delivery_date date NOT NULL,
  suggested_date date,
  override_reason text,
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot) = 'object'),
  origin text NOT NULL DEFAULT 'clinician' CHECK (origin IN ('clinician', 'legacy')),
  confirmed_by uuid REFERENCES users(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((origin = 'legacy') = (confirmed_by IS NULL)),
  CHECK (origin = 'legacy' OR delivery_date = suggested_date AND suggested_date IS NOT NULL
         OR NULLIF(btrim(override_reason), '') IS NOT NULL),
  CHECK (delivery_date <= (confirmed_at AT TIME ZONE 'Europe/Budapest')::date)
);
-- Freeze only series that were already underway. Reproduce the old rule
-- (latest STAGE_6, otherwise earliest STAGE_7) as of the first T1+ answer.
-- A later repair or a later episode must not move this historical date.
WITH started AS (
  SELECT patient_id, episode_id, min(completed_at) AS started_at
    FROM ohip14_responses WHERE episode_id IS NOT NULL AND timepoint IN ('T1','T2','T3','T4','T5')
   GROUP BY patient_id, episode_id
)
INSERT INTO ohip14_episode_anchors(episode_id, delivery_date, origin, source_snapshot)
SELECT e.id, (s.at AT TIME ZONE 'Europe/Budapest')::date, 'legacy',
       jsonb_build_object('stageEventId',s.id,'stageCode',s.stage_code,'at',s.at,'startedAt',r.started_at)
  FROM started r
  JOIN patient_episodes e ON e.id=r.episode_id AND e.patient_id=r.patient_id
  JOIN LATERAL (
    SELECT id, at, stage_code FROM stage_events
     WHERE episode_id=e.id AND patient_id=e.patient_id AND stage_code IN ('STAGE_6','STAGE_7')
       AND at <= r.started_at AND at <= now()
     ORDER BY stage_code, CASE WHEN stage_code='STAGE_6' THEN at END DESC, at ASC, id
     LIMIT 1
  ) s ON true
ON CONFLICT (episode_id) DO NOTHING;
DROP TRIGGER IF EXISTS immutable_clinical_record ON ohip14_episode_anchors;
CREATE TRIGGER immutable_clinical_record BEFORE UPDATE ON ohip14_episode_anchors
  FOR EACH ROW EXECUTE FUNCTION immutable_clinical_record();
CREATE INDEX IF NOT EXISTS ohip_reminder_episode_window
  ON ohip_reminder_log (patient_id, episode_id, timepoint, sent_at DESC);
COMMIT;
