BEGIN;
SET LOCAL lock_timeout='5s';
-- The request is already in messages. Keep its original text/attachment
-- context and mark that same item complete, never send a second request.
CREATE OR REPLACE FUNCTION document_request_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='done' THEN
    UPDATE messages SET interaction=jsonb_strip_nulls(jsonb_build_object(
        'kind','document','title','Dokumentum beérkezett','status','completed',
        'description',NEW.title,'decidedAt',NEW.completed_at)),
      read_at=COALESCE(read_at,now()),delivery_status='read'
      WHERE id=NEW.source_message_id AND patient_id=NEW.assignee_patient_id
        AND sender_type='doctor' AND interaction IS NULL;
  ELSIF TG_OP='INSERT' AND NEW.status='open' THEN
    PERFORM pg_notify('patient_interaction_change',json_build_object(
      'patient',NEW.assignee_patient_id,'doctor',NEW.created_by_user_id
    )::text);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS document_request_receipt ON user_tasks;
CREATE TRIGGER document_request_receipt AFTER INSERT OR UPDATE OF status ON user_tasks
  FOR EACH ROW WHEN (NEW.assignee_kind='patient' AND NEW.task_type='document_upload'
                      AND NEW.source_message_id IS NOT NULL)
  EXECUTE FUNCTION document_request_receipt();
COMMIT;
