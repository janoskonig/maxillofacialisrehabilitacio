# Epizódalapú betegkarton · ellenőrzés az átállás előtt

Az [összesítő SQL](../database/episode-preflight.sql) a 128-as migrációig frissített adatbázison, majd a 129–135-ös frissítések után is használható. Egyetlen, csak olvasható tranzakcióban fut. Az eredmény minden sora rögzített kategóriából, ellenőrzésnévből és darabszámból áll. Az összesítés érzékeny működési adat, csak az átállást végző csapat kezelje.

## Próba

1. Ellenőrizd a mentés visszaállíthatóságát és az eddig alkalmazott migrációkat. Válassz külön, visszaállított próbapéldányt. Kapcsold ki a külső értesítéseket. Az első mérés előtt az alkalmazást ne indítsd el, mert az indítószkript migrációkat is futtathat.
2. A PostgreSQL kliens ismert, csak olvasó próbakapcsolatával dolgozz. Az alábbi példa a `PGSERVICE` környezeti változóban beállított szolgáltatást használja. A kapcsolat célját ellenőrizd külön. A parancsot a projekt gyökeréből futtasd.

```sh
psql -X -v ON_ERROR_STOP=1 -f database/episode-preflight.sql
```

3. Ellenőrizd, hogy a jelentés végén a tranzakció visszagörgetése is megtörtént. Zárolás vagy időtúllépés esetén ismételd meg a próbát nyugodt időszakban. A részleges eredményt ne használd.
4. Adatbevitel nélkül alkalmazd az új migrációkat a próbapéldányon a projekt migrációs folyamatával. Futtasd újra a jelentést. Azonos régi rekordkör és változatlan adatbevitel mellett a leltár és az egyeztetési számok maradjanak azonosak. Eltérés esetén vizsgáld meg az okot a bevezetés előtt.

## Mit kell ellenőrizni?

- **Hiba.** Minden sorban nulla az elvárt eredmény. Más beteghez kapcsolt bejegyzés, hibás eredeti pótláskapcsolat vagy a migrációval összeegyeztethetetlen csoport esetén állítsd meg a bevezetést az ok tisztázásáig.
- **Egyeztetés.** A sorok átfedhetik egymást. Az epizód nélküli beteg, korábbi karton vagy időpont önmagában szabályos lehet. Az érintett adatokat jogosult munkatárs ellenőrizze a védett betegkartonban. A régi mezőket a lekérdezés kitöltöttség alapján szűri, így üres adatszerkezet is jelezhet találatot. Több aktív epizódnál szükséges a kézi kiválasztás. A beteghez tartozó történeti adatból utólagos vizsgálat, bizonytalan dátumból átadás nem következtethető ki. Az OHIP-ellenőrzés a már megkezdett utánkövetés első válaszáig keresi a korabeli hatodik vagy hetedik stádiumot.
- **Leltár.** A darabszámokat típusonként hasonlítsd össze. Az egyezés mellett a próbapéldányon ellenőrizd egy régi vizsgálat és egy korábban kiadott csomag változatlanságát is.

A próba részeként külön, szintetikus beteggel ellenőrizd az üres epizódnyitást, a párhuzamos második nyitás elutasítását, a két állcsont közös vizitjét és az orvos által megerősített részleges lezárást. Egy korábbi pótlás javítása a folyamatban lévő kezelésben új célként jelenjen meg. Aktív epizód hiányában az önálló javítás új epizódot kapjon. Az eredeti pótlás azonosítója és a korábbi lezárás maradjon meg.

A jelentés nem zár le, nem egyesít és nem rendel át rekordokat. Az esetleges korrekciókat a rendelő jóváhagyott, naplózott eljárásában kell elvégezni. A 117-es karton felületének visszakapcsolása nem állítja vissza a 129–135-ös sémát vagy az új adatokat. Az írások leállításához kövesd a [közös adatbázis-kapcsoló útmutatóját](KLINIKAI_IRASSTOP.md).

