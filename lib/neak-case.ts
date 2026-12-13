import type { Pool } from 'pg';
import type { Patient } from '@/lib/types';
import { HttpError } from '@/lib/auth-server';
import { normalizeTags } from '@/lib/utils';
import { selectedEpisodeReview } from '@/lib/episode-clinical/service';
import { patientAtReview } from '@/lib/episode-clinical/model';
import { loadClinicalStates } from '@/lib/prosthesis-lifecycle/states';
import { replayStates, type Position } from '@/lib/prosthesis-lifecycle/model';
import { teethWithObservedComponents } from '@/lib/prosthesis-findings';
import { positionLabel } from '@/lib/prosthesis-components';
import { PLAN_TREATMENT_LABELS } from '@/lib/episode-treatment-plan';
import { buildDentalExportContent } from '@/lib/neak-dental-content';
import { buildNeakExportPlan, type NeakSelection, type NeakDocument, type NeakCase } from '@/lib/neak-export';
import type { NeakTreatmentContent } from '@/lib/neak-treatment-content';
import { budapestToday } from '@/lib/aftercare/model';
import codes from '@/lib/bno-codes.json';

type Version = NeakCase['versions'][number] & {
  approved: boolean;
  content: {
    description?: string;
    devices?: { jaw: 'felso' | 'also'; positions: Position[] }[];
    treatments?: { toothNumber: number; treatmentCode: string }[];
  };
};

export function approvedContent(version?: Version): NeakTreatmentContent {
  const sections: NeakTreatmentContent['sections'] = [];
  if (version?.approved) {
    // description is the frozen, approved narrative, scoped to the device jaws.
    // The patient and episode text columns may already contain another draft.
    const { description, devices = [], treatments = [] } = version.content;
    const jaws = Array.from(new Set(devices.map(d => d.jaw)));
    const title = jaws.length !== 1 ? 'A tervezett ellátás' : jaws[0] === 'felso' ? 'Felső állcsont' : 'Alsó állcsont';
    if (description?.trim()) sections.push({ title, lines: [description.trim()] });
    const details = devices.flatMap(d => (d.positions ?? []).map(pos => `${pos.tooth}. foghely — ${positionLabel(pos.role, true)}`));
    if (details.length) sections.push({ title: 'A fogpótlás elemei', lines: details });
    if (treatments.length) sections.push({ title: 'Tervezett beavatkozások', lines: treatments.map(t =>
      `${t.toothNumber}. fog — ${PLAN_TREATMENT_LABELS[t.treatmentCode] ?? t.treatmentCode}`) });
  }
  return { sections, notes: [] };
}

type Attachment = NeakDocument & {
  filename: string; day: string;
  links: { episode: string; plan: string | null; quote: boolean; active: boolean }[];
};

export function allowedAttachments(documents: Attachment[], episodeId?: string, planId?: string): NeakCase['available'] {
  if (!episodeId || !planId) return [];
  return documents.flatMap(doc => {
    const matches = doc.links.filter(link => link.active && link.episode === episodeId && (!link.plan || link.plan === planId));
    // Legacy files with no link require manual selection. An existing foreign
    // link must never be treated as an unassigned patient-level attachment.
    if (doc.links.length && !matches.length) return [];
    const tags = normalizeTags(doc.tags);
    return [{
      id: doc.id, filename: doc.filename, day: doc.day, linked: matches.length > 0,
      quote: matches.some(link => link.quote) || tags.includes('arajanlat'), op: tags.includes('op'),
    }];
  });
}

function diagnosticWarnings(patient: Patient) {
  const code = patient.bno?.trim().toUpperCase();
  if (!code) return ['A BNO-kód hiányzik. A 152-es lapon a rögzített szöveges diagnózis szerepel.'];
  const match = codes.find(c => c.kod === code);
  if (!match) return [`A BNO-kód nem található a helyi kódtárban (${code}). Ellenőrizze a diagnózist.`];
  if (match.nev.toLocaleLowerCase('hu') === patient.diagnozis?.trim().toLocaleLowerCase('hu')) return [];
  return [`A szöveges diagnózis eltér a kódtár megnevezésétől. Ellenőrizze az összetartozást. ${code} – ${match.nev}. Rögzítve: ${patient.diagnozis || 'nincs adat'}.`];
}

