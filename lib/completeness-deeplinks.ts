import {episodeOhipHref,newReviewHref} from '@/lib/episode-overview';

/**
 * Adat-teljességi hiány → a betegűrlap megfelelő füle + szekció-horgonya.
 *
 * Közös forrás a vezetői adat-teljesség riporthoz
 * (`app/tasks/overview/data-completeness/page.tsx`) és a beteg-fejléc kattintható
 * hiány-checklistjéhez (`components/PatientHeaderBar.tsx`), hogy a két helyen
 * azonos legyen a deep-link célzás. A kulcsok a `getPatientDataCompleteness()`
 * MissingItem.key értékeivel egyeznek.
 */
export const FIELD_TARGET: Record<string, { tab: string; anchor: string }> = {
  nev: { tab: 'alapadatok', anchor: 'section-alapadatok' },
  nem: { tab: 'alapadatok', anchor: 'section-szemelyes' },
  szuletesiDatum: { tab: 'alapadatok', anchor: 'section-szemelyes' },
  taj: { tab: 'alapadatok', anchor: 'section-alapadatok' },
  email: { tab: 'alapadatok', anchor: 'section-alapadatok' },
  'doc:op': { tab: 'adminisztracio', anchor: 'section-adminisztracio' },
  kezelesreErkezesIndoka: { tab: 'attekintes', anchor: 'karton-indok' },
  diagnozis: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  meglevoFogak: { tab: 'anamnezis', anchor: 'section-betegvizsgalat' },
  ohipT0: { tab: 'anamnezis', anchor: 'section-ohip14' },
  bno: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  beutaloIndokolas: { tab: 'attekintes', anchor: 'karton-beutalo' },
  mutetLeiras: { tab: 'attekintes', anchor: 'karton-mutetek' },
  mutetIdeje: { tab: 'attekintes', anchor: 'karton-mutetek' },
  szovettan: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  tnmStaging: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  maxillaDefektusRaszter: { tab: 'anamnezis', anchor: 'section-betegvizsgalat' },
  mandibulaDefektusRaszter: { tab: 'anamnezis', anchor: 'section-betegvizsgalat' },
  radioterapiaDozis: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  dohanyzas: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  alkohol: { tab: 'anamnezis', anchor: 'section-anamnezis' },
  felsoFogpotlasElegedett: { tab: 'anamnezis', anchor: 'section-betegvizsgalat' },
  alsoFogpotlasElegedett: { tab: 'anamnezis', anchor: 'section-betegvizsgalat' },
};

/** A betegűrlap deep-link URL-je egy adott hiányzó mező-kulcshoz. */
export function completenessEditHref(patientId: string, fieldKey: string, episodeId?: string|null): string {
  const target = FIELD_TARGET[fieldKey] ?? { tab: 'anamnezis', anchor: 'section-anamnezis' };
  if (fieldKey === 'ohipT0') return episodeOhipHref(patientId,episodeId,'T0');
  if (target.tab === 'anamnezis' || target.anchor === 'karton-mutetek' || target.anchor === 'karton-indok') {
    return newReviewHref(patientId,episodeId);
  }
  const query = new URLSearchParams({tab:target.tab});
  if (episodeId) query.set('episodeId',episodeId);
  return `/patients/${patientId}/view?${query}#${target.anchor}`;
}
