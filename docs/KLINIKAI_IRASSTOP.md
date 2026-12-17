# Klinikai írásstop a 135-ös migráció után

Az írásstop átmeneti üzemmód. Megőrzi a már mentett adatokat, az előzményeket és a kiadott dokumentumokat. A visszaállításhoz szükséges adatbázis- és dokumentummentéseket külön ellenőrizd.

## Leállítás

1. Ellenőrizd az adatbázis nevét, a kiszolgálót és a jogosultságot. A 135-ös migráció egyszeri telepítése után a kapcsoló alaphelyzetben nyitva van. A migrációt először elkülönített másolaton próbáld ki. A telepítés rövid időre az összes érintett táblát zárolja.
2. Tervezett leállításkor előre jelezd a változást a rendelőnek. Szüneteltesd az ütemezett külső folyamatokat és a régi alkalmazáspéldányokat is. Sürgős esetben azonnal kapcsold be a közös adatbázis-zárat, majd ellenőrizd az éppen futó kézbesítéseket és feltöltéseket.
3. Az üzemeltető az ellenőrzött célon futtassa a következő tranzakciót. A visszatérő sorban a `paused` értéke legyen `true`. A `COMMIT` sikeréig folyamatban lehet korábban indult írás. A művelet a kapcsoló sorzárán megvárja az ilyen tranzakciókat.

```sql
SELECT current_database(), current_user, inet_server_addr();
SELECT singleton, paused, changed_at, changed_by FROM public.clinical_write_control;
```

```sql
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE public.clinical_write_control SET paused = true WHERE singleton
RETURNING paused, changed_at, changed_by;
COMMIT;
SELECT paused, changed_at, changed_by FROM public.clinical_write_control WHERE singleton;
```

Ha a zárolás időtúllépéssel megszakad, a kapcsoló korábbi értéke marad érvényben. Adj ki `ROLLBACK`-et, ellenőrizd a nyitott tranzakciókat, és a blokkoló írás befejeződése után próbáld újra. Üres eredmény esetén a kapcsolósor hiányzik. A védelem ilyenkor blokkolja az írásokat. Ellenőrizd a migrációt és az adatbázis jogosultságait.

## Ellenőrzés és hatókör

- Minden frissített példányon ellenőrizd a `GET /api/health` válaszát. A normál leállított állapotban a HTTP-kód 200, `db=true` és `readOnly=true`. 503-as állapotnál az adatbázis vagy a vezérlőtábla ellenőrzése sikertelen. A felület aktív lapjai legfeljebb 30 másodpercenként frissítik a figyelmeztetést. Az adatbázis a sikeres kapcsolás után azonnal véd.
- A bejelentkezés, a betegkarton, a visszarendelések, a korábbi dokumentumok megtekintése, a karton Wide Excel-letöltése és a portál adatexportja elérhető marad a megszokott jogosultságokkal. A belépés időbélyege, a betegportál belépési tokenjei, valamint a hozzáférési, aktivitási, audit- és levélnaplók új bejegyzései továbbra is írhatók.
- A módosító kéréseket a közös API-kezelő HTTP 423 válasszal és `CLINICAL_READ_ONLY` kóddal állítja meg. Ide tartozik a regisztráció, a portál adatbeküldése, az epizód és a korábbi karton szerkesztése, az időpont jóváhagyása, az emlékeztető, a dokumentumot feltöltő beutaló és az új, archiválandó NEAK-csomag kiállítása. A szerkesztőben lévő mentetlen adatokat a rendszer nem küldi be automatikusan a feloldáskor. A felhasználó tartsa nyitva az oldalt, és a folytatás előtt ellenőrizze az adatokat.
- A PostgreSQL `PCL01` hibával utasítja el a védett táblák `INSERT`, `UPDATE`, `DELETE` és `TRUNCATE` műveleteit. Ez a korábbi alkalmazásverziókra, az önálló feladatokra és a közvetlen SQL-írásokra is kiterjed. Az adatbázis-zár a külső FTP-, e-mail-, push- és naptárszolgáltatásokhoz már elküldött kéréseket nem tudja visszavonni. A folyamatban lévő vagy félbeszakadt kézbesítéseket ellenőrizd az ismétlés előtt.
- A `PATIENT_CHART_READ_ONLY=true` a frissített alkalmazás adott példányán és az általa újonnan nyitott adatbázis-kapcsolatokon is tiltja a módosítást. Átállításához indítsd újra az érintett alkalmazást és feldolgozókat. A közös adatbázis-kapcsoló az újraindításoktól független. Egyetlen példány környezeti változója csak az adott folyamatra hat.
- A védelem az üzemi adatírásokra vonatkozik. A migrációs napló, a kapcsoló és a PostgreSQL-bővítmények saját táblái kivételek. Ne végezz egyidejű sémamódosítást, triggerletiltást vagy külön jogosultságú visszatöltést. A vezérlőtábla módosítását az üzemeltetőre korlátozd. Külön alkalmazási szerepkör esetén annak olvasási jog kell a kapcsolóra.

## Feloldás

A hiba rendezése és az adatok ellenőrzése után állítsd vissza a közös kapcsolót. A helyi környezeti tiltást is ellenőrizd.

```sql
BEGIN;
SET LOCAL lock_timeout = '10s';
UPDATE public.clinical_write_control SET paused = false WHERE singleton
RETURNING paused, changed_at, changed_by;
COMMIT;
SELECT paused, changed_at, changed_by FROM public.clinical_write_control WHERE singleton;
```

Ellenőrizd minden példányon a `readOnly=false` állapotot. A hibás vagy duplán továbbítható tételek egyeztetése után indítsd újra a szüneteltetett feladatokat. Jelezd a rendelőnek, hogy folytatható az adatbevitel.

## Új tábla vagy végpont bevezetése

A 135-ös migráció a telepítéskor létező `public` táblákat és partíciókat védi. Minden későbbi alkalmazástáblán és közvetlenül írható partíción az azt létrehozó migrációban helyezd el a védelmet. Az alábbi lekérdezés normál eredménye üres. Más sémákat és a külső rendszereket külön ellenőrizd.

```sql
SELECT c.relname
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
  AND c.relname NOT IN ('clinical_write_control','node_migrations')
  AND NOT EXISTS (
    SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
      AND d.objid = c.oid AND d.deptype = 'e'
  )
  AND NOT EXISTS (
    SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid
      AND t.tgname = 'clinical_write_stop' AND t.tgenabled IN ('O','A')
      AND t.tgfoid = 'public.guard_clinical_write()'::regprocedure
  )
ORDER BY c.relname;
```

Az új alkalmazástáblához a következő mintát használd a saját sémamigrációjában.

```sql
CREATE TRIGGER clinical_write_stop
BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.uj_tabla
FOR EACH STATEMENT EXECUTE FUNCTION public.guard_clinical_write();
```

Az új API-khoz a közös route-kezelőt használd. A mentést vagy külső mellékhatást végző GET, illetve HEAD végpontokat a `lib/clinical-write-stop.ts` listáján is védd. Az ütemezett feldolgozó a külső művelet megkezdése előtt ellenőrizze a kapcsolót. A `__tests__/integration/clinical-write-stop.test.ts` az egész adatbázis kapcsolóját átállítja, ezért kizárólag az elkülönített, eldobható tesztadatbázison futtasd.
