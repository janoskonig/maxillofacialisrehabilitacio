'use client';

import { useState } from 'react';
import { UseFormRegister, FieldErrors, UseFormWatch } from 'react-hook-form';
import { Patient } from '@/lib/types';
import { isHardRequiredField, isRecommendedField } from '@/lib/clinical-rules';
import { User, AlertTriangle } from 'lucide-react';
import { ReadField, ReadGrid, SectionShell, isEmptyValue } from './read/ReadView';
import { FieldErrorText, fieldAriaProps } from './field-a11y';

interface AlapadatokSectionProps {
  register: UseFormRegister<Patient>;
  watch: UseFormWatch<Patient>;
  errors: FieldErrors<Patient>;
  isViewOnly: boolean;
  alwaysEditing?: boolean;
  handleTAJChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handlePhoneChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  sectionErrors: Record<string, number>;
  userRole?: string;
  tajChecksumWarning?: boolean;
  /** Gyors új beteg: kötelező név+TAJ; telefon és email opcionális (nem NEAK lista) */
  minimalNewPatient?: boolean;
}

export function AlapadatokSection({
  register,
  watch,
  errors,
  isViewOnly,
  alwaysEditing = false,
  handleTAJChange,
  handlePhoneChange,
  userRole,
  tajChecksumWarning,
  minimalNewPatient = false,
}: AlapadatokSectionProps) {
  const isTechnikus = userRole === 'technikus';
  const [sectionEditing, setEditing] = useState(!isViewOnly && minimalNewPatient);
  const editing = !isViewOnly && (alwaysEditing || sectionEditing);
  const req = (key: keyof Patient) =>
    minimalNewPatient
      ? key === 'nev' || key === 'taj'
      : isHardRequiredField(key);
  // Ajánlott (nem kötelező) mező — pl. email: borostyán jelzés, nem piros „kötelező".
  const recommended = (key: keyof Patient) => !minimalNewPatient && isRecommendedField(key);

  const nev = watch('nev');
  const taj = watch('taj');
  const telefonszam = watch('telefonszam');
  const email = watch('email');

  // Hiányzó adatok száma a látható mezőkből.
  const missingCount = [
    { v: nev, req: req('nev'), show: true },
    { v: taj, req: req('taj'), show: !isTechnikus },
    { v: telefonszam, req: false, show: !isTechnikus },
    { v: email, req: req('email'), show: !isTechnikus },
  ].filter(f => f.show && isEmptyValue(f.v)).length;

  return (
    <SectionShell
      id="alapadatok"
      title="Alapadatok"
      icon={<User className="w-5 h-5" />}
      missingCount={missingCount}
      editing={editing}
      onToggleEdit={() => setEditing(e => !e)}
      isViewOnly={isViewOnly || alwaysEditing}
    >
      {editing ? (
        <div className="space-y-4">
          <div>
            <label htmlFor="patient-nev" className={`form-label ${req('nev') ? 'form-label-required' : ''}`}>Név</label>
            <input
              id="patient-nev"
              {...register('nev')} aria-required={req('nev')}
              className="form-input"
              placeholder="Teljes név"
              readOnly={isViewOnly}
              {...fieldAriaProps('nev', !!errors.nev)}
            />
            <FieldErrorText name="nev" message={errors.nev?.message} />
          </div>
          {!isTechnikus && (
            <>
              <div>
                <label htmlFor="patient-taj" className={`form-label ${req('taj') ? 'form-label-required' : ''}`}>TAJ</label>
                <input
                  id="patient-taj"
                  {...register('taj')} aria-required={req('taj')}
                  onChange={handleTAJChange}
                  className={`form-input ${errors.taj ? 'border-red-500' : tajChecksumWarning ? 'border-amber-400' : ''}`}
                  placeholder="000-000-000"
                  readOnly={isViewOnly}
                  {...fieldAriaProps('taj', !!errors.taj, 'taj-help')}
                />
                {errors.taj ? (
                  <FieldErrorText name="taj" message={errors.taj.message} />
                ) : tajChecksumWarning ? (
                  <p id="taj-help" className="text-amber-600 dark:text-amber-300 text-xs mt-1 flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 flex-shrink-0" aria-hidden="true" />
                    Az ellenőrző számjegy nem megfelelő. Kérjük, ellenőrizze a TAJ számot.
                  </p>
                ) : (
                  <p id="taj-help" className="text-gray-500 dark:text-gray-400 text-xs mt-1">Formátum: XXX-XXX-XXX (9 számjegy)</p>
                )}
              </div>
              <div>
                <label htmlFor="patient-telefonszam" className="form-label">
                  Telefonszám
                  {minimalNewPatient && <span className="font-normal text-gray-500 dark:text-gray-400"> (opcionális)</span>}
                </label>
                <input
                  id="patient-telefonszam"
                  {...register('telefonszam')} type="tel" autoComplete="tel"
                  onChange={handlePhoneChange}
                  className={`form-input ${errors.telefonszam ? 'border-red-500' : ''}`}
                  placeholder="+36..."
                  readOnly={isViewOnly}
                  {...fieldAriaProps('telefonszam', !!errors.telefonszam)}
                />
                <FieldErrorText name="telefonszam" message={errors.telefonszam?.message} />
              </div>
              <div>
                <label htmlFor="patient-email" className={`form-label ${req('email') ? 'form-label-required' : ''}`}>
                  Email
                  {minimalNewPatient ? (
                    <span className="font-normal text-gray-500 dark:text-gray-400"> (opcionális)</span>
                  ) : recommended('email') ? (
                    <span className="font-normal text-gray-500 dark:text-gray-400"> (ajánlott, nem kötelező)</span>
                  ) : null}
                </label>
                <input
                  id="patient-email"
                  {...register('email')} aria-required={req('email')}
                  type="email"
                  className={`form-input ${errors.email ? 'border-red-500' : ''}`}
                  placeholder="nev@example.com"
                  readOnly={isViewOnly}
                  {...fieldAriaProps('email', !!errors.email)}
                />
                <FieldErrorText name="email" message={errors.email?.message} />
              </div>
            </>
          )}
        </div>
      ) : (
        <ReadGrid>
          <ReadField label="Név" value={nev} required={req('nev')} full />
          {!isTechnikus && (
            <>
              <ReadField label="TAJ" value={taj} required={req('taj')} />
              <ReadField label="Telefonszám" value={telefonszam} accent />
              <ReadField label="Email" value={email} required={req('email')} accent full />
            </>
          )}
        </ReadGrid>
      )}
    </SectionShell>
  );
}
