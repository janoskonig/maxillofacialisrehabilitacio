# Adatbázis-mentés és helyreállítás

## Az adatbázisok szerepe

A frankfurti Render PostgreSQL-példányon a `maxrehab_live` szolgálhat az alkalmazás adatbázisaként. A `maxrehab_backup_frankfurt` adatbázisban a költözés előtti mentés elkülönítve marad. A nyilvános adatbázis-hozzáférésre az alkalmazásnak nincs szüksége. Az adatbázisban a dokumentumok hivatkozásai vannak, a külső dokumentumtár fájljai külön mentést igényelnek.

A régi PostgreSQL-kiszolgáló `maxillofacial_rehab` adatbázisának `public` sémájában megmarad az átálláskori állapot. Az új mentések saját, `maxrehab_archive` nevű sémába kerülnek. A napi mentésből történő helyreállításhoz PostgreSQL 16 vagy újabb ajánlott. A régi kiszolgáló az archívum tárolására használható. Az alkalmazás visszakapcsolása a régi címre az átállás óta bevitt adatokat elrejtené.

## Bekapcsolás

A szerver a következő környezeti változókat használja. Az értékeket a Render titkosított beállításaiban kell kezelni.

- `DATABASE_URL` a frankfurti adatbázis belső címe a `/maxrehab_live` útvonallal. A parancssori mentéshez TLS használatát a `sslmode=require` biztosítja.
- `MAXREHAB_BACKUP_DATABASE_URL` a távoli mentési adatbázis kapcsolata. Érdemes külön felhasználót adni a mentési séma kezeléséhez.
- `MAXREHAB_BACKUP_PUBLIC_KEY` az X25519 helyreállítási kulcs nyilvános része, base64 kódolású SPKI formátumban. A hozzá tartozó titkos kulcsot az adatbázistól és a webszolgáltatástól elkülönítve kell őrizni.
- `MAXREHAB_BACKUP_TLS_SHA256` a távoli kiszolgáló tanúsítványának ellenőrzött SHA-256 ujjlenyomata. Ha nincs beállítva, a kiszolgálónak megbízható tanúsítványra van szüksége. Tanúsítványcserekor ellenőrizd az új ujjlenyomatot.
- `MAXREHAB_BACKUP_RETENTION_DAYS` külön beállítható egész napokban, legalább 30. Ha hiányzik, a mentési folyamat mindent megtart. Beállítva is csak az azonos kulccsal készített, már ellenőrzött napi archívumok járhatnak le, kizárólag újabb sikeres mentéskor.

A mentési cím hiányában az ütemező inaktív. A szerver indulása után 45 másodperccel, majd félóránként ellenőrzi az időt. Budapesti idő szerint 03:00 után megkísérli az első napi mentést. Az adatbázis zárolása egyszerre egy futást enged. A `verified_at` mező a teljes visszaolvasás, hitelesítés és a PostgreSQL-archívum feldolgozása után kap értéket. Ellenőrizd a frissességét, a szabad lemezterületet és a `[backup]` naplósorokat. Kiesés esetén a legutóbbi sikeres mentés utáni változásokhoz szükség lehet a Render időpont szerinti visszaállítására.

## Visszaolvasás és visszaállítás

1. Ellenőrizd a mentés azonosítóját és időpontját a megfelelő séma `maxrehab_bundles` táblájában. A titkosított részek a `maxrehab_parts` táblában vannak. Őrizd meg mindkettőt.
2. Megbízható, elkülönített helyreállítási környezetben add meg az `ARCHIVE_DATABASE_URL`, `ARCHIVE_SCHEMA` (`public` vagy `maxrehab_archive`), `ARCHIVE_ID` és `ARCHIVE_KEY_FILE` változókat. A kulcsfájl X25519 PKCS#8 PEM. Szükség esetén állítsd be az `ARCHIVE_TLS_SHA256` ujjlenyomatot is.
3. A `node scripts/recover-snapshot.cjs` alapból csak ellenőriz. Hasonlítsd össze az eredmény SHA-256 értékét a külön megőrzött jegyzékkel. A `--output /védett/új.dump` kapcsoló hitelesítés után visszafejtett betegadatokat tartalmazó fájlt készít, meglévő fájlt nem ír felül.
4. Állítsd helyre egy üres, külön adatbázisban kikapcsolt külső értesítésekkel. Ellenőrizd a célkapcsolatot. Használd a `pg_restore --single-transaction --exit-on-error --no-owner --no-acl --dbname=helyreallitasi_cel /védett/új.dump` parancsot. Az eredeti éles adatbázist hagyd érintetlenül.
5. Ellenőrizd a táblák tartalmát, a sorszámgenerátorokat, a mellékletek elérhetőségét és a mentés óta végzett módosításokat. Kizárólag egyeztetett adatállapotra irányítsd át a forgalmat.