## A 129–135-ös migrációk sorrendje

### Éles szolgáltatás a Renderen

A `maxillofacialisrehabilitacio` webszolgáltatás `main` ágán az `npm start` előtti ellenőrzés a belső `maxrehab_live` adatbázison külön kezeli az átállást. A teljes automatikus migrációt hagyd kikapcsolva. A 128-as alapverzió hiánya és a részben végrehajtott frissítés leállítja az indulást.

1. Válassz alacsony forgalmú időszakot. A külső folyamatokat külön ellenőrizd. Az indításkor futó [átállási program](../scripts/episode-release.ts) először összeveti a sémát a migrációs naplóval, majd lefuttatja az előzetes ellenőrzést. Új, titkosított, visszaolvasással ellenőrzött adatbázismentést kér. A mentés azonosítója a naplóban a `[episode-release] verified pre-episode-` előtag után található. A külső dokumentumtár tartalmáról külön mentés kell.
2. A mentés alatt az alkalmazás írhat. A program az átállás kezdetén zárolja az alkalmazás tábláit. Ütközés, a mentés közben megváltozott sorverziók vagy hibás ellenőrzés esetén megszakítja az indulást. A zárolás idején a mentések és egyes olvasások várakozhatnak. A hét migrációt, a két leltározást és az összehasonlítást egyetlen tranzakció védi. A program visszagörgeti a módosításokat, ha a véglegesítés előtt hibát észlel.
3. Ellenőrizd a `[episode-release] committed 129-135 verified` naplósort, az aktív kiadás azonosítóját és az `/api/health` válaszát. Ismételt induláskor a kész sémát a `schema ready` jelzi. A program ilyenkor érintetlenül hagyja a leltárt és a közös írásstopot. Ha a véglegesítés visszaigazolása elmarad, ellenőrizd a migrációs naplót és a leltárat, mielőtt újraindítod az átállást.
4. Az új program első klinikai írásától a régi változat önálló visszakapcsolása adatvesztést okozhat. Kövesd a helyreállítási eljárást és az [írásstop útmutatóját](KLINIKAI_IRASSTOP.md).

### Kézi ellenőrzés elkülönített próbapéldányon

Az új alkalmazásnak mind a hét migrációra szüksége van, az állapotellenőrző végpont is használja a 135-ös táblát. A 135-ös kapcsoló először nyitott állapotban jön létre.

1. Az egyeztetett átállási időszakban szüneteltesd a klinikai írásokat, időzített feladatokat és külső értesítéseket. Rögzítsd az alkalmazás verzióját, az adatbázis mentését és az ellenőrzés adatait.
2. Csak az ellenőrzött célon futtasd a migrációkat sorrendben. A projekt migrációs programja a `DATABASE_URL` értéket használja. A `psql` célja ettől független, mindkettőt ellenőrizni kell.

```sh
set -e
node scripts/run-all-migrations.js 129_rehabilitation_episodes.sql
node scripts/run-all-migrations.js 130_guided_exams.sql
node scripts/run-all-migrations.js 131_ohip_episode_anchor.sql
node scripts/run-all-migrations.js 132_episode_source_ledger.sql
node scripts/run-all-migrations.js 133_portal_habits.sql
node scripts/run-all-migrations.js 134_patient_merge_archive.sql
node scripts/run-all-migrations.js 135_clinical_write_stop.sql
```

3. Ellenőrizd a `node_migrations` hét új bejegyzését. Futtasd újra az összesítő SQL-t, majd a [forrásjegyzék próbáját](EPIZOD_FORRASJEGYZEK.md). Az `EPISODE_LEDGER_DATABASE_URL` értéke ugyanazt az elkülönített másolatot jelölje. Hibás kapcsolat esetén tisztázd az okot az átvezetés előtt. A megőrzött kartonadatok nem válnak automatikusan vizsgálati leletté. Az epizód nélküli kérdőíveket hagyd külön.
4. A kiadási jelöltben ellenőrizd a jogosultságokat, egy új vizsgálat mentését, az átemelési döntéseket, a megőrzött verziót, a lezárt epizódhoz kötött OHIP-14 feladatot és a beteg Excel-sorát. A kutatási export meglévő engedélyeit ne módosítsd a próbához. Az első éles napokban kövesd a sikertelen mentéseket, a verzióütközéseket, a kettős foglalásokat és az egyeztetési kivételek számát.

