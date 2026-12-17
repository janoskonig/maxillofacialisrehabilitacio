-- Existing assignments, closures and simultaneous open episodes stay intact.
BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE patient_episodes ALTER COLUMN reason DROP NOT NULL,
  ALTER COLUMN chief_complaint DROP NOT NULL;
ALTER TABLE patient_episodes DROP CONSTRAINT IF EXISTS patient_episodes_reason_check;
ALTER TABLE patient_episodes ADD CONSTRAINT patient_episodes_reason_check CHECK
  (reason IN ('traumás sérülés','veleszületett rendellenesség','onkológiai kezelés utáni állapot','MRONJ'));
ALTER TABLE stage_catalog DROP CONSTRAINT IF EXISTS stage_catalog_reason_check;
ALTER TABLE stage_catalog ADD CONSTRAINT stage_catalog_reason_check CHECK
  (reason IN ('traumás sérülés','veleszületett rendellenesség','onkológiai kezelés utáni állapot','MRONJ'));
ALTER TABLE care_pathways DROP CONSTRAINT IF EXISTS care_pathways_reason_check;
ALTER TABLE care_pathways ADD CONSTRAINT care_pathways_reason_check CHECK
  (reason IN ('traumás sérülés','veleszületett rendellenesség','onkológiai kezelés utáni állapot','MRONJ'));
ALTER TABLE patient_anamnesis DROP CONSTRAINT IF EXISTS patient_anamnesis_kezelesre_erkezes_indoka_check;
ALTER TABLE patient_anamnesis ADD CONSTRAINT patient_anamnesis_kezelesre_erkezes_indoka_check CHECK
  (kezelesre_erkezes_indoka IN ('traumás sérülés','veleszületett rendellenesség','onkológiai kezelés utáni állapot','nincs beutaló','MRONJ'));
INSERT INTO stage_catalog(code,reason,label_hu,order_index,is_terminal)
VALUES ('STAGE_0','MRONJ','Első konzultációra vár',0,false),
       ('STAGE_1','MRONJ','Vizsgálat és dokumentáció',1,false),
       ('STAGE_2','MRONJ','Tervezés és árajánlat',2,false),
       ('STAGE_3','MRONJ','Finanszírozás és előkészítés',3,false),
       ('STAGE_4','MRONJ','Sebészi fázis',4,false),
       ('STAGE_5','MRONJ','Protetikai fázis',5,false),
       ('STAGE_6','MRONJ','Átadás',6,false),
       ('STAGE_7','MRONJ','Gondozás',7,true)
ON CONFLICT(code,reason) DO NOTHING;

-- Adding or resuming an episode obtains the same patient lock as clinical writes.
-- Existing duplicates may still be selected and treated independently.
CREATE OR REPLACE FUNCTION prevent_parallel_episode_opening() RETURNS trigger AS $$
BEGIN
  IF NEW.status='open' AND (TG_OP='INSERT' OR OLD.status<>'open' OR OLD.patient_id<>NEW.patient_id) THEN
    PERFORM id FROM patients WHERE id=NEW.patient_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM patient_episodes WHERE patient_id=NEW.patient_id AND status='open' AND id<>NEW.id) THEN
      RAISE EXCEPTION 'A betegnek már van aktív epizódja' USING ERRCODE='23505', CONSTRAINT='episode_already_open';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS prevent_parallel_episode_opening ON patient_episodes;
CREATE TRIGGER prevent_parallel_episode_opening BEFORE INSERT OR UPDATE OF patient_id,status ON patient_episodes
  FOR EACH ROW EXECUTE FUNCTION prevent_parallel_episode_opening();

-- A prosthesis keeps its original construction episode. A repair belongs to
-- the active course of care. Repeated repairs are identified by their case.
ALTER TABLE prosthesis_repair_cases DROP CONSTRAINT IF EXISTS prosthesis_repair_cases_episode_id_key;
ALTER TABLE prosthesis_repair_cases ALTER COLUMN baseline_state_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS repair_cases_episode_prosthesis ON prosthesis_repair_cases(episode_id,prosthesis_id);

CREATE OR REPLACE FUNCTION check_repair_context() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM patient_episodes pe
    JOIN prosthesis_episode_links l ON l.episode_id=pe.id AND l.prosthesis_id=NEW.prosthesis_id
    JOIN prostheses p ON p.id=l.prosthesis_id AND p.patient_id=pe.patient_id
    JOIN prosthesis_clinical_events e ON e.id=NEW.opened_event_id AND e.patient_id=pe.patient_id
      AND e.episode_id=pe.id AND e.prosthesis_id=p.id AND e.kind='repair_opened'
    WHERE pe.id=NEW.episode_id AND pe.patient_id=NEW.patient_id AND pe.status='open') THEN
    RAISE EXCEPTION 'A javítás beteg-, epizód- vagy pótláskapcsolata érvénytelen' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS check_repair_context ON prosthesis_repair_cases;
CREATE TRIGGER check_repair_context BEFORE INSERT ON prosthesis_repair_cases
  FOR EACH ROW EXECUTE FUNCTION check_repair_context();

