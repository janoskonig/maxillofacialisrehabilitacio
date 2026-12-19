import { Metadata } from 'next';
import Link from 'next/link';
import { BookOpen, ArrowLeft } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Kezelési terv és ütemezés — Használati útmutató',
  description: 'Rögzített kezelési tervek, foglalások és szabad időpontok a Treatment Flow felületén',
};

export default function KezelesiUtUtmutatoPage() {
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-950 py-8">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="bg-white dark:bg-gray-900 rounded-lg shadow-sm p-4 sm:p-8">
          <div className="mb-6">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-medical-primary hover:underline text-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Vissza a főoldalra
            </Link>
          </div>

          <div className="mb-8 flex items-start gap-4">
            <div className="hidden sm:block p-3 bg-medical-primary/10 rounded-lg">
              <BookOpen className="w-8 h-8 text-medical-primary" />
            </div>
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100">
                Kezelési terv és ütemezés — Használati útmutató
              </h1>
              <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
                Utolsó frissítés <time dateTime="2026-12-19">2026. december 19.</time>
              </p>
            </div>
          </div>

          <div className="space-y-8 text-gray-700 dark:text-gray-300 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-gray-900 dark:[&_h2]:text-gray-100 [&_p+p]:mt-3">
            <section>
              <h2>1. Rögzített kezelések és időpontok</h2>
              <p className="mb-4 rounded-lg bg-teal-50 p-4 text-teal-950 dark:bg-teal-950 dark:text-teal-100">
                A <strong>Mentett terv</strong> a beteg rögzített alkalmait mutatja. A terv mentése és az időpont foglalása két külön lépés.
                A javaslatokat szabadon kipróbálhatod. A megerősített foglalás, módosítás vagy törlés a rendelő naptárát frissíti, és értesítést is küldhet.
              </p>
              <ol className="list-decimal pl-6 space-y-2">
                <li>A betegkarton <strong>Anamnézis és vizsgálat</strong> fülén válassz kezelést, vagy az <strong>Új kezelés</strong> gombbal nyiss epizódot. Rögzítsd az anamnézist, a fogazati státuszt és az elvégzett beavatkozásokat. A lelet kezelési terv nélkül is véglegesíthető.</li>
                <li>A betegkartonon válaszd a <strong>Kezelési terv és időpont</strong> fület a Treatment Flow megnyitásához. A <Link href="/treatment-plans" className="underline">Kezelési tervek</Link> oldalon név vagy TAJ-szám alapján is megnyithatod a kezelést.</li>
                <li>A <strong>Klinikai terv</strong> nézetben rögzítheted a fogpótlásokat és a tervezett ellátást. Az <strong>Árajánlat és finanszírozás</strong> nézetben kezelheted a költségeket.</li>
                <li>Az <strong>Alkalmak és ütemezés</strong> nézetben válaszd a <strong>Szerkesztés</strong> gombot. Az önálló, még le nem foglalt munkafázisoknál megadhatod az érintett foghelyeket és fogpótlásokat.</li>
                <li>Az <strong>Összes időpont és előzmény</strong> gombbal áttekintheted a kiválasztott kezelés foglalásait. A <strong>Minden kezelés</strong> szűrő a beteg többi időpontját is megmutatja. Az időpont sorát megnyitva módosíthatod vagy törölheted a foglalást.</li>
                <li>A <strong>Kezelési terv</strong> panelen látod a teljesült, a lefoglalt és az időpont nélküli alkalmakat. Válassz ki egy foglalást a heti naptárban való megtekintéshez.</li>
                <li>A <strong>Szabad időpontok</strong> egyik sorára kattintva a naptár az adott hétre ugrik.</li>
                <li>Ha további időpontokat keresel, a <strong>Javaslat</strong> gombbal indíthatod el az automatikus tervezést. A <strong>Kézi terv</strong> a rögzített és a kézzel kiválasztott időpontokat mutatja.</li>
              </ol>
              <p className="mt-3">A <strong>Mentett terv</strong> gombbal a vázlat elvesztése nélkül térhetsz vissza a rögzített adatokhoz. Az <strong>Alaphelyzet</strong> elveti a vázlatot. Az <strong>Újratöltés</strong> friss adatokat kér a rendszerből, és szintén elveti a vázlatot.</p>
            </section>

            <section>
              <h2>2. Kezelési terv és idővonal</h2>
              <p>Egy betegnek több kezelése is lehet. Egy kezeléshez tartozó időszakot és eseményeket együtt epizódnak nevezzük. A terv munkafázisai adják meg a feladatokat. Egy alkalmon több munkafázis is elvégezhető.</p>
              <p>A <Link href="/treatment-plans" className="underline">Kezelési tervek</Link> oldalon válaszd az <strong>Idővonal</strong> nézetet. Nézd meg, hány kezelés töltődött be. Ha hiányzik egy régebbi terv, tölts be további kezeléseket, és ellenőrizd a szűrőket.</p>
              <p>Jelöld ki legfeljebb öt beteg egy-egy nyitott kezelését, majd kattints a <strong>Kijelölt tervek megnyitása</strong> gombra. A mentett terveket és foglalásokat közös idővonalon láthatod. A <strong>Frissítés</strong> újra betölti az idővonalat, és törli a kijelöléseket.</p>
            </section>

            <section>
              <h2>3. Terv mentése és időpontok kezelése</h2>
              <ol className="list-decimal pl-6 space-y-2">
                <li>A <strong>Kezelési terv</strong> panelen válaszd a <strong>Szerkesztés</strong> gombot. Az <strong>Alkalom hozzáadása</strong> gombbal vehetsz fel új vizitet. Ellenőrizd a sorrendet, az időtartamot és a szükséges szüneteket, majd válaszd a <strong>Terv mentése</strong> gombot. A teljesített és a foglalt alkalmak védettek.</li>
                <li>Válassz egy még szabad alkalmat és egy megfelelő idősávot. Kattints az <strong>Időpont foglalása</strong> gombra, ellenőrizd a beteget, az orvost és az időpontot, majd kattints a <strong>Lefoglalom</strong> gombra.</li>
                <li>A <strong>Klinikai terv</strong> nézetben rögzítheted a fogpótlásokat és a tervezett ellátást. Az <strong>Árajánlat és finanszírozás</strong> nézetben kezelheted a költségeket.</li>
                <li>Az <strong>Alkalmak és ütemezés</strong> nézetben válaszd a <strong>Szerkesztés</strong> gombot. Az önálló, még le nem foglalt munkafázisoknál megadhatod az érintett foghelyeket és fogpótlásokat.</li>
                <li>Az <strong>Összes időpont és előzmény</strong> alatt nyisd le a foglalást. Az <strong>Időpont módosítása</strong> gombbal választhatsz másik idősávot vagy módosíthatod a vizit típusát. Ellenőrizd és erősítsd meg a változtatást.</li>
                <li>Ha egy jövőbeli, nyitott foglalásra nincs szükség, válaszd az <strong>Időpont törlése</strong> gombot. Megerősítés után az idősáv felszabadul, a tervezett alkalom újra foglalható. A lemondást a műveleti napló őrzi.</li>
              </ol>
              <p>A szerkesztési lehetőségek a jogosultságodtól és a kezelés állapotától függnek. Ha közben valaki módosította a tervet vagy az időpontot, töltsd be újra az adatokat, és ellenőrizd a változást.</p>
              <p>A <strong>Kézi terv</strong> nézetben a <strong>Terv kipróbálása</strong> a vázlatot frissíti. A próbaidőpontok csak a tervezést segítik. Foglaláshoz válassz a rendelő szabad idősávjai közül.</p>
            </section>

            <section>
              <h2>4. Miért nem találok megfelelő időpontot?</h2>
              <p>Ellenőrizd az orvost, a vizit célját, az időszakot és az előző alkalom utáni szünetet. A tervezettnél rövidebb idősávot is foglalhatsz. A naptár csak a kiválasztott idősávot tartja fenn, ezért foglalás előtt ellenőrizd, hogy elég lesz-e az idő.</p>
              <p>Nyisd le az <strong>Ellenőrizendő</strong> részt, ha megjelenik. A keresés kezelésenként legfeljebb 16 foglalható alkalmat és 80 különböző szabad helyet vizsgál. Ha egy előfeltétel már teljesült, de a teljesítés dátuma hiányzik, a szünetet a mai naptól számítja.</p>
            </section>

            <section>
              <h2>5. Szabad időpontok</h2>
              <p>Az <Link href="/time-slots" className="underline">Időablakok</Link> oldalon ellenőrizheted az orvosok szabad idősávjait. Az <strong>Új időablak</strong> gombbal hozhatsz létre szabad idősávot. A <Link href="/calendar" className="underline">Naptár</Link> szabad idősávjára kattintva is megnyithatod a megfelelő időablakot.</p>
              <ol className="list-decimal pl-6 space-y-2">
                <li>Válassz szabad időpontot. A <strong>Lehetséges vizitek</strong> lista automatikusan megkeresi az összes nyitott kezelésből a következő foglalható munkafázisokat. A keresés ellenőrzi az orvost, az idősáv célját, a sorrendet, a szükséges szüneteket és az ütközéseket.</li>
                <li>Az <strong>Első javaslat</strong> a legkorábbi tervezett határidejű alkalom. Azonos határidőnél a hosszabb várakozás dönt. A lista a lejárt határidejű viziteket is tartalmazza. A hosszabb kezeléseknél a különbséget percben láthatod.</li>
                <li>A beteg nevére kattintva ellenőrizd a kiválasztott munkafázist és időpontot. A foglaláshoz válaszd az <strong>Időpont foglalása</strong>, majd a <strong>Lefoglalom</strong> gombot. A naptár csak a kiválasztott idősávot tartja fenn.</li>
              </ol>
              <ul className="mt-3 list-disc pl-6 space-y-1">
                <li><strong>Konzultáció</strong> – például első vizsgálat.</li>
                <li><strong>Munkafázis</strong> – például lenyomatvétel, próba vagy átadás.</li>
                <li><strong>Kontroll</strong> – visszarendelés, ellenőrző vizsgálat.</li>
                <li><strong>Rugalmas</strong> – többféle célra felhasználható időpont.</li>
              </ul>
              <p className="mt-3">A beteg a portálon a számára elérhető időpontok közül választhat. A munkafázisok időpontjait a rendelő egyezteti a beteggel.</p>
            </section>

            <section>
              <h2>6. Heti kapacitás</h2>
              <p>A <strong>Kezelési tervek</strong> oldalon a <strong>Kapacitás</strong> fülön hasonlíthatod össze a várható igényt a rendelkezésre álló helyekkel.</p>
            </section>

            <section>
              <h2>7. Tervváltozatok összehasonlítása</h2>
              <p>A <strong>Javaslat</strong> nézetben nyisd meg a <strong>Tervváltozatok</strong> panelt. Itt súlyozhatod a kezelés hosszát, a várakozást, a prioritást és a székidő kihasználását. Válassz egy változatot a diagramon vagy a listában, és nézd meg az idővonalat.</p>
              <p>A keresés először a teljesen ütemezhető kezelések számát veszi figyelembe. A befejezési dátum becslés. Más szabad helyekkel vagy más sorrenddel további megoldások is lehetségesek.</p>
            </section>

            <section>
              <h2>8. Napi teendők</h2>
              <p>A <Link href="/today" className="underline">Mai nap</Link> oldalon ellenőrizd a jóváhagyásra váró kéréseket és a <strong>Mai időpontok</strong> listáját. A feladatokat és az üzeneteket a saját oldalukon is megnyithatod.</p>
              <p>Az <strong>Időpont részletei</strong> a beteg rögzített adatait nyitja meg. A <Link href="/calendar" className="underline">Naptár</Link> és a <Link href="/aftercare" className="underline">Visszarendelések</Link> oldalon ellenőrizheted a további időpontokat.</p>
            </section>

            <section>
              <h2>9. Kezelőorvos és delegált betegek</h2>
              <p>A beteg adatlapján a kezelőorvos mezőben választhatsz orvost. A kézi hozzárendelés megmarad az automatikus frissítés után is. Ha törlöd, a rendszer újra javasolhat kezelőorvost.</p>
              <p>A <Link href="/tasks/overview" className="underline">Delegált betegek</Link> fülön jogosultságtól függően a saját vagy több orvos betegeit láthatod. Az elakadt kezelésnél ellenőrizd, hogy van-e következő időpont.</p>
            </section>

            <section>
              <h2>10. Nyilatkozatok és kutatási export</h2>
              <p>Az adatvédelmi tájékoztató tudomásulvételét és a kutatási hozzájárulást külön kezeli a rendszer. Mindkét állapotot ellenőrizd. Nyitott nyilatkozatról a beteg emlékeztetőt kaphat.</p>
              <p>Ha a felület törvényes képviselő adatait kéri, ellenőrizd a megadott születési dátumot. Ha a tájékoztató és a felület eltérő korhatárt jelez, kérj egyeztetést az intézmény adatvédelmi felelősétől.</p>
              <p>A kutatási exporthoz érvényes kutatásetikai engedély és engedélyezett exportfunkció szükséges. A rendszer a kutatási hozzájárulás állapotát is ellenőrzi.</p>
            </section>
          </div>

          <div className="mt-12 pt-6 border-t border-gray-200 dark:border-gray-800">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-medical-primary hover:underline text-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Vissza a főoldalra
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
