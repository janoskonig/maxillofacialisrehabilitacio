'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { Patient, patientQuickIntakeSchema } from '@/lib/types';
import { savePatient } from '@/lib/storage';
import { PatientForm } from '@/components/PatientForm';
import { useToast } from '@/contexts/ToastContext';
import { AppShell, type BeforeLeave } from '@/components/layout/AppShell';

/** Gyors felvétel: csak alap- és szűkített személyes mezők; a többi a beteg lapon. */
const NEW_PATIENT_INTAKE_SECTIONS = ['alapadatok', 'szemelyes'] as const;

/** Kis szünet, hogy a „mentés + átirányítás” üzenet elolvasható legyen a lapváltás előtt */
const REDIRECT_AFTER_SAVE_MS = 950;

export default function NewPatientPage() {
  const router = useRouter();
  const beforeLeave = useRef<BeforeLeave | null>(null);
  const { showToast } = useToast();
  const [authorizedUser, setAuthorizedUser] = useState<AuthUser | null>(null);
  const authorized = !!authorizedUser;

  useEffect(() => {
    const checkAuth = async () => {
      const user = await getCurrentUser();
      if (!user) {
        router.push('/login');
        return;
      }
      if (user.role !== 'admin' && user.role !== 'fogpótlástanász' && user.role !== 'beutalo_orvos') {
        router.push('/patients');
        return;
      }
      setAuthorizedUser(user);
    };
    checkAuth();
  }, [router]);

  const handleSave = async (patientData: Patient, options?: { source: 'auto' | 'manual' }) => {
    const source = options?.source || 'manual';

    try {
      // A PatientForm már elvégezte a POST/PUT-ot (usePatientAutoSave.performSave), és id-val hív vissza.
      // Itt nem szabad csak return-elni: akkor a /patients/new URL és az „Új beteg” fejléc maradna,
      // miközben már létezik patient ID (ellentmondó UX).
      if (patientData.id) {
        if (source === 'manual') {
          showToast(
            'A törzsadatokat mentettük. A kartonon indíthatsz új epizódot.',
            'info',
            4500
          );
          window.setTimeout(() => {
            router.replace(`/patients/${patientData.id}/view`);
          }, REDIRECT_AFTER_SAVE_MS);
        }
        // Automatikus mentés: ne navigáljunk el gépelés közben; a user kézi mentéssel vagy további
        // művelettel (pl. időpont) kerülhet a beteg lapra.
        return;
      }

      // Védőút: ha valaki mentés nélküli adattal hívná (ritka, régi hívások)
      const validatedPatient = patientQuickIntakeSchema.parse(patientData);
      const savedPatient = await savePatient(validatedPatient,{scope:'profile'});

      if (source === 'manual') {
        if (savedPatient?.id) {
          showToast(
            'A törzsadatokat mentettük. A kartonon indíthatsz új epizódot.',
            'info',
            4500
          );
          window.setTimeout(() => {
            router.replace(`/patients/${savedPatient.id}/view`);
          }, REDIRECT_AFTER_SAVE_MS);
        } else {
          showToast('Beteg adatai elmentve, de nem kaptunk azonosítót — vissza a főoldalra.', 'info');
          router.replace('/');
        }
      }
    } catch (error: any) {
      let errorMessage = 'Kérjük, ellenőrizze az összes kötelező mezőt és próbálja újra.';
      if (error instanceof Error) {
        errorMessage = error.message;
      } else if (error?.message) {
        errorMessage = error.message;
      }

      if (errorMessage.includes('Failed to fetch') || errorMessage.includes('Load failed') || errorMessage.includes('csatlakozni')) {
        errorMessage = 'Nem sikerült csatlakozni a szerverhez. Ellenőrizze az internetkapcsolatot és próbálja újra.';
      }

      if (source === 'manual') {
        showToast(`Hiba a mentés során: ${errorMessage}`, 'error');
      }
    }
  };

  const handleCancel = () => {
    router.push('/patients');
  };

  if (!authorized) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-medical-primary mx-auto mb-4"></div>
          <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
        </div>
      </div>
    );
  }

  return (
    <AppShell beforeLeaveRef={beforeLeave} authenticatedUser={authorizedUser ?? undefined} title="Új beteg" maxWidth="lg">
      <p className="text-xs text-gray-500 dark:text-gray-400 font-medium mb-4">
        Töltse ki a csillaggal jelölt mezőket, majd válassza a „Beteg mentése” gombot. A betegkartonon ezután indíthat új epizódot és vizsgálatot.
      </p>
      <PatientForm
        beforeLeaveRef={beforeLeave}
        patient={null}
        onSave={handleSave}
        onCancel={handleCancel}
        isViewOnly={false}
        showOnlySections={[...NEW_PATIENT_INTAKE_SECTIONS]}
        minimalNewPatient
      />
    </AppShell>
  );
}