-- Keep the (episode_id,prosthesis_id) key. "repair" refers to an appliance
-- made earlier. Repairs of a current construction use the existing link.
CREATE OR REPLACE FUNCTION validate_episode_prosthesis_link() RETURNS trigger AS $$
DECLARE p prostheses%ROWTYPE; owner UUID;
BEGIN
  SELECT patient_id INTO owner FROM patient_episodes WHERE id=NEW.episode_id AND status='open' FOR UPDATE;
  SELECT * INTO p FROM prostheses WHERE id=NEW.prosthesis_id;
  IF owner IS NULL OR p.id IS NULL OR owner<>p.patient_id OR (NEW.jaw IS NOT NULL AND NEW.jaw<>p.jaw) THEN
    RAISE EXCEPTION 'Ellenőrizd az aktív epizódot, a beteget és az állcsontot.' USING ERRCODE='23514';
  END IF;
  NEW.jaw:=p.jaw;
  IF NEW.purpose='construction' AND (p.origin<>'local' OR p.episode_id IS DISTINCT FROM NEW.episode_id) THEN
    RAISE EXCEPTION 'A pótlás másik ellátásban készült.' USING ERRCODE='23514';
  END IF;
  IF NEW.purpose='repair' AND p.episode_id=NEW.episode_id THEN
    RAISE EXCEPTION 'A készítési kapcsolatot meg kell őrizni.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION link_episode_prosthesis() RETURNS trigger AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM prosthesis_episode_links l JOIN patient_episodes e ON e.id=l.episode_id
      WHERE l.prosthesis_id=NEW.id AND (e.patient_id<>NEW.patient_id OR l.jaw<>NEW.jaw)) OR
    (NEW.replaces_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM prostheses p WHERE p.id=NEW.replaces_id
      AND p.patient_id=NEW.patient_id AND p.jaw=NEW.jaw AND p.id<>NEW.id)) THEN
    RAISE EXCEPTION 'A fogpótlás beteg- vagy állcsontkapcsolata hibás.' USING ERRCODE='23514';
  END IF;
  IF NEW.origin='local' AND NEW.episode_id IS NOT NULL THEN
    PERFORM 1 FROM patient_episodes WHERE id=NEW.episode_id FOR UPDATE;
    -- The provisional and definitive device are separate physical objects.
    -- An explicitly identified replacement also has its own identity.
    IF NEW.prosthesis_type NOT IN ('fixed','screw_retained_implant_bridge') AND EXISTS(
      SELECT 1 FROM prostheses p WHERE p.episode_id=NEW.episode_id AND p.jaw=NEW.jaw
        AND p.id<>NEW.id AND p.id IS DISTINCT FROM NEW.replaces_id
        AND p.prosthesis_type NOT IN ('fixed','screw_retained_implant_bridge')
        AND (p.role=NEW.role OR p.role='unknown' OR NEW.role='unknown')
        AND NOT EXISTS(SELECT 1 FROM prostheses r WHERE r.replaces_id=p.id AND r.episode_id=NEW.episode_id)
    ) THEN
      RAISE EXCEPTION 'Ezen az állcsonton ebben a szerepben már van kivehető pótlás.' USING ERRCODE='23514';
    END IF;
  END IF;
  DELETE FROM prosthesis_episode_links WHERE prosthesis_id=NEW.id AND purpose='construction'
    AND (NEW.origin<>'local' OR episode_id IS DISTINCT FROM NEW.episode_id);
  IF NEW.origin='local' AND NEW.episode_id IS NOT NULL THEN
    INSERT INTO prosthesis_episode_links(episode_id,prosthesis_id,purpose,jaw)
      VALUES(NEW.episode_id,NEW.id,'construction',NEW.jaw)
      ON CONFLICT(episode_id,prosthesis_id) DO UPDATE SET jaw=EXCLUDED.jaw;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS link_episode_prosthesis ON prostheses;
CREATE TRIGGER link_episode_prosthesis AFTER INSERT OR UPDATE OF episode_id,origin,jaw,patient_id,prosthesis_type,role,replaces_id ON prostheses
  FOR EACH ROW EXECUTE FUNCTION link_episode_prosthesis();
COMMENT ON TABLE prosthesis_episode_links IS 'Construction provenance or repair of an earlier device. The individual repairs belong to prosthesis_repair_cases.';

-- Historical closures have no invented result. New decisions freeze the reviewed
-- goals together with the existing clinical event, actor and date.
ALTER TABLE clinical_episode_closures ADD COLUMN IF NOT EXISTS outcome TEXT CHECK(outcome IN ('full','partial','failed'));
ALTER TABLE clinical_episode_closures ADD COLUMN IF NOT EXISTS goal_outcomes JSONB CHECK(jsonb_typeof(goal_outcomes)='array');
CREATE OR REPLACE FUNCTION guard_prosthesis_episode_closure() RETURNS trigger AS $$
BEGIN
  IF NEW.status='closed' AND OLD.status IS DISTINCT FROM 'closed'
    AND NOT EXISTS(SELECT 1 FROM patients WHERE id=NEW.patient_id AND halal_datum IS NOT NULL)
    AND (EXISTS(SELECT 1 FROM prosthesis_episode_links WHERE episode_id=NEW.id)
      OR EXISTS(SELECT 1 FROM prostheses WHERE episode_id=NEW.id AND origin='local'))
    AND NOT EXISTS(SELECT 1 FROM clinical_episode_closures c JOIN prosthesis_active_events e ON e.id=c.event_id
      WHERE c.episode_id=NEW.id AND e.episode_id=NEW.id AND e.patient_id=NEW.patient_id AND e.kind='episode_closed'
        AND c.outcome IS NOT NULL AND jsonb_array_length(c.goal_outcomes)>0
        AND e.occurred_on=(NEW.closed_at AT TIME ZONE 'Europe/Budapest')::date) THEN
    RAISE EXCEPTION 'A lezáráshoz erősítsd meg a kezelési célok eredményét.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
COMMIT;