type Db = Pick<Pool, 'query'>;
export async function resolveNeakCase(db: Db, patientId: string, selected: NeakSelection) {
  const rows = (await db.query(`SELECT pe.id, COALESCE(NULLIF(pe.case_title, ''), NULLIF(pe.chief_complaint, ''), pe.reason, 'Kezelés') AS title,
    pe.opened_at::date::text AS day, pe.status, u.doktor_neve AS doctor
    FROM patient_episodes pe LEFT JOIN users u ON u.id=pe.assigned_provider_id
    WHERE pe.patient_id=$1 ORDER BY pe.opened_at DESC, pe.id`, [patientId])).rows;
  const episodes: NeakCase['episodes'] = rows.map(({ id, title, day, status }) => ({ id, title, day, status }));
  const episodeId = selected.episodeId ?? (episodes.length === 1 ? episodes[0].id : undefined);
  const episode = rows.find(e => e.id === episodeId);
  if (selected.episodeId && !episode) throw new HttpError(404, 'A kiválasztott kezelés nem található a beteg kartonján.');

  const reviews: NeakCase['reviews'] = !episodeId ? [] : (await db.query(`SELECT r.id, r.version, r.effective_on::text AS "effectiveOn",
    r.content->>'baselineStateId' AS baseline FROM episode_clinical_reviews r
    WHERE r.patient_id=$1 AND r.episode_id=$2 ORDER BY r.effective_on DESC, r.version DESC`, [patientId, episodeId])).rows;
  const reviewId = selected.clinicalReviewId ?? reviews[0]?.id;
  if (reviewId && !reviews.some(r => r.id === reviewId)) throw new HttpError(409, 'A vizsgálat nem ehhez a kezeléshez tartozik.');
  const review = episodeId && reviewId ? await selectedEpisodeReview(db, patientId, episodeId, reviewId) : null;

  const history: Version[] = !episodeId ? [] : (await db.query(`SELECT p.id, p.version, p.approved, p.baseline_state_id AS baseline,
    e.occurred_on::text AS day, CASE WHEN p.approved THEN p.content END AS content
    FROM prosthesis_plan_versions p JOIN prosthesis_active_events e ON e.id=p.event_id
    WHERE p.patient_id=$1 AND p.episode_id=$2 ORDER BY p.version DESC`, [patientId, episodeId])).rows;
  const approved = history.filter(p => p.approved);
  const versions = approved.map(({ id, version, day, baseline }) => ({ id, version, day, baseline }));
  const baselineId = review?.content.baselineStateId;
  const compatible = approved.filter(v => baselineId && v.baseline === baselineId);
  const version = selected.planVersionId ? approved.find(v => v.id === selected.planVersionId)
    : compatible.length === 1 ? compatible[0] : undefined;
  if (selected.planVersionId && !version) throw new HttpError(409, 'Ehhez a kezeléshez tartozó jóváhagyott tervet válasszon.');
  const issues: NeakCase['issues'] = [];
  if (!episodeId) issues.push({ message: episodes.length ? 'Válasszon kezelést.' : 'Még nincs rögzített kezelés.', target: 'episode' });
  if (episodeId && !review) issues.push({ message: 'A kezeléshez még nincs dokumentált vizsgálat.', target: 'review' });
  if (episodeId && !version) issues.push({ message: approved.length ? 'Válasszon a vizsgálathoz tartozó jóváhagyott tervet.' : 'Jóváhagyott terv szükséges.', target: 'plan' });
  if (version && !version.content.description?.trim()) issues.push({ message: 'A jóváhagyott terv leírása hiányzik.', target: 'plan' });
  if (version && version.baseline !== baselineId) issues.push({ message: 'A terv másik fogazati státuszon alapul. Ellenőrizze a kiválasztott vizsgálatot.', target: 'plan' });
  if (review && !baselineId) issues.push({ message: 'A vizsgálathoz nincs fogazati státusz kapcsolva.', target: 'review' });

  // Only snapshot fields are available to the renderers. No fallback to today's chart.
  const patient = review ? patientAtReview({ id: patientId } as Patient, review) : {} as Patient;
  let examinedOn = '';
  patient.meglevoFogak = {};
  if (baselineId) {
    const states = await loadClinicalStates(db, patientId);
    const state = states.find(s => s.id === baselineId);
    const replay = state && replayStates(states, baselineId);
    if (!state || !replay || replay.conflicts.length) {
      issues.push({ message: 'A kiindulási státusz hiányzik vagy felülvizsgálatra szorul.', target: 'review' });
    } else {
      examinedOn = state.occurred_on;
      patient.meglevoFogak = teethWithObservedComponents(replay.layers);
      patient.meglevoImplantatumok = Object.fromEntries(Object.entries(replay.layers.implants).flatMap(([key, value]) => {
        if (!/^[1-4][1-8]$/.test(key) || !value || (value as { present?: boolean }).present === false) return [];
        const description = typeof value === 'string' ? value : (value as { description?: string }).description;
        return [[key, description || '']];
      }));
    }
  }
  const dentalContent = buildDentalExportContent(patient);
  if (review && !dentalContent.rows.some(row => row.explicit && row.detail !== 'Nincs részletes jelölés')) {
    issues.push({ message: 'A vizsgálatban nincs dokumentált fogállapot.', target: 'review' });
  }
  if (review && !patient.szakorvosiVelemény?.trim()) issues.push({ message: 'A szakorvosi vélemény hiányzik.', target: 'review' });
  if (review && !patient.kortortenetiOsszefoglalo?.trim()) issues.push({ message: 'A kórtörténeti összefoglaló hiányzik.', target: 'review' });
  if (review && (patient.taj ?? '').replace(/\D/g, '').length !== 9) issues.push({ message: 'Ellenőrizze a TAJ kilenc számjegyét.', target: 'review' });

  const documents: Attachment[] = !version ? [] : (await db.query(`SELECT d.id, d.filename, d.tags, d.file_size AS "fileSize", d.file_path AS "filePath",
    d.uploaded_at::date::text AS day, COALESCE((
      SELECT jsonb_agg(jsonb_build_object('episode', f.episode_id, 'plan', f.plan_version_id, 'active', a.id IS NOT NULL,
        'quote', EXISTS (SELECT 1 FROM jsonb_each(COALESCE(f.cost_breakdown, '{}'::jsonb)) c
          WHERE c.value->>'enabled'='true' AND c.value->'quoteDocumentIds' ? d.id::text)))
      FROM episode_financing_events f LEFT JOIN prosthesis_active_events a ON a.id=f.event_id
      WHERE f.patient_id=d.patient_id AND d.id=ANY(f.document_ids)
    ), '[]'::jsonb) AS links
    FROM patient_documents d WHERE d.patient_id=$1 ORDER BY d.uploaded_at DESC, d.id`, [patientId])).rows;
  const available = allowedAttachments(documents, episodeId, version?.id);
  const documentIds = selected.documentIds ?? available.filter(d => d.linked && (d.op || d.quote)).map(d => d.id);
  if (documentIds.some(id => !available.some(doc => doc.id === id))) throw new HttpError(409, 'A melléklet már nem érhető el vagy másik ellátáshoz tartozik. Ellenőrizze az iratokat.');
  const included = documents.filter(d => documentIds.includes(d.id)).map(doc => ({
    ...doc, quote: available.find(d => d.id === doc.id)?.quote,
  }));
  const base = buildNeakExportPlan(patient, included, true);
  const issuedOn = budapestToday();
  if (version && version.day > issuedOn) issues.push({ message: 'A terv jóváhagyási dátuma jövőbeli.', target: 'plan' });
  const warnings = [...base.warnings];
  if (version && approved.some(p => p.version > version.version)) warnings.push('Újabb jóváhagyott változat is van. Ellenőrizze, melyik a megfelelő.');
  if (review && reviews[0]?.id !== review.id) warnings.push('Korábbi vizsgálatot választott. A lelet és a személyes adatok is ebből készülnek.');
  if (review) {
    warnings.push(...diagnosticWarnings(patient));
    const since = new Date(issuedOn + 'T12:00:00Z');
    since.setUTCMonth(since.getUTCMonth() - 3);
    if (review.effectiveOn < since.toISOString().slice(0, 10)) warnings.push('A vizsgálat több mint három hónapos. Ellenőrizze a kórtörténet aktualitását.');
  }
  if (!selected.doctor) warnings.push('A fogorvos neve és pecsétszáma kézzel pótolandó, ha itt nem adja meg.');
  if (version && history.some(v => !v.approved && v.version > version.version)) warnings.push('Újabb piszkozat is van. A csomagba csak a kijelölt jóváhagyott változat kerül.');
  if (included.some(d => !d.links.length)) warnings.push('Ellenőrizze a kézzel választott, kezeléshez nem kapcsolt mellékleteket.');
  const request: NeakCase = {
    episodes, reviews, versions, issues, available,
    suggestedDoctor: episode?.doctor || review?.content.basics.kezeleoorvos || '',
    selection: { episodeId, clinicalReviewId: review?.id, planVersionId: version?.id, documentIds,
      preprinted: !!selected.preprinted, doctor: selected.doctor },
  };
  const plan = {
    ...base, request, warnings, dentalContent, treatmentContent: approvedContent(version),
    isReady: base.isReady && !issues.length,
    clinicalReview: review && { id: review.id, episodeId: review.episodeId, effectiveOn: review.effectiveOn, version: review.version },
  };
  return { plan, patient, review, version, issuedOn, examinedOn, included };
}
