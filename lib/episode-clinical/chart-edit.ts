import { hasDentalData, type EpisodeClinicalReview } from './model';
import { initialPacket, type Packet, type Workspace } from './guide-data';
import { fdi } from './guide';
import { normalizeToothData } from '@/lib/tooth-data';

export function correction(w: Workspace, review: EpisodeClinicalReview): Packet {
  const c = review.content;
  const original = initialPacket(w);
  if (!c.guided) throw new Error('Ez a korábbi lelet új vizsgálatban pontosítható.');
  return structuredClone({
    ...original,
    day: review.effectiveOn,
    note: review.note,
    source: review.source,
    guide: { ...c.guided, supersedesReviewId: review.id },
    basics: c.basics,
    ancillary: c.anamnesis,
    dental: c.dental ?? original.dental,
  });
}

// A stored draft always owns its visit and version. Merely opening the chart
// must not create a draft or supersede a previous examination.
export function chartEditPacket(w: Workspace): Packet {
  if (w.guidedContext.draft) return w.guidedContext.draft.payload;
  if (w.current?.content.guided) return correction(w, w.current);
  const p = initialPacket(w);
  p.guide.reason = w.episode.reason || '';
  if (w.episode.chiefComplaint) p.guide.fields.complaint = w.episode.chiefComplaint;
  return p;
}

export function hasChartFields(w: Workspace): boolean {
  const c = w.current?.content ?? w.guidedContext.legacy;
  return !c.guided && (c.surgeries.length > 0 || hasDentalData(c.dental) ||
    Object.values(c.anamnesis).some(value => Array.isArray(value) ? value.length > 0 : !!value || (!!w.current && value === false)));
}

// Older charts don't have a guided exam identity. Import observed fields on
// explicit request, without inferring any findings from an empty marker.
export function importChartFields(w: Workspace, packet: Packet): Packet {
  const c = w.current?.content ?? w.guidedContext.legacy;
  if (c.guided) return packet;
  const a = c.anamnesis;
  const next = structuredClone(packet);
  const g = next.guide;
  g.reason = c.reason || g.reason;
  next.ancillary = structuredClone(a);
  // A legacy checkbox can be false by default, without any clinical examination.
  if (!w.current) {
    for (const k of ['maxilladefektusVan', 'mandibuladefektusVan', 'nyelvmozgásokAkadályozottak', 'gombocosBeszed', 'radioterapia', 'chemoterapia'] as const) {
      if (next.ancillary[k] === false) next.ancillary[k] = null;
    }
  }
  if (c.dental) next.dental = structuredClone(c.dental);
  const yesNo = (v: boolean | null) => v === true ? 'Igen' : v === false && w.current ? 'Nem' : '';
  const values = {
    diagnosis: a.diagnozis, bno: a.bno, histology: a.szovettaniDiagnozis,
    defects: a.veleszuletettRendellenessegek?.join(' · '),
    accident: a.balesetIdopont, cause: a.balesetEtiologiaja, injury: a.balesetEgyeb,
    irradiation: yesNo(a.radioterapia), chemo: yesNo(a.chemoterapia),
  };
  for (const [k,v] of Object.entries(values)) if (v) g.fields[k] = v;
  if (a.tnmStaging) g.rows.tnm = [{id: crypto.randomUUID(), original: a.tnmStaging}];
  if (c.surgeries.length) {
    g.fields.surgery = 'Igen';
    g.rows.surgeries = c.surgeries.map(s => ({
      id: s.id, procedure: s.procedure, institution: s.institution, indication: s.indication,
      source: s.source, day: s.occurredOn || s.approximateDate,
    }));
  }
  for (const n of fdi) {
    const tooth = normalizeToothData(c.dental?.meglevoFogak?.[n]);
    const status = tooth?.caries && tooth.base !== 'missing' ? 'caries' : tooth?.base || (tooth?.status === 'M' ? 'missing' : tooth?.status === 'D' ? 'caries' : tooth?.status === 'F' ? 'filled' : undefined);
    if (status) g.teeth[n] = { status, reason: '' };
  }
  return next;
}
