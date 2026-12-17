# MaxRehab · A betegkarton bevezetése

## Rendelői használat

- A **Mai nap** tetején a jelenlegi vagy következő beteg neve a kartont, az időpont a naptárt nyitja. A listában a **Kimenetel** után választható ki a státusz. A változás a **Mentés** gombbal lép életbe. Éjfélkor a folyamatban lévő bejegyzés befejezhető.
- A **Karton** mutatja a jelentkezési indokot, a műtéteket, a beutalókat és a vizsgálatokat. Az előzmény pontos nap nélkül is rögzíthető. Az új változatot a beteghez mentjük. A korábban lezárt vizsgálat és a már kiadott dokumentum tartalma változatlan marad.
- A **Kezelési terv** megnyitja a kiválasztott kezelés szerkesztőjét. Bizonytalan hozzárendeléskor a kezelést külön ki kell választani. A terv alatt az alkalmak adják a kezelés menetét. Egy alkalmon belül több munkafázis osztozhat ugyanazon a foglaláson. A terv szövegének mentése nem foglal időpontot.
- A **Dokumentumok** fül neve telefonon **Iratok**. A [NEAK-kérelem](NEAK_KERELEM.md) a kiválasztott vizsgálathoz és jóváhagyott tervhez tartozik. A régi összefoglaló és vélemény megtekinthető. Új vizsgálatba az orvos veszi át a szükséges szöveget.
- Ütközéskor a beírt szöveget egyeztetni kell az időközben mentett változattal. A piszkozat a megnyitott felületen marad. A figyelmeztetés elfogadása, az ablak kényszerített bezárása vagy az eszköz leállítása után a mentetlen bevitel elveszhet.

## Átállás

1. Ellenőrizd a céladatbázist, a már alkalmazott migrációkat és a mentés visszaállíthatóságát. A dokumentumtár külön szolgáltatás. Annak mentését is ellenőrizd. Az átállást először elkülönített, visszaállított próbaadatbázison végezd, külső értesítések nélkül. Az integrációs tesztek kizárólag külön tesztadatbázison futtathatók.
2. A 116-os állapotig frissített adatbázison a következő kiegészítés a [117-es migráció](../database/migrations/117_patient_chart_revisions.sql). A projekt migrációs parancsa az `npm run migrate`. Ez a korábbi elmaradt frissítéseket is alkalmazhatja. Az alkalmazás indításakor a `prestart` is futtathat migrációt. A 117-es önmagában új változatnaplót, indexet és módosításvédelmet ad hozzá. Korábbi kórlapokat nem alakít át, a napló hivatkozásai miatt a hozzá kapcsolt beteg és szerző közvetlen törlése meghiúsulhat.
3. Ellenőrizd az alábbi lekérdezés eredményét az izolált másolaton közvetlenül a 117 előtt és után. Közben ne történjen adatbevitel. A régi táblák sorszámainak és a mintaként kiválasztott bejegyzések tartalmának egyeznie kell. A korábban kiadott csomagokat is hasonlítsd össze. Az új karton a változatnapló nélkül csak olvasható.
4. A kiadás ellenőrzéséhez futtasd az `npm run typecheck`, `npm run lint`, `npm test` és `npm run build` parancsokat. Az `npm run test:integration` során a `DATABASE_URL` és a `TEST_DATABASE_URL` ugyanarra az eldobható tesztadatbázisra mutasson. A teljes NEAK-csomag kapcsolóit és a nyomtatópróbát a külön útmutató részletezi.

```sql
SELECT
  (SELECT count(*) FROM patients) AS betegek,
  (SELECT count(*) FROM patient_episodes) AS kezelesek,
  (SELECT count(*) FROM episode_clinical_reviews) AS vizsgalatok,
  (SELECT count(*) FROM prosthesis_plan_versions) AS tervek,
  (SELECT count(*) FROM episode_visits) AS alkalmak,
  (SELECT count(*) FROM appointments) AS idopontok,
  (SELECT count(*) FROM patient_documents) AS dokumentumok,
  (SELECT count(*) FROM clinical_document_packages) AS kiadott_csomagok;
```

## Rendelői próba és visszaállás

- Öt munkatárs közül legalább négy találja meg tíz másodpercen belül a jelentkezési indokot és a műtéti leírást. Próbálják ki azonos nevű, eltérő születési idejű betegekkel is.
- Ellenőrizz egy időpontot két munkafázissal, egy párhuzamos javítást két ablakban, valamint két eltérő kezeléshez tartozó árajánlatot. A mobilos mentősávot nyitott billentyűzet mellett is próbáld ki. A nyomtatási próbához használj hosszú ékezetes nevet, többoldalas leírást és A4-es fekete-fehér nyomatot.
- Eltérés esetén állítsd meg a bevezetést. A 135-ös migráció után a [klinikai írásstop](KLINIKAI_IRASSTOP.md) közösen védi a régi és az új mentési útvonalakat. A `PATIENT_CHART_READ_ONLY=true` az adott frissített alkalmazáspéldányon is tiltja a módosítást.
- A `PATIENT_CHART_LEGACY_VIEW=true` a korábbi áttekintő elrendezést mutatja, az új műtéti bejegyzések és változataik olvashatók maradnak. A két szerveroldali kapcsoló egymástól független. Módosításuk után indítsd újra a kiszolgálót, és töltsd be újra a kartont.
- A visszakapcsoláskor a napló maradjon meg. A 117 előtti alkalmazásverzió önmagában nem jeleníti meg a napló új bejegyzéseit. Egy korábbi adatbázismentés visszatöltése felülírhatná az időközben rögzített adatokat.
