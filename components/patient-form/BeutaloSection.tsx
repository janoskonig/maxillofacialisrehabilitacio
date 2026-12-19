'use client';

import { useState } from 'react';
import { UseFormRegister, UseFormWatch } from 'react-hook-form';
import { Patient } from '@/lib/types';
import { FileText } from 'lucide-react';
import { ReadField, ReadGrid, SectionShell, isEmptyValue } from './read/ReadView';

interface BeutaloSectionProps {
  register: UseFormRegister<Patient>;
  watch: UseFormWatch<Patient>;
  isViewOnly: boolean;
  alwaysEditing?: boolean;
  vanBeutalo: boolean;
  onVanBeutaloChange: () => void;
  doctorOptions: Array<{ name: string; intezmeny: string | null }>;
  institutionOptions: string[];
}

export function BeutaloSection({
  register,
  watch,
  isViewOnly,
  alwaysEditing = false,
  vanBeutalo,
  onVanBeutaloChange,
  doctorOptions,
  institutionOptions,
}: BeutaloSectionProps) {
  const [sectionEditing, setEditing] = useState(false);
  const editing = !isViewOnly && (alwaysEditing || sectionEditing);

  const beutaloOrvos = watch('beutaloOrvos');
  const beutaloIntezmeny = watch('beutaloIntezmeny');
  const beutaloIndokolas = watch('beutaloIndokolas');

  const missingCount = vanBeutalo
    ? [beutaloOrvos, beutaloIntezmeny].filter(isEmptyValue).length
    : 0;

  return (
    <SectionShell
      id="beutalo"
      title="Beutaló"
      icon={<FileText className="w-5 h-5" />}
      missingCount={missingCount}
      editing={editing}
      onToggleEdit={() => setEditing(e => !e)}
      isViewOnly={isViewOnly || alwaysEditing}
    >
      {editing ? (
        <>
          <div className="flex items-center mb-4">
            <input
              id="beutalo-toggle"
              type="checkbox"
              checked={vanBeutalo}
              onChange={onVanBeutaloChange}
              className="rounded border-gray-300 dark:border-gray-700 text-medical-primary focus:ring-medical-primary"
              disabled={isViewOnly}
            />
            <label htmlFor="beutalo-toggle" className="ml-2 text-sm text-gray-700 dark:text-gray-300">Van beutaló?</label>
          </div>

          {vanBeutalo && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor="patient-beutaloOrvos" className="form-label">Beutaló orvos</label>
                <input
                  id="patient-beutaloOrvos" {...register('beutaloOrvos')}
                  list="beutalo-orvos-options"
                  className="form-input"
                  placeholder="Beutaló orvos neve"
                  readOnly={isViewOnly}
                  disabled={!vanBeutalo}
                />
                <datalist id="beutalo-orvos-options">
                  {doctorOptions.map((doctor) => (
                    <option key={doctor.name} value={doctor.name} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="patient-beutaloIntezmeny" className="form-label">Beutaló intézmény</label>
                <input
                  id="patient-beutaloIntezmeny" {...register('beutaloIntezmeny')}
                  list="beutalo-intezmeny-options"
                  className="form-input"
                  placeholder="Válasszon vagy írjon be új intézményt..."
                  readOnly={isViewOnly}
                  disabled={!vanBeutalo}
                />
                <datalist id="beutalo-intezmeny-options">
                  {institutionOptions.map((option) => (
                    <option key={option} value={option} />
                  ))}
                </datalist>
              </div>
              <div className="md:col-span-2">
                <label htmlFor="patient-beutaloIndokolas" className="form-label">Indokolás</label>
                <textarea
                  id="patient-beutaloIndokolas" {...register('beutaloIndokolas')}
                  rows={3}
                  className="form-input"
                  placeholder="Miért kapott beutalót?"
                  readOnly={isViewOnly}
                  disabled={!vanBeutalo}
                />
              </div>
            </div>
          )}
        </>
      ) : vanBeutalo ? (
        <ReadGrid>
          <ReadField label="Beutaló orvos" value={beutaloOrvos} />
          <ReadField label="Beutaló intézmény" value={beutaloIntezmeny} />
          {!isEmptyValue(beutaloIndokolas) && (
            <ReadField label="Indokolás" value={beutaloIndokolas} full />
          )}
        </ReadGrid>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">Nincs beutaló rögzítve.</p>
      )}
    </SectionShell>
  );
}
