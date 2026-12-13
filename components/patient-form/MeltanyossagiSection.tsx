'use client';

import { UseFormWatch } from 'react-hook-form';
import { Patient } from '@/lib/types';
import { FileText, Download } from 'lucide-react';
import { ReadField, ReadGrid, SectionShell, isEmptyValue } from './read/ReadView';
import Link from 'next/link';
import { episodeAnamnesisHref } from '@/lib/episode-overview';

interface MeltanyossagiSectionProps {
  episodeId?:string|null;
  clinicalReviewId?:string|null;
  watch: UseFormWatch<Patient>;
  isViewOnly: boolean;
  patientId: string;
  currentPatientName: string | null | undefined;
  showToast: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => string;
}

export function MeltanyossagiSection({
  episodeId=null,clinicalReviewId=null,
  watch,
  isViewOnly,
  patientId,
  currentPatientName,
  showToast,
}: MeltanyossagiSectionProps) {
  const kortortenet = watch('kortortenetiOsszefoglalo') as unknown as string | undefined;
  const szakvelemeny = watch('szakorvosiVelemény') as unknown as string | undefined;
  const missingCount = [kortortenet, szakvelemeny].filter(isEmptyValue).length;

  const downloadDoc = async (path: string, filenamePrefix: string, ext: string, progress: string) => {
    if (!patientId) {
      showToast('Először mentse el a beteg adatait!', 'error');
      return;
    }
    try {
      showToast(progress, 'info');
      const query=episodeId?`?episodeId=${encodeURIComponent(episodeId)}${clinicalReviewId?`&clinicalReviewId=${encodeURIComponent(clinicalReviewId)}`:''}`:'';
      const response = await fetch(`/api/patients/${patientId}/${path}${query}`, { method: 'GET', credentials: 'include' });
      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || 'Dokumentum generálási hiba');
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${filenamePrefix}_${currentPatientName || 'Beteg'}_${Date.now()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      showToast('Dokumentum sikeresen generálva', 'success');
    } catch (error) {
      console.error('Dokumentum generálási hiba:', error);
      showToast(error instanceof Error ? error.message : 'Hiba történt a dokumentum generálása során', 'error');
    }
  };

  return (
    <SectionShell
      id="meltanyossagi"
      title="Korábbi adatok és beutaló"
      icon={<FileText className="w-5 h-5" />}
      missingCount={0}
      editing={false}
      onToggleEdit={() => {}}
      isViewOnly
    >
        <div className="space-y-3 text-sm">
          <p>A kérelemhez a kiválasztott vizsgálat kórtörténeti összefoglalóját és szakorvosi véleményét használjuk.{' '}
            <Link className="underline" href={episodeAnamnesisHref(patientId, episodeId, clinicalReviewId)}>Vizsgálat megnyitása</Link>
          </p>
          {missingCount < 2 && (
            <details>
              <summary className="cursor-pointer min-h-11 py-3 font-medium">Korábbi kartonadatok megtekintése</summary>
              <p className="mb-2">Ezek a korábbi szövegek csak a vizsgálatba átvéve kerülnek a kérelembe.</p>
              <ReadGrid>
                <ReadField label="Kórtörténeti összefoglaló" value={kortortenet} full />
                <ReadField label="Szakorvosi vélemény" value={szakvelemeny} full />
              </ReadGrid>
            </details>
          )}
        </div>

      {/* Dokumentum generálás — olvasó módban is elérhető */}
      {!isViewOnly && (
        <div className="pt-4 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => downloadDoc('generate-allergy-referral-docx', 'Allergia_vizsgalat_kerese', 'docx', 'Beutaló elkészítése…')}
            className="btn-secondary flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
            Beutaló allergiavizsgálatra
          </button>
        </div>
      )}
    </SectionShell>
  );
}
