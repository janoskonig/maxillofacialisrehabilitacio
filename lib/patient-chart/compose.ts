import { createHash } from 'crypto';
import type { Patient } from '@/lib/types';
import { canonical } from '@/lib/prosthesis-lifecycle/model';
import { hasDentalData, reviewDate, type EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { ChartEpisode, ChartExam, ChartRevision, ChartSource, PatientChart, Surgery, SurgeryEntry } from './model';

const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');

/** A legacy entry has no row id. Its source field, patient and *exact* contents form its identity.
 * Distinct structured operation ids stay distinct even on the same day with identical text. */
function legacyId(identity: unknown) {
  const hex = digest(identity);
  return [hex.slice(0,8), hex.slice(8,12), '5'+hex.slice(13,16), '8'+hex.slice(17,20), hex.slice(20,32)].join('-');
}

export function composePatientChart(
  patient: Patient,
  episodes: ChartEpisode[],
  reviews: EpisodeClinicalReview[],
  revisions: ChartRevision[], // newest revision first, independent of changes to the wall clock
  editable: boolean,
): PatientChart {
  const entries = new Map<string, SurgeryEntry>();
  const referrals: PatientChart['referrals'] = [];
  const exams: ChartExam[] = [];
  const add = (surgery: Surgery, source: ChartSource) => {
    const entry = entries.get(surgery.id);
    if (!entry) {
      entries.set(surgery.id, { surgery, sources: [source], previous: [] });
      return;
    }
    const match = [entry, ...entry.previous].find(v => canonical(v.surgery) === canonical(surgery));
    if (match) match.sources.push(source);
    else entry.previous.push({ surgery, sources: [source] });
  };
  const shared: ChartSource = { label: 'Korábbi betegkarton' };
  const legacy = (fields: Pick<Partial<Patient>, 'primerMutetLeirasa'|'mutetIdeje'|'veleszuletettMutetekLeirasa'>, source: ChartSource) => {
    for (const field of ['primerMutetLeirasa', 'veleszuletettMutetekLeirasa'] as const) {
      const procedure = fields[field] ?? '';
      const day = field === 'primerMutetLeirasa' ? fields.mutetIdeje ?? '' : '';
      if (!procedure.trim() && !day) continue;
      const parsed = reviewDate.safeParse(day);
      add({
        id: legacyId([patient.id,field,day,procedure]),
        occurredOn: parsed.success ? parsed.data : null, approximateDate: parsed.success ? '' : day,
        procedure, indication: '', institution: '',
        source: field === 'primerMutetLeirasa' ? 'Korábbi primer műtéti leírás' : 'Korábbi veleszületett műtéti összefoglaló',
      }, source);
    }
  };

  // A deliberate chart correction takes precedence in this view only, never in issued records.
  for (const {command, recorder, recordedAt} of revisions) {
    const source = { label: 'Betegkarton', recorder, recordedAt };
    if (command.kind === 'surgery') add(command.surgery, source);
    if (command.kind === 'referral') {
      const {day,doctor,institution,indication} = command;
      referrals.push({day,doctor,institution,indication,source});
    }
  }
  legacy(patient, shared);
  if (patient.beutaloIndokolas || patient.beutaloOrvos || patient.beutaloIntezmeny) {
    referrals.push({day:null,doctor:patient.beutaloOrvos??'',institution:patient.beutaloIntezmeny??'',
      indication:patient.beutaloIndokolas??'', source:shared});
  }

  // Version counters are local to each treatment. Compare timestamps first across treatments.
  const ordered = [...reviews].sort((a,b) => b.effectiveOn.localeCompare(a.effectiveOn)
    || Date.parse(b.recordedAt)-Date.parse(a.recordedAt) || b.version-a.version || b.id.localeCompare(a.id));
  for (const row of ordered) {
    const {id, episodeId, version, effectiveOn, recordedAt, recorder, content, source} = row;
    const {anamnesis: a, dental, surgicalHistory, reason} = content;
    const exam: ChartExam = {
      id, episodeId, version, effectiveOn, recordedAt, recorder, source, surgicalHistory, reason,
      diagnosis: a.diagnozis, bno:a.bno, teeth:Object.keys(dental?.meglevoFogak??{}).length,
      hasDental:hasDentalData(dental) || !!content.baselineStateId,
    };
    exams.push(exam);
    const origin = { label: 'Vizsgálat', exam, recorder, recordedAt };
    for (const op of content.surgeries) add(op,origin);
    legacy(a,origin);
    if (a.beutaloOrvos || a.beutaloIndokolas || a.beutaloIntezmeny) {
      referrals.push({day:null,doctor:a.beutaloOrvos??'',institution:a.beutaloIntezmeny??'',
        indication:a.beutaloIndokolas??'',source:origin});
    }
  }
  // A later legacy form edit can remove the original field from the current patient row.
  // Keep the snapshot from the first chart correction visible even in that case.
  for (const {command,previous} of revisions) {
    if (command.kind!=='surgery' || !previous || typeof previous==='string') continue;
    const entry = entries.get(command.surgery.id);
    if (entry && ![entry,...entry.previous].some(v=>canonical(v.surgery)===canonical(previous))) {
      add(previous, {label:'Korábbi kartonváltozat'});
    }
  }
  const surgeries = Array.from(entries.values()).sort((a,b)=>
    (b.surgery.occurredOn || b.surgery.approximateDate).localeCompare(a.surgery.occurredOn || a.surgery.approximateDate));
  const reason = patient.kezelesreErkezesIndoka || null;
  const summary = patient.kortortenetiOsszefoglalo || null;
  return {
    patientId:patient.id!, episodes, editable, reason, summary, exams, surgeries, referrals,
    diagnosis:patient.diagnozis??null, bno:patient.bno??null,
    changes:revisions.filter(r=>r.command.kind==='reason'||r.command.kind==='history'),
    expected:digest([patient.id, JSON.stringify(patient.updatedAt), reason, summary, surgeries, exams.map(e=>e.id), revisions[0]?.command.requestKey]),
  };
}
