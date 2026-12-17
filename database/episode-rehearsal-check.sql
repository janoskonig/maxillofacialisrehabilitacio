-- After 129–135 and two complete inventory runs on the same restored copy.
-- No clinical writes or manual decisions between those runs. Counts only.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '3s';

WITH expected(name) AS (
  VALUES ('129_rehabilitation_episodes.sql'), ('130_guided_exams.sql'),
         ('131_ohip_episode_anchor.sql'), ('132_episode_source_ledger.sql'),
         ('133_portal_habits.sql'), ('134_patient_merge_archive.sql'), ('135_clinical_write_stop.sql')
), checks(label, failures) AS (
  SELECT 'Hiányzó migráció', count(*) FROM expected x
    WHERE NOT EXISTS (SELECT 1 FROM node_migrations m WHERE m.name=x.name)
  UNION ALL SELECT 'Eltérő számú teljes futás', (count(DISTINCT run_id)<>2)::int
    FROM episode_inventory_batches
  UNION ALL SELECT 'Hiányzó vagy eltérő betegleltár', count(*) FROM (
    SELECT p.id FROM patients p LEFT JOIN episode_inventory_batches b ON b.patient_id=p.id
    GROUP BY p.id HAVING count(b.run_id)<>2 OR count(DISTINCT b.fingerprint)<>1
      OR count(DISTINCT b.rule_version)<>1 OR count(DISTINCT b.by_source)<>1
      OR max(b.total)<>(SELECT count(*) FROM episode_source_inventory s WHERE s.patient_id=p.id)
  ) q
  UNION ALL SELECT 'Hibás forrás', count(*) FROM episode_source_inventory WHERE classification='invalid'
  UNION ALL SELECT 'Hiányzó vagy hibás eredeti döntés', count(*) FROM episode_source_inventory s
    LEFT JOIN episode_source_decisions d ON d.source_id=s.id AND d.previous_id IS NULL
    LEFT JOIN patient_episodes e ON e.id=d.episode_id AND e.patient_id=s.patient_id
    WHERE d.id IS NULL OR d.patient_id<>s.patient_id OR d.decision<>s.classification
      OR (s.classification<>'proven' AND d.episode_id IS NOT NULL)
      OR (s.classification='proven' AND (e.id IS NULL OR d.episode_id IS DISTINCT FROM s.original_episode_id))
  UNION ALL SELECT 'Nem várt kézi döntés', count(*) FROM episode_source_decisions WHERE previous_id IS NOT NULL
  UNION ALL SELECT 'Kimaradt korábbi vizsgálat', count(*) FROM episode_clinical_reviews r
    WHERE NOT EXISTS (SELECT 1 FROM legacy_clinical_review_refs l WHERE l.review_id=r.id)
  UNION ALL SELECT 'Hibás dokumentumcsomag', count(*) FROM clinical_document_packages
    WHERE archive IS NULL OR encode(sha256(archive),'hex') IS DISTINCT FROM sha256
  UNION ALL SELECT 'Írásvédelem nélküli alkalmazástábla', count(*) FROM pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
      AND c.relname NOT IN ('clinical_write_control','node_migrations')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass
        AND d.objid=c.oid AND d.deptype='e')
      AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid
        AND t.tgname='clinical_write_stop' AND t.tgenabled IN ('O','A')
        AND t.tgfoid='public.guard_clinical_write()'::regprocedure)
)
SELECT label AS ellenorzes, failures AS hibak FROM checks ORDER BY label;

SELECT classification AS besorolas, issue AS ok, count(*) AS tetelek,
       count(DISTINCT patient_id) AS betegek
  FROM episode_source_inventory GROUP BY classification, issue ORDER BY classification, issue;
ROLLBACK;
