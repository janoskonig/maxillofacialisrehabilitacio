# Korábbi kartonadatok egyeztetése

A 132-es migráció a 130–131-es bővítésekre épül. Újrafuttatható, és nem indít adatbejárást. Ellenőrizd a migráció bejegyzését a `node_migrations` táblában. Az [átállási ellenőrzést](EPIZOD_ATALLAS_ELLENORZES.md) és a leltárt először külön visszaállított próbaadatbázison végezd el. A kapcsolatot az `EPISODE_LEDGER_DATABASE_URL` környezeti változóban add meg. A program nem vesz át más adatbáziscímet.

## Feldolgozás

Az alapértelmezett próba olvasási tranzakcióban fut. Az összesítőben a négy kategória összege a bemeneti darabszám. Forrástípusonként darabszám és SHA-256 lenyomat készül. A kimenet érzékeny üzemi adat, ne tedd nyilvánossá.

```sh
./node_modules/.bin/tsx scripts/episode-source-ledger.ts --dry-run
./node_modules/.bin/tsx scripts/episode-source-ledger.ts --apply --limit 100
./node_modules/.bin/tsx scripts/episode-source-ledger.ts --apply --resume "$RUN_ID"
```

A `RUN_ID` a második parancs első sorában kiírt futásazonosító. A `--patient UUID` egy betegre szűr. A folytatás csak a még be nem fejezett betegkötegekre vonatkozik. A kimenet az adott parancs által vizsgált kötegeket összesíti. A teljes futáshoz az `episode_inventory_batches` sorait összegezd azonos `run_id` mellett. A `created` a most létrehozott forrástételek és az azokhoz tartozó első döntések száma. A leltárprogram a jegyzék három táblájába ír, betegenként egy tranzakcióban. A 134-es migráció után az adatbázis az első kötegnél a beteg eredeti azonosítóját is nyilvántartja a `patient_inventory_owners` táblában. Hibánál az érintett köteg visszagördül. A kilépési kód 1 megszakításkor, 2 elkülönített hibás kapcsolat esetén.

A kiadás előtt ismételd meg a teljes próbát, majd az engedélyezett átvezetést új futásazonosítóval. Változatlan bemenetnél az összesítések és lenyomatok azonosak, `created=0`. A korábbi kézi döntés érvényben marad. Megváltozott forrás új lenyomatot kap. Az eltűnt vagy megváltozott forrás régi döntése megmarad, de nem használható aktuális egyeztetéshez. Új minősítési szabály bevezetésekor növeld a `RULE` verzióját is.

## A négy csoport

- **Bizonyított kapcsolat** (`proven`). Az eredeti beteg és epizód egyezik. A 113-as vizsgálati lelethez nem készül utólagos vizit.
- **Megőrzött forrás** (`retained`). A 117-es kartonváltozat, a korábbi anamnézis, beutaló, fogazati státusz és terv külön betegszintű forrás. Egyetlen epizód sem jelent automatikus hozzárendelést. Az üres vagy alapértelmezett mezőket a leltár számolja, a kézi listából kihagyja.
- **Kézi egyeztetés** (`review`). Ide kerülhet a bizonytalan pótlás, az epizód nélküli időpont, a kérdéses OHIP-dátum vagy a párhuzamos eset. Az adminisztrátor és a fogpótlástanász a karton egyeztető paneljén indokkal kapcsolhat, külön hagyhat vagy halaszthat. A döntés kizárólag hivatkozás. Nem változtatja meg a pótlás eredetét, a foglalást, a vizsgálatot vagy az OHIP kezdőnapját.
- **Hibás kapcsolat** (`invalid`). Idegen beteg, sérült hivatkozás vagy epizódciklus esetén állítsd meg az átvezetést. A tétel elkülönítve marad. A megfelelő forrásrendszerben dokumentált korrekció után új futással ellenőrizd ismét. A jegyzékből nem lehet klinikai adatot kijavítani.

Az `episode-v1.4.2` szabály az epizód nélküli időpontot egyetlen kézi egyeztetési tételként kezeli, ha az időpont és egyetlen munkafázis kölcsönösen egymásra hivatkoznak, és a munkafázis ugyanahhoz a beteghez tartozik. Kapcsolási döntéshez csak az adott munkafázis igazolt epizódja választható. Az időpont eredeti epizódmezője üres marad. Az idegen beteg, az eltérő kitöltött epizód vagy a hiányosan igazolt munkafázis-kapcsolat továbbra is hibát jelez.

A pontos forráskör a `lib/episode-source-ledger/catalog.ts` fájlban követhető. A lenyomat és az eredeti hivatkozások a jegyzékbe kerülnek, a nyers adat és a kiadott dokumentum tartalma az eredeti helyén marad.
