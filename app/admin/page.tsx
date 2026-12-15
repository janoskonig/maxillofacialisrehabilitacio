'use client';

import { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { Settings, ListOrdered, Users, ShieldAlert } from 'lucide-react';
import { CarePathwaysEditor } from '@/components/admin/CarePathwaysEditor';
import { StageCatalogEditor } from '@/components/admin/StageCatalogEditor';
import { StepCatalogEditor } from '@/components/admin/StepCatalogEditor';
import { TreatmentTypesEditor } from '@/components/admin/TreatmentTypesEditor';
import { ToothTreatmentCatalogEditor } from '@/components/admin/ToothTreatmentCatalogEditor';
import { InstitutionsEditor } from '@/components/admin/InstitutionsEditor';
import { AppShell } from '@/components/layout/AppShell';
import { UserManagementTab } from './_components/UserManagementTab';
import { PatientMerge } from '@/components/admin/PatientMerge';
import { DuplicateDetector } from '@/components/admin/DuplicateDetector';
import { SchedulingIntegrityPanel } from '@/components/admin/SchedulingIntegrityPanel';

export default function AdminPage() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const [adminTab, setAdminTab] = useState<'felhasznalok' | 'folyamatok' | 'merge' | 'integritas'>('felhasznalok');
  const [editPathwayId, setEditPathwayId] = useState<string | null>(null);
  const carePathwaysRef = useRef<HTMLDivElement>(null);

  const effectiveTab = currentUser?.role === 'fogpótlástanász' ? 'folyamatok' : adminTab;

  useEffect(() => {
    const checkAuth = async () => {
      const user = await getCurrentUser();
      if (!user) { router.push('/login'); return; }
      setCurrentUser(user);
      setAuthorized(user.role === 'admin' || user.role === 'fogpótlástanász');
      setLoading(false);
    };
    checkAuth();
  }, [router]);

  useEffect(() => {
    if (editPathwayId && carePathwaysRef.current) {
      carePathwaysRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [editPathwayId]);

  if (loading) {
    return (<div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center"><p className="text-gray-600 dark:text-gray-400">Betöltés...</p></div>);
  }

  if (!authorized) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-gray-900 shadow rounded-lg p-6 max-w-md w-full text-center">
          <p className="text-gray-700 dark:text-gray-300">Nincs jogosultsága az admin felülethez.</p>
          <button className="btn-secondary mt-4" onClick={() => router.push('/')}>Vissza a főoldalra</button>
        </div>
      </div>
    );
  }

  return (
    <AppShell authenticatedUser={currentUser ?? undefined}
      title="Adminisztráció"
      backTo="/"
      maxWidth="full"
    >
      {currentUser?.role === 'admin' && <div role="group" aria-label="Adminisztrációs területek" className="grid gap-px grid-cols-2 lg:grid-cols-4 mb-5 bg-gray-200 dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-800 overflow-hidden">
          {currentUser?.role === 'admin' && (
            <button aria-pressed={effectiveTab === 'felhasznalok'} onClick={() => setAdminTab('felhasznalok')} className={`px-1.5 sm:px-4 py-2 min-h-11 justify-center text-sm font-medium transition-colors ${effectiveTab === 'felhasznalok' ? 'bg-medical-primary text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50'}`}>
              Felhasználók
            </button>
          )}
          <button aria-pressed={effectiveTab === 'folyamatok'} onClick={() => setAdminTab('folyamatok')} className={`px-1.5 sm:px-4 py-2 min-h-11 justify-center text-sm font-medium transition-colors flex items-center gap-1 ${effectiveTab === 'folyamatok' ? 'bg-medical-primary text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50'}`}>
            <Settings className="hidden sm:block w-4 h-4" />
            Folyamatok
          </button>
          {currentUser?.role === 'admin' && (
            <button aria-pressed={effectiveTab === 'merge'} onClick={() => setAdminTab('merge')} className={`px-1.5 sm:px-4 py-2 min-h-11 justify-center text-sm font-medium transition-colors flex items-center gap-1 ${effectiveTab === 'merge' ? 'bg-medical-primary text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50'}`}>
              <Users className="hidden sm:block w-4 h-4" />
              Összevonás
            </button>
          )}
          {currentUser?.role === 'admin' && (
            <button aria-pressed={effectiveTab === 'integritas'} onClick={() => setAdminTab('integritas')} className={`px-1.5 sm:px-4 py-2 min-h-11 justify-center text-sm font-medium transition-colors flex items-center gap-1 ${effectiveTab === 'integritas' ? 'bg-medical-primary text-white' : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800/50'}`}>
              <ShieldAlert className="hidden sm:block w-4 h-4" />
              Ütemezési integritás
            </button>
          )}
      </div>}
      {effectiveTab === 'integritas' ? (
          <section className="card" aria-labelledby="section-scheduling-integrity">
            <div className="mb-4">
              <h2 id="section-scheduling-integrity" className="text-lg font-semibold text-gray-900 dark:text-gray-100">Ütemezési integritás</h2>
            </div>
            <SchedulingIntegrityPanel />
          </section>
        ) : effectiveTab === 'merge' ? (
          <div className="space-y-8">
            <section className="card" aria-labelledby="section-duplicates">
              <div className="mb-4">
                <h2 id="section-duplicates" className="text-lg font-semibold text-gray-900 dark:text-gray-100">Duplikátum-figyelő</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Automatikus felismerés: azonos TAJ, név, születési dátum, telefonszám vagy email alapján.</p>
              </div>
              <DuplicateDetector />
            </section>

            <section className="card" aria-labelledby="section-merge">
              <div className="mb-4">
                <h2 id="section-merge" className="text-lg font-semibold text-gray-900 dark:text-gray-100">Kézi összevonás</h2>
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Ha a fenti figyelő nem találta meg — keresd meg és vond össze kézzel.</p>
              </div>
              <PatientMerge />
            </section>
          </div>
        ) : effectiveTab === 'folyamatok' ? (
          <div className="space-y-8">
            {/* Alszekció-választó — ugró hivatkozások a folyamat-szerkesztőkhöz */}
            <nav className="sticky top-2 z-10 card !p-2 flex flex-wrap gap-1.5" aria-label="Folyamat-szekciók">
              {[
                ['#section-treatment-types', '1. Kezeléstípusok'],
                ['#section-care-pathways', '2. Kezelési terv sablonok'],
                ['#section-step-catalog', '3. Részlépések'],
                ['#section-stage-catalog', '4. Stádiumok'],
                ['#section-tooth-treatment-catalog', '5. Fog-szintű típusok'],
              ].map(([href, label]) => (
                <a
                  key={href}
                  href={href}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-gray-800 hover:bg-medical-primary/10 hover:text-medical-primary transition-colors"
                >
                  {label}
                </a>
              ))}
            </nav>

            <div className="card border-l-4 border-blue-500 bg-blue-50/40 dark:bg-blue-950/40">
              <div className="flex items-start gap-3">
                <ListOrdered className="w-5 h-5 text-blue-600 dark:text-blue-300 shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-base font-semibold text-blue-900 dark:text-blue-200 mb-2">Mikor mit szerkesztesz</h3>
                  <p className="text-sm text-blue-800 dark:text-blue-300 mb-2">
                    A beteg űrlap <strong>Kezelési terv</strong> szekciójában a három kategória (Felső állcsont, Alsó állcsont, Arcot érintő rehabilitáció) <strong>fix, itt nem szerkeszthető</strong>.
                  </p>
                  <ol className="text-sm text-blue-900 dark:text-blue-200 space-y-2 list-decimal list-inside">
                    <li><strong>Kezeléstípusok</strong> — A „Tervezett fogpótlás típusa" legördülő opciói.</li>
                    <li><strong>Kezelési terv sablonok</strong> — Lépéssor egy típus vagy indikációhoz.</li>
                    <li><strong>Részlépések</strong> — A lépések megjelenítési nevei.</li>
                    <li><strong>Stádiumok</strong> — Stádium katalógus indikáció szerint.</li>
                    <li><strong>Fog-szintű kezelési típusok</strong> — Kezelések fogakhoz rendelése.</li>
                  </ol>
                </div>
              </div>
            </div>

            <div className="card border-l-4 border-amber-400 bg-amber-50/30 dark:bg-amber-950/40">
              <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200 mb-1">Epizódok és stádiumok szerkesztése (betegnél)</h3>
              <p className="text-sm text-amber-800 dark:text-amber-300 mb-2">A beteg profiljánál a „Stádiumok" oldalon állítható.</p>
              <Link href="/" className="text-sm text-medical-primary hover:underline font-medium">Beteglista megnyitása →</Link>
            </div>

            <section className="card" aria-labelledby="section-treatment-types">
              <div className="mb-4"><h2 id="section-treatment-types" className="text-lg font-semibold text-gray-900 dark:text-gray-100">1. Kezeléstípusok</h2></div>
              <TreatmentTypesEditor onEditPathway={(id) => setEditPathwayId(id)} />
            </section>

            <section ref={carePathwaysRef} className="card" aria-labelledby="section-care-pathways">
              <div className="mb-4"><h2 id="section-care-pathways" className="text-lg font-semibold text-gray-900 dark:text-gray-100">2. Kezelési terv sablonok</h2></div>
              <CarePathwaysEditor editPathwayId={editPathwayId} onEditPathwayIdClear={() => setEditPathwayId(null)} />
            </section>

            <section className="card" aria-labelledby="section-step-catalog">
              <div className="mb-4"><h2 id="section-step-catalog" className="text-lg font-semibold text-gray-900 dark:text-gray-100">3. Részlépések</h2></div>
              <StepCatalogEditor />
            </section>

            <section className="card" aria-labelledby="section-stage-catalog">
              <div className="mb-4"><h2 id="section-stage-catalog" className="text-lg font-semibold text-gray-900 dark:text-gray-100">4. Stádiumok</h2></div>
              <StageCatalogEditor />
            </section>

            <section className="card" aria-labelledby="section-tooth-treatment-catalog">
              <div className="mb-4"><h2 id="section-tooth-treatment-catalog" className="text-lg font-semibold text-gray-900 dark:text-gray-100">5. Fog-szintű kezelési típusok</h2></div>
              <ToothTreatmentCatalogEditor />
            </section>

            <section aria-labelledby="section-institutions">
              <InstitutionsEditor />
            </section>
          </div>
        ) : (
          <UserManagementTab />
        )}
    </AppShell>
  );
}
