# NEAK-kérelem

A beteg Dokumentumok fülén a NEAK-kérelem gomb nyitja meg az összeállítást. Mobilon az Iratok fülön érhető el. Kezelésből nyitva az azonosító átadható a `/patients/{id}/view?tab=adminisztracio&neak=1&episodeId={episodeId}` belső útvonallal.

## Bevezetés

- A teljes iratcsomag bekapcsolásához a kliens fordításakor a `NEXT_PUBLIC_ENABLE_NEAK_EXPORT=true`, a kiszolgáló futtatásakor az `ENABLE_NEAK_EXPORT=true` kapcsoló szükséges. A nyilvános kapcsoló módosítása után új build kell. A csomag kapcsolója nélkül az önálló 152-es kérelem érhető el. A teljes csomag bekapcsolásakor a „Csak a 152-es nyomtatványt kérem” lehetőséggel külön is kiadható ez az űrlap.
- A funkció a meglévő verziózott kezelési terveket, vizsgálatokat és finanszírozási adatokat használja. Az alkalmazás aktuális migrációi, különösen a 101., 105., 110., 111., 113. és 115. frissítés szükségesek. Az export nem tölt vissza és nem ír át régi szakmai adatot.
- A `public/templates/FNMT.150.K.pdf`, `public/templates/FNMT.152.K.pdf`, `public/fok-cimer.png`, `public/se-emblema.png`, valamint a `public/fonts` mappa legyen elérhető a szerveren. A nyomtatványok rovatainak neve és mérete számít. Űrlapcsere után próbanyomtatás szükséges.
- Külső iratokra az alkalmazás meglévő FTP-tárolóján át van szükség. Előnézetkor és kiadáskor is ellenőrzi a program a kijelölt fájlok teljes tartalmát. A nagy fájlok emiatt kétszeri átvitelével és a belső archívum tárhelyigényével számolni kell.
- A régi közvetlen letöltési hivatkozások helyett az előnézetben kell megerősíteni a kiadást. A `GET .../export-neak?dryRun=1` ellenőrzés továbbra is elérhető. Mindkét API a `POST` kérésben várja a `check`, `preview`, majd `download` műveletet, a kiválasztást és letöltéskor a kapott `verified` ellenőrzőösszeget. A kérelemben szereplő orvosi adatok nem kerülnek az URL-be.
- A teljes csomag elrejtéséhez mindkét kapcsoló kikapcsolható, majd új build és újraindítás szükséges. A már megőrzött csomagokat vagy a beteg adatait emiatt nem kell törölni.

## Kiadás előtt

Azonos kezelés, dokumentált vizsgálat és azonos kiindulási státuszra jóváhagyott terv szükséges. Régi terv vagy hiányzó vizsgálat esetén a megfelelő tétel mellett lévő hivatkozással lehet továbblépni. A kapcsolattal nem rendelkező régebbi árajánlatokat kézzel kell kiválasztani. A teljes csomagban legalább egy OP-felvétel szükséges.

Az orvos neve és pecsétszáma csak külön megerősítéssel kerül a nyomtatványra. A név a kezelőorvos adatai alapján javaslat. A pecsétszámot az alkalmazás nem ellenőrzi külső nyilvántartásban. A társbetegségek és a nyilatkozat, továbbá az anyja neve és születési hely kézi pótlást igényelnek. Az intézményi azonosítók a `lib/equity-request-config.ts` beállításaiból jönnek, ezeket élesítés előtt az intézménynek ellenőriznie kell.

A kiadott ZIP-be hat számozott PDF és a kiválasztott eredeti fájlok kerülnek. A belső másolat a `clinical_document_packages` táblában a korábbi csomagok mellett őrzi az alapul szolgáló klinikai adatokat is. A portál nem kap automatikusan új fájlt. A korábban feltöltött dokumentumok láthatósága változatlan. Az előnézet önmagában nem készít archívumot.

## Ellenőrzés

Az `npm run test -- neak` teszteli a kiválasztást, a régebbi adatok megőrzését, az eltérő források kizárását, a ténylegesen generált PDF-ek és az export egyezését, a hibás letöltéseket és a képernyő műveleteit. Élesítés előtt elkülönített vizsgálati adatokkal ellenőrizendő a helyi tároló, az A4-es nyomtató, az előnyomott papír és a magyar ékezetek megjelenése.
