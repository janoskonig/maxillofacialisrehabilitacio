-- PostgreSQL, state 128 and later. No patient-level output, persistent objects
-- or writes. Run from psql -X -v ON_ERROR_STOP=1 against the isolated copy.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '120s';
SET LOCAL lock_timeout = '3s';

WITH
allowed(reason) AS (
  VALUES ('traumás sérülés'),('veleszületett rendellenesség'),('onkológiai kezelés utáni állapot'),('MRONJ')
),
legacy_patient AS (
  SELECT patient_id FROM patient_anamnesis
  WHERE kezelesre_erkezes_indoka IS NOT NULL OR radioterapia IS NOT NULL
    OR chemoterapia IS NOT NULL OR dohanyzas_szam IS NOT NULL OR alkoholfogyasztas IS NOT NULL
    OR tnm_staging IS NOT NULL OR diagnozis IS NOT NULL
  UNION
  SELECT patient_id FROM patient_dental_status
  WHERE meglevo_fogak IS NOT NULL OR meglevo_implantatumok IS NOT NULL
    OR felso_fogpotlas_van IS NOT NULL OR also_fogpotlas_van IS NOT NULL
  UNION
  SELECT patient_id FROM patient_treatment_plans
  WHERE kezelesi_terv_felso IS NOT NULL OR kezelesi_terv_also IS NOT NULL
    OR kezelesi_terv_arcot_erinto IS NOT NULL OR kortorteneti_osszefoglalo IS NOT NULL
),
phase_links AS (
  SELECT a.id, a.patient_id, a.episode_id, w.id AS phase_id, w.episode_id AS phase_episode,
         e.patient_id AS owner_id, a.work_phase_id=w.id AND w.appointment_id=a.id AS reciprocal,
         count(*) OVER (PARTITION BY a.id) AS links
  FROM appointments a
  JOIN episode_work_phases w ON w.id=a.work_phase_id OR w.appointment_id=a.id
  LEFT JOIN patient_episodes e ON e.id=w.episode_id
),
started AS (
  SELECT patient_id, episode_id, min(completed_at) AS started_at
  FROM ohip14_responses
  WHERE episode_id IS NOT NULL AND timepoint IN ('T1','T2','T3','T4','T5')
  GROUP BY patient_id, episode_id
),
report(kategoria, ellenorzes, darab) AS (
  SELECT 'Leltár','Betegek',count(*) FROM patients
  UNION ALL SELECT 'Leltár','Epizódok',count(*) FROM patient_episodes
  UNION ALL SELECT 'Leltár','Aktív epizódok',count(*) FROM patient_episodes WHERE status='open'
  UNION ALL SELECT 'Leltár','Kartonváltozatok',count(*) FROM patient_chart_revisions
  UNION ALL SELECT 'Leltár','Vizsgálatváltozatok',count(*) FROM episode_clinical_reviews
  UNION ALL SELECT 'Leltár','Tervváltozatok',count(*) FROM prosthesis_plan_versions
  UNION ALL SELECT 'Leltár','Kezelési alkalmak',count(*) FROM episode_visits
  UNION ALL SELECT 'Leltár','Időpontok',count(*) FROM appointments
  UNION ALL SELECT 'Leltár','Fogpótlások',count(*) FROM prostheses
  UNION ALL SELECT 'Leltár','Javítási ügyek',count(*) FROM prosthesis_repair_cases
  UNION ALL SELECT 'Leltár','OHIP-válaszok',count(*) FROM ohip14_responses
  UNION ALL SELECT 'Leltár','Kiadott dokumentumcsomagok',count(*) FROM clinical_document_packages

  UNION ALL SELECT 'Hiba','Nem támogatott csoport az epizód, a stádium vagy a betegút táblában',count(*)
    FROM (SELECT reason FROM patient_episodes UNION ALL SELECT reason FROM stage_catalog
          UNION ALL SELECT reason FROM care_pathways) x
    WHERE reason NOT IN (SELECT reason FROM allowed)
  UNION ALL SELECT 'Hiba','Nem támogatott csoport a régi anamnézisben',count(*) FROM patient_anamnesis
    WHERE kezelesre_erkezes_indoka <> 'nincs beutaló' AND kezelesre_erkezes_indoka NOT IN (SELECT reason FROM allowed)
  UNION ALL SELECT 'Hiba','Más beteghez tartozó vagy hibás előzményepizód',count(*) FROM patient_episodes e
    WHERE e.parent_episode_id IS NOT NULL AND (e.id=e.parent_episode_id OR NOT EXISTS
      (SELECT FROM patient_episodes p WHERE p.id=e.parent_episode_id AND p.patient_id=e.patient_id))
  UNION ALL SELECT 'Hiba','Eltérő beteg az időpontban és az epizódban',count(*) FROM appointments a
    JOIN patient_episodes e ON e.id=a.episode_id WHERE a.patient_id IS DISTINCT FROM e.patient_id
  UNION ALL SELECT 'Hiba','Eltérő beteg vagy ellentmondó epizód az időpont és a munkafázis között',count(*)
    FROM phase_links WHERE owner_id IS NULL OR owner_id IS DISTINCT FROM patient_id
      OR (episode_id IS NOT NULL AND episode_id IS DISTINCT FROM phase_episode)
      OR (episode_id IS NULL AND (reciprocal IS NOT TRUE OR links<>1))
  UNION ALL SELECT 'Hiba','Hibás vizsgálati vagy tervhivatkozás',count(*)
    FROM (SELECT patient_id, episode_id, event_id FROM episode_clinical_reviews
          UNION ALL SELECT patient_id, episode_id, event_id FROM prosthesis_plan_versions) r
    WHERE NOT EXISTS (SELECT FROM patient_episodes e JOIN prosthesis_clinical_events v ON v.episode_id=e.id
                       WHERE e.id=r.episode_id AND e.patient_id=r.patient_id AND v.patient_id=r.patient_id AND v.id=r.event_id)
  UNION ALL SELECT 'Hiba','Ellentmondó beteg, állcsont vagy eredeti epizód a pótlás kapcsolatában',count(*)
    FROM prosthesis_episode_links l JOIN patient_episodes e ON e.id=l.episode_id JOIN prostheses p ON p.id=l.prosthesis_id
    WHERE p.patient_id<>e.patient_id OR l.jaw IS DISTINCT FROM p.jaw
       OR (l.purpose='construction' AND (p.episode_id IS DISTINCT FROM e.id OR p.origin<>'local'))
  UNION ALL SELECT 'Hiba','Más beteghez kapcsolt javítás',count(*) FROM prosthesis_repair_cases r
    JOIN prostheses p ON p.id=r.prosthesis_id LEFT JOIN patient_episodes e ON e.id=r.episode_id
    WHERE p.patient_id<>r.patient_id OR e.patient_id<>r.patient_id
  UNION ALL SELECT 'Hiba','Eltérő beteg az OHIP-válaszban és az epizódban',count(*) FROM ohip14_responses o
    JOIN patient_episodes e ON e.id=o.episode_id WHERE e.patient_id<>o.patient_id

  UNION ALL SELECT 'Egyeztetés','Betegek több aktív epizóddal',count(*) FROM
    (SELECT patient_id FROM patient_episodes WHERE status='open' GROUP BY patient_id HAVING count(*)>1) d
  UNION ALL SELECT 'Egyeztetés','Automatikusan nyitott, még aktív régi epizódok',count(*) FROM patient_episodes
    WHERE status='open' AND auto_created
  UNION ALL SELECT 'Egyeztetés','Zárási idő vagy állapot ellentmondása',count(*) FROM patient_episodes
    WHERE (status='closed')<>(closed_at IS NOT NULL) OR closed_at<opened_at
  UNION ALL SELECT 'Egyeztetés','Korábbi adatokkal rendelkező betegek epizód nélkül',count(*) FROM legacy_patient a
    WHERE NOT EXISTS (SELECT FROM patient_episodes e WHERE e.patient_id=a.patient_id)
  UNION ALL SELECT 'Egyeztetés','Korábbi adatokkal rendelkező betegek epizódhoz kötött vizsgálat nélkül',count(*) FROM legacy_patient a
    WHERE NOT EXISTS (SELECT FROM episode_clinical_reviews r WHERE r.patient_id=a.patient_id)
  UNION ALL SELECT 'Egyeztetés','Epizód nélküli, beteghez kötött időpontok',count(*) FROM appointments
    WHERE patient_id IS NOT NULL AND episode_id IS NULL
  UNION ALL SELECT 'Egyeztetés','Epizód nélküli időpontok közül ugyanazon beteg munkafázisára kölcsönösen hivatkozók',count(*)
    FROM phase_links WHERE episode_id IS NULL AND owner_id=patient_id AND reciprocal AND links=1
  UNION ALL SELECT 'Egyeztetés','Tervszöveges epizódok verziózott terv nélkül',count(*) FROM patient_episodes e
    WHERE coalesce(e.treatment_plan,e.treatment_plan_upper,e.treatment_plan_lower) IS NOT NULL
      AND NOT EXISTS (SELECT FROM prosthesis_plan_versions v WHERE v.episode_id=e.id)
  UNION ALL SELECT 'Egyeztetés','Egyeztetendő eredetű vagy szerepű pótlások',count(*) FROM prostheses
    WHERE mapping_review_required OR origin='unknown' OR role='unknown'
  UNION ALL SELECT 'Egyeztetés','Helyi pótlások igazolt készítési kapcsolat nélkül',count(*) FROM prostheses p
    WHERE origin='local' AND NOT EXISTS (SELECT FROM prosthesis_episode_links l WHERE l.episode_id=p.episode_id
      AND l.prosthesis_id=p.id AND l.purpose='construction')
  UNION ALL SELECT 'Egyeztetés','Javítások epizód vagy érvényes pótláskapcsolat nélkül',count(*) FROM prosthesis_repair_cases r
    WHERE NOT EXISTS (SELECT FROM prosthesis_episode_links l WHERE l.episode_id=r.episode_id AND l.prosthesis_id=r.prosthesis_id)
  UNION ALL SELECT 'Egyeztetés','OHIP-válaszok epizód nélkül',count(*) FROM ohip14_responses WHERE episode_id IS NULL
  UNION ALL SELECT 'Egyeztetés','Megkezdett OHIP-utánkövetések korabeli átadási stádium nélkül',count(*) FROM started r
    WHERE NOT EXISTS (SELECT FROM stage_events s WHERE s.patient_id=r.patient_id AND s.episode_id=r.episode_id
      AND s.stage_code IN ('STAGE_6','STAGE_7') AND s.at<=r.started_at AND s.at<=now())
)
SELECT kategoria, ellenorzes, darab FROM report ORDER BY kategoria, ellenorzes;
ROLLBACK;
