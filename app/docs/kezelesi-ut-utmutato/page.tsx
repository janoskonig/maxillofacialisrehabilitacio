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
                A <strong>Mentett terv</strong> nyílik meg először. A Treatment Flow felületén a rendelőben rögzített adatokat csak olvasni lehet.
                A külön megnyitható javaslatok és kézi vázlatok nem változtatják meg a betegkartont vagy a foglalásokat. A beteg nem kap értesítést.
              </p>
              <ol className="list-decimal pl-6 space-y-2">
                <li>A betegkarton <strong>Kezelések</strong> fülén válassz kezelést, vagy az <strong>Új kezelés</strong> gombbal nyiss epizódot. A vizsgálat során rögzítheted az anamnézist és a fogazati státuszt.</li>
                <li>A betegkartonon válaszd a <strong>Treatment Flow</strong> fület (telefonon <strong>Flow</strong>). A <Link href="/treatment-plans" className="underline">Kezelési tervek</Link> oldalon név vagy TAJ-szám alapján is megnyithatod a kezelést.</li>
                <li>Az <strong>Összes időpont és előzmény</strong> gombbal áttekintheted a kiválasztott kezelés foglalásait. A <strong>Minden kezelés</strong> szűrő a beteg többi időpontját is megmutatja.</li>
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
              <h2>3. Kézi változat készítése</h2>
              <p>A <strong>Kézi terv</strong> nézetben a <strong>Szerkesztés</strong> gombbal módosíthatod a tervezett alkalmak sorrendjét, hosszát és a köztük szükséges szünetet. A <strong>Terv kipróbálása</strong> a vázlatot frissíti. A teljesített és a foglalt alkalmak védettek.</p>
              <p>Válassz egy szabad időpontot a lehetséges vizitek megtekintéséhez. A <strong>Próba</strong> gombbal a vázlathoz rendelheted az alkalmat.</p>
              <p>A kézzel kiválasztott időpont mellett az × gombbal feloldhatod a hozzárendelést. Ezzel az arra épülő kézi választások is törlődnek. A <strong>Próbaidőpont</strong> gombbal megnézheted, mit jelentene egy további szabad hely.</p>
            </section>

            <section>
              <h2>4. Miért nem találok megfelelő időpontot?</h2>
              <p>Ellenőrizd az orvost, a vizit célját, az időszakot és az előző alkalom utáni szünetet. A szimuláció a tervezettnél rövidebb helyet is javasolhat. Ilyenkor külön jelzi az eltérést. Az ütközéseket a naptári idősáv kezdetétől a végéig vizsgálja, így a hosszabb vizithez szükséges többletidő szabadon maradhat más javaslatok számára.</p>
              <p>Nyisd le az <strong>Ellenőrizendő</strong> részt, ha megjelenik. A keresés kezelésenként legfeljebb 16 foglalható alkalmat és 80 különböző szabad helyet vizsgál. Ha egy előfeltétel már teljesült, de a teljesítés dátuma hiányzik, a szünetet a mai naptól számítja.</p>
            </section>

            <section>
              <h2>5. Szabad időpontok</h2>
              <p>Az <Link href="/time-slots" className="underline">Időablakok</Link> oldalon ellenőrizheted az orvosok szabad idősávjait. A <strong>Lehetséges vizitek</strong> bekapcsolásával külön lekérheted az időpontra váró alkalmakat, és mentés nélkül kipróbálhatsz más időtartamot vagy célt.</p>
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
              <p>Az <strong>Időpont részletei</strong> a beteg rögzített adatait nyitja meg. A <Link href="/calendar" className="underline">Naptár</Link> és a <Link href="/aftercare" className="underline">Visszarendelések</Link> oldalon ellenőrizheted a további időpontokat. A visszarendelési vázlatokat a frissítés és az oldal elhagyása törli.</p>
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
