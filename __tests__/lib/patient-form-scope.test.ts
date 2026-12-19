import { expect, it } from 'vitest';
import { patientSchema } from '@/lib/types';
import { patientFormFields } from '@/lib/patient-chart/form-scope';
import { newReviewHref } from '@/lib/episode-overview';
import { completenessEditHref } from '@/lib/completeness-deeplinks';

const profile = { id: 'patient-1', nev: 'Minta Dénes', updatedAt: '2026-02-02T00:00:00Z' };
const patient = patientSchema.parse({ ...profile, primerMutetLeirasa: 'Előzmény', meglevoFogak: {} });

it('a törzsadatokkal nem küldjük újra a rejtett klinikai mezőket, az ütközésvizsgálat megmarad', () => {
  expect(patientFormFields(patient, 'profile')).toEqual(profile);
  expect(patientFormFields(patient, 'documents')).toEqual({ id: profile.id, updatedAt: profile.updatedAt });
  expect(patientFormFields(patient)).toEqual(patient);
});

it('csak a kifejezetten megnyitott beutaló három mezőjét küldi a törzsadatokkal', () => {
  const referral = { beutaloOrvos: 'Minta Orvos', beutaloIntezmeny: 'Minta', beutaloIndokolas: null };
  const full = { ...patient, ...referral, mutetIdeje: '2023-02-01', szovettaniDiagnozis: 'Megőrzendő' };
  expect(patientFormFields(full, 'profile-referral')).toEqual({ ...profile, ...referral });
  expect(patientFormFields(full, 'profile')).toEqual(profile);
  expect(patientFormFields(full, 'documents')).toEqual({ id: profile.id, updatedAt: profile.updatedAt });
  expect(patientFormFields(patient, 'profile-referral')).toEqual(profile);
});

it('a vizsgálat linkje megőrzi az időpontot és a kijelölt epizódot', () => {
  expect(newReviewHref('p', 'e', 'a')).toBe(
    '/patients/p/episodes?episodeId=e&appointmentId=a&newReview=1#adatfelulvizsgalat',
  );
  expect(newReviewHref('p')).toBe('/patients/p/episodes?newReview=1#adatfelulvizsgalat');
});

it('a hiánylistából a megfelelő epizódban pótolható a klinikai adat, az OHIP és a törzsadat külön nyílik', () => {
  for (const field of ['diagnozis', 'kezelesreErkezesIndoka', 'mutetLeiras', 'meglevoFogak']) {
    expect(completenessEditHref('p', field, 'e')).toBe(newReviewHref('p', 'e'));
  }
  expect(completenessEditHref('p', 'ohipT0', 'e')).toBe('/patients/p/anamnesis?episodeId=e&timepoint=T0#section-ohip14');
  expect(completenessEditHref('p', 'nev', 'e')).toBe(
    '/patients/p/view?tab=alapadatok&episodeId=e#section-alapadatok',
  );
});
