import { Metadata } from 'next';
import Link from 'next/link';
import { BookOpen, ArrowLeft } from 'lucide-react';

export const metadata: Metadata = {
  title: 'Kezelési terv és ütemezés — Használati útmutató',
  description: 'Gyakorlati útmutató a kezelési terv sablonok és az ütemezés használatához',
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
                Utolsó frissítés <time dateTime="2026-12-15">2026. december 15.</time>
              </p>
            </div>
          </div>

          <div className="space-y-8 text-gray-700 dark:text-gray-300 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-gray-900 dark:[&_h2]:text-gray-100 [&_p+p]:mt-3">
            <section>
              <h2>1. Az első időpont lefoglalása</h2>
              <ol className="list-decimal pl-6 space-y-2">
                <li>A <Link href="/patients" className="underline">Betegek</Link> oldalon keresd meg a beteget. Ellenőrizd az adatait, majd nyisd meg a <strong>Kezelések</strong> fület.</li>
                <li>Válaszd ki a megfelelő nyitott kezelést. Ha egy régi hivatkozás már nem érvényes, ellenőrizd a kezelés kezdetét és a tervet, mielőtt továbblépsz.</li>
                <li>Nyisd meg a <strong>Kezeléstervezőt</strong> a naptár ikonnal. Válaszd ki a tervezett alkalmat, majd egy szabad időpontot a megfelelő orvosnál.</li>
                <li>Kattints az <strong>Időpont foglalása</strong> gombra. A <strong>Foglalás megerősítése</strong> ablakban ellenőrizd az adatokat, majd válaszd a <strong>Lefoglalom</strong> gombot.</li>
              </ol>
              <p className="mt-3">Ha az időpont közben foglalttá vált, frissítsd a listát és válassz másikat. Ha a foglalás sikerült, de az értesítés nem ment el, egyeztess a beteggel. Ilyenkor ne indíts újabb foglalást.</p>
            </section>

            <section>
              <h2>2. Kezelési terv és idővonal</h2>
              <p>Egy betegnek több kezelése is lehet. Egy kezeléshez tartozó időszakot és eseményeket együtt epizódnak nevezzük. A terv munkafázisai adják meg a feladatokat. Egy alkalmon több munkafázis is elvégezhető.</p>
              <p>A <Link href="/treatment-plans" className="underline">Kezelési tervek</Link> oldalon válaszd az <strong>Idővonal</strong> nézetet. Nézd meg, hány kezelés töltődött be. Ha hiányzik egy régebbi terv, tölts be további kezeléseket, és ellenőrizd a szűrőket.</p>
            </section>

            <section>
              <h2>3. Időpont módosítása és lezárása</h2>
              <p>A <strong>Kezelések</strong> fülön válaszd az <strong>Időpontok kezelése</strong> lehetőséget. Az <strong>Összes időpont · státusz és egyéb foglalás</strong> részben ellenőrizheted az időpontokat. A beteg időpontkérése még jóváhagyásra várhat.</p>
              <p>Átfoglaláshoz a Kezeléstervezőben válaszd ki a foglalt alkalmat és az új időpontot. Az <strong>Időpont áthelyezése</strong> után ellenőrizd a változást, majd kattints az <strong>Áthelyezem</strong> gombra.</p>
              <p>A megtörtént vizit eredményét rögzítsd. Téves eredmény javításakor add meg a módosítás okát. A lezárt kezelés előzményeit megtekintheted. Kontrollhoz keresd a <strong>Kontroll és visszarendelés</strong> részt.</p>
            </section>

            <section>
              <h2>4. Miért nem találok megfelelő időpontot?</h2>
              <p>Ellenőrizd az orvost, az időszakot és az alkalom hosszát. Ha több munkafázis tartozik egy alkalomhoz, mindegyiknek el kell férnie a választott időben.</p>
              <p>Ha a Kezeléstervező nem érhető el, ellenőrizd, hogy nyitott kezelést választottál-e, és van-e jogosultságod a módosításhoz. Elhunyt betegnek új időpont nem foglalható.</p>
            </section>

            <section>
              <h2>5. Szabad időpontok</h2>
              <p>Az <Link href="/time-slots" className="underline">Időpontok kezelése</Link> oldalon ellenőrizheted a kiírt időpontokat. Bekapcsolt Google Naptár-szinkronizálás esetén nézd meg az onnan átvett időpontokat is.</p>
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
              <p>Az adminisztrátorok az <strong>Időpontok kezelése</strong> oldalon a <strong>Kapacitás-pool beállítás</strong> részben adhatják meg, hány időpontot terveznek a különböző célokra.</p>
              <p>Az automatikus elosztás a heti célok szerint átsorolhatja a rugalmas szabad időpontokat. Foglalás előtt mindig ellenőrizd az aktuális kínálatot.</p>
            </section>

            <section>
              <h2>7. A várható befejezés</h2>
              <p>A becslés a korábbi kezelések időtartamára, a sablon munkafázisaira vagy az alapértelmezett időtartamokra épül. A P50 a középső becslés, a P80 több idővel számol.</p>
              <p>Ha a következő lépéshez nincs szabad időpont a tervezett időszakban, a befejezés későbbre tolódhat. Ellenőrizd, kiírható-e további időpont.</p>
            </section>

            <section>
              <h2>8. Napi teendők</h2>
              <p>A <Link href="/today" className="underline">Mai nap</Link> oldalon ellenőrizd a jóváhagyásra váró kéréseket és a <strong>Mai időpontok</strong> listáját. A feladatokat és az üzeneteket a saját oldalukon is megnyithatod.</p>
              <p>Ha az eredmény mentése után a rendszer kihagyott egy stádiumváltást, ellenőrizd a beteg <strong>Kezelések</strong> fülén az aktuális stádiumot.</p>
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
