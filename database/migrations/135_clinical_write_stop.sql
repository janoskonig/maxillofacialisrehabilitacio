-- Reversible emergency stop. Changing this one row also covers old app instances.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.clinical_write_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  paused boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  changed_by text NOT NULL DEFAULT session_user
);
INSERT INTO public.clinical_write_control(singleton) VALUES (true)
  ON CONFLICT (singleton) DO NOTHING;
REVOKE ALL ON public.clinical_write_control FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.stamp_clinical_write_control() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.changed_at := clock_timestamp();
  NEW.changed_by := session_user;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER stamp_clinical_write_control BEFORE UPDATE ON public.clinical_write_control
FOR EACH ROW EXECUTE FUNCTION public.stamp_clinical_write_control();

CREATE OR REPLACE FUNCTION public.guard_clinical_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  stopped boolean;
BEGIN
  -- FOR SHARE is held until the writing transaction finishes. The switch UPDATE
  -- must wait for all admitted writers. Under repeatable read an old snapshot
  -- cannot bypass the lock after a switch (PostgreSQL aborts that transaction).
  SELECT paused INTO stopped FROM public.clinical_write_control WHERE singleton FOR SHARE;
  IF stopped IS DISTINCT FROM false
     OR current_setting('maxrehab.clinical_read_only', true) = 'on' THEN
    RAISE EXCEPTION 'Clinical writes are paused' USING ERRCODE = 'PCL01';
  END IF;
  RETURN NULL; -- statement trigger
END $$;

-- Include legacy tables and direct writes to partitions. Never attach a trigger
-- to an extension-owned table. Review this list when adding a new public table.
DO $$
DECLARE
  tab record;
  events text;
  user_columns text;
BEGIN
  FOR tab IN
    SELECT c.oid, c.relname FROM pg_class c
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
      AND c.relname NOT IN ('clinical_write_control','node_migrations')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
          AND d.objid = c.oid AND d.deptype = 'e'
      )
    ORDER BY c.relname
  LOOP
    events := 'INSERT OR UPDATE OR DELETE OR TRUNCATE';
    IF tab.relname IN ('patient_data_access_log','activity_logs','audit_events','message_audit_events',
                       'outbound_email_log') THEN
      -- Access and download audit trails must remain appendable.
      events := 'UPDATE OR DELETE OR TRUNCATE';
    ELSIF tab.relname = 'patient_portal_tokens' THEN
      -- Authentication needs to create and consume short-lived tokens.
      events := 'DELETE OR TRUNCATE';
    ELSIF tab.relname = 'users' THEN
      -- Only the login timestamp is writable. Never allow a role or password change.
      SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO user_columns
        FROM pg_attribute WHERE attrelid = tab.oid AND attnum > 0 AND NOT attisdropped
          AND attname <> 'last_login' AND attgenerated = '';
      events := format('INSERT OR DELETE OR TRUNCATE OR UPDATE OF %s', user_columns);
    END IF;
    EXECUTE format('CREATE OR REPLACE TRIGGER clinical_write_stop BEFORE %s ON public.%I
                     FOR EACH STATEMENT EXECUTE FUNCTION public.guard_clinical_write()', events, tab.relname);
  END LOOP;
END $$;
COMMIT;
