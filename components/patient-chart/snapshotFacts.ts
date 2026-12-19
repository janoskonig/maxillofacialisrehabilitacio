import type { Patient } from '@/lib/types';
import type { ChartExam } from '@/lib/patient-chart/model';
import type { EpisodeClinicalReview as Review } from '@/lib/episode-clinical/model';
import type { FieldMap } from '@/lib/episode-clinical/guide';
import type { Workspace } from '@/lib/episode-clinical/guide-data';
import { allergySummary } from '@/lib/episode-clinical/history';

// Only use final, active versions accepted by the chart. The workspace also
// includes templates, drafts and older versions, which can contradict them.
export function finalReviews(
  patientId: string, exams: ChartExam[], workspace: Workspace | null,
): Review[] {
  if (!workspace || workspace.episode?.id !== exams[0]?.episodeId) return [];
  const byId = new Map<string, Review>();
  const candidates = [
    ...(workspace.history ?? []), workspace.current, ...(workspace.guidedContext?.reviews ?? []),
  ];
  for (const review of candidates) {
    if (review?.content && review.patientId === patientId) byId.set(review.id, review);
  }
  return exams.flatMap(exam => {
    const review = byId.get(exam.id);
    return review && review.episodeId === exam.episodeId ? [review] : [];
  });
}

export function join(...parts: unknown[]) {
  return Array.from(new Set(parts.flatMap(p => typeof p === 'string' && p.trim() ? [p.trim()] : []))).join(' · ');
}

const missing = { refused: 'Nem kívánt válaszolni', notAsked: 'Nem kérdezték', na: 'Nem alkalmazható' };

function period(r: FieldMap) {
  if (r.start && r.end) return r.start + ' – ' + r.end;
  if (r.start) return 'Kezdés ' + r.start;
  if (r.end) return 'Befejezés ' + r.end;
}

function medication(r: FieldMap) {
  return join(r.name, r.type, r.route, r.dose, r.frequency, period(r),
    r.active && 'Folyamatban – ' + r.active, r.last && 'Utolsó adag ' + r.last, r.note);
}

function factValues(patient: Patient, review?: Review) {
  const g = review?.content.guided;
  const f = g?.fields ?? {};
  const rows = g?.rows ?? {};
  // Never fill a finalized observation with undated patient defaults.
  const a = review ? review.content.anamnesis : patient;
  const answer = (key: string) => g?.missing?.[key] ? missing[g.missing[key]] : f[key];
  const yesNo = (value?: boolean | null) => value === true ? 'Igen' : review && value === false ? 'Nem' : '';
  const rowText = (key: string, display: (row: FieldMap) => string) =>
    rows[key]?.map(display).filter(Boolean).join('\n');
  const radiation = rowText('radiation', r => join(r.area, r.jaw, r.dose ? r.dose + ' Gy' : r.unknown, period(r), r.note));
  const allergy = g?.fields && g.rows && allergySummary(g);
  return {
    'Allergia': allergy || join(answer('allergy'), f.allergen),
    'Vérhígító': join(answer('anticoagulant'), rowText('bloodThinners', medication) || f.drug),
    'Társbetegségek': join(answer('comorbidities'), f.comorbidityOther),
    'Diagnózis · BNO': join(answer('diagnosis') || a?.diagnozis, answer('bno') || a?.bno),
    'Panasz': join(answer('complaint')),
    'Kórtörténeti összefoglaló': join(review?.content.anamnesis?.kortortenetiOsszefoglalo),
    'Korábbi primer műtét': join(review?.content.anamnesis?.primerMutetLeirasa, review?.content.anamnesis?.mutetIdeje),
    'Nyaki blokkdisszekció': join(review?.content.anamnesis?.nyakiBlokkdisszekcio),
    'Veleszületett eltérések miatti műtétek': join(review?.content.anamnesis?.veleszuletettMutetekLeirasa),
    'Traumás előzmények': join(f.accident || a?.balesetIdopont, f.cause || a?.balesetEtiologiaja, f.injury || a?.balesetEgyeb),
    'Változások': join(answer('changes')),
    'Daganat · szövettan · TNM': join(f.site, f.tumourSide, f.histology || a?.szovettaniDiagnozis, a?.tnmStaging),
    'Recidíva': join(answer('relapse'), f.relapseDay, f.relapseSite, rowText('relapses', r => join(r.type, r.day, r.site))),
    'Sugárkezelés': join(answer('irradiation') || yesNo(a?.radioterapia),
      radiation || join(a?.radioterapiaDozis, a?.radioterapiaDatumIntervallum)),
    'Onkológiai gyógyszeres kezelés': join(answer('chemo') || yesNo(a?.chemoterapia),
      rowText('medication', medication), a?.chemoterapiaLeiras),
    'MRONJ · gyógyszerek': join(f.drugClass, f.indication, rowText('mronjDrugs', medication)),
    'MRONJ · állapot': join(f.jaw, f.stage && 'Stádium ' + f.stage, f.state),
    'Dohányzás': join(a?.dohanyzasSzam || answer('smoker'), f.quit && 'Leszokás ' + f.quit, f.otherTobacco),
    'Alkoholfogyasztás': join(a?.alkoholfogyasztas || answer('alcohol')),
    'Veleszületett eltérések': join(f.defects || a?.veleszuletettRendellenessegek?.join(', '), f.otherDefect, f.syndromeName),
    'Maxilladefektus': yesNo(a?.maxilladefektusVan),
    'Mandibuladefektus': yesNo(a?.mandibuladefektusVan),
    'Nyálmirigyek': join(a?.nyalmirigyAllapot),
    'Akadályozott nyelvmozgás': yesNo(a?.nyelvmozgásokAkadályozottak),
    'Gombócos beszéd': yesNo(a?.gombocosBeszed),
    'Szakorvosi vélemény': join(a?.szakorvosiVelemény),
    'Legutóbbi beavatkozás': g?.interventions?.map(r => join(r.procedure, r.result, r.note)).filter(Boolean).join('\n'),
    'Megjegyzés': join(f.notes),
  };
}

// A control visit may only document a change. Keep the date of the last
// answer for each item, even if it is an explicit negative or unknown.
export function clinicalFacts(patient: Patient, reviews: Review[]) {
  const sources = reviews.length
    ? reviews.map(review => ({ review, values: factValues(patient, review) }))
    : [{ review: undefined, values: factValues(patient) }];
  const labels = Object.keys(sources[0].values) as Array<keyof ReturnType<typeof factValues>>;
  return labels.flatMap(label => {
    const source = sources.find(item => item.values[label]);
    if (!source && !['Allergia', 'Vérhígító', 'Társbetegségek', 'Diagnózis · BNO'].includes(label)) return [];
    return [{ label, value: source?.values[label], review: source?.review }];
  });
}