## A főpróba elfogadási feltételei

1. A mentésből visszaállított, üres leltárú próbaadatbázison a csak olvasó próba után futtasd le kétszer a teljes leltározást. Ne módosíts közben forrásadatot. A második futás új futásazonosítót kapjon. Az összesítés és a forrásonkénti lenyomat egyezzen, a második futásban `created=0` legyen. A két betegkötegenkénti összesítés megmarad.
2. Közvetlenül ezután futtasd a `psql -X -v ON_ERROR_STOP=1 -f database/episode-rehearsal-check.sql` ellenőrzést. Az első eredménytábla minden hibaszáma nulla legyen. A második táblában a `review` sorok a kézi egyeztetési munkát mutatják. A lekérdezés pontosan két teljes átvezetést és változatlan eredeti leleteket feltételez.
3. Azonos időzónával, a régi oszlopkészleten hasonlítsd össze a táblák sorszámát és a rendezett sorlenyomatokat. A partíciókat egyszer számold. Az új migrációs naplóbejegyzéseket, az új MRONJ-stádiumokat és a lezárás két új oszlopát külön ellenőrizd. A régi sorszámgenerátorok értéke maradjon meg.
4. A [klinikai írásstop](KLINIKAI_IRASSTOP.md) bekapcsolásakor ellenőrizd a folyamatban lévő írás megvárását, a módosítás tiltását, az olvashatóságot és a feloldást. A próbaírások kizárólag szintetikus rekordokon vagy nulla sort érintő műveletekkel történjenek.
5. A portál minden beküldést külön verzióként tart meg a kiválasztott aktív epizódban. A lezárt epizód korábbi közlései és a régi karton megmaradnak. Ellenőrizd a portál saját adatexportját és az orvosi Excel-exportot. A fejléc alatt egyetlen sor legyen. Ha a teljesen kiterített sor túllépné a 16 384 oszlopot, csak a változásnapló használ bejegyzésenként egy szöveges mezőt. Az azonosító és a mezőértékek külön sorokban olvashatók a cellán belül. A hosszú bejegyzések folytatóoszlopokat kapnak. Ha a sor így sem fér el, a rendszer hibát jelez, részleges fájlt nem ad ki.
6. Kizárólag egyértelműen azonosított, előzmény nélküli másodlagos regisztráció vonható össze. Az eredeti regisztráció és az üres űrlapok az archívumba kerülnek. Az eredeti leltár azonosítója megmarad. Klinikailag kitöltött vagy ellentmondó profilnál az egész műveletnek módosítás nélkül kell leállnia.
7. Az eredeti mentést ismét állítsd vissza egy másik, üres adatbázisba. Ellenőrizd a kiinduló séma verzióját, az összesítéseket és a lenyomatokat. A külső dokumentumtár tartalmát külön ellenőrizd.

## Visszaállás

Hiba esetén állítsd le az új írásokat és a külső küldést. Mentsd az aktuális állapotot, a leletazonosítókat és a már elküldött értesítések naplóját. A 128-as alkalmazás nem ismeri az új, üres indokkal induló epizódokat, az MRONJ csoportot és az új piszkozatokat. A régi kód önálló visszarakása adatvesztést okozhat. Az átállás óta történt írások nélkül a próbán igazolt régi adatbázis- és alkalmazáspár visszaállítható. Új írások esetén először külön példányon ellenőrizd az eltéréseket, a megőrzésüket és az ütközésmentes helyreállítást. A bevezetés után keletkezett leleteket vagy kérdőíveket ne töröld. A külső feladatokat az ismételt küldések kizárása után engedélyezd.
