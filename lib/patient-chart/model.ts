import { z } from 'zod';
import { REASON_VALUES, type Patient } from '@/lib/types';
import { budapestToday } from '@/lib/aftercare/model';
import { reviewDate, surgerySchema, type EpisodeClinicalReview } from '@/lib/episode-clinical/model';

const shared = { requestKey: z.string().uuid(), expected: z.string().length(64) };
const text = z.string().trim().min(1, 'A leírás nem maradhat üresen.').max(10000);
export const chartCommand = z.discriminatedUnion('kind', [
  z.object({ ...shared, kind: z.literal('reason'), reason: z.enum(REASON_VALUES) }).strict(),
  z.object({ ...shared, kind: z.literal('surgery'), surgery: surgerySchema, isNew: z.boolean() }).strict(),
  z.object({ ...shared, kind: z.literal('history'), summary: text }).strict(),
  z.object({ ...shared, kind: z.literal('referral'), day: reviewDate, doctor: z.string().trim().max(255),
    institution: z.string().trim().max(255), indication: text }).strict(),
]).superRefine((cmd, ctx) => {
  const day = cmd.kind === 'referral' ? cmd.day : cmd.kind === 'surgery' ? cmd.surgery.occurredOn : null;
  if (day && day > budapestToday()) ctx.addIssue({code:'custom', message:'Az előzmény nem lehet jövőbeli.'});
});

export type ChartCommand = z.infer<typeof chartCommand>;
export type Surgery = z.infer<typeof surgerySchema>;
export type ChartRevision = {
  command: ChartCommand;
  previous: string | null | Surgery;
  recordedAt: string;
  recorder: string;
};
export type ChartEpisode = {
  id: string;
  title: string;
  status: string;
  openedOn: string;
  reason: string;
  autoCreated: boolean;
};
export type ChartExam = Pick<EpisodeClinicalReview, 'id'|'episodeId'|'version'|'effectiveOn'|'recordedAt'|'recorder'|'source'> & {
  diagnosis: string | null;
  bno: string | null;
  reason: string;
  surgicalHistory: 'unknown'|'none'|'documented';
  teeth: number;
  hasDental: boolean;
};
export interface ChartSource {
  label: string;
  recordedAt?: string;
  recorder?: string;
  exam?: ChartExam;
}
export interface SurgeryEntry {
  surgery: Surgery;
  sources: ChartSource[];
  previous: { surgery: Surgery; sources: ChartSource[] }[];
}
export interface PatientChart {
  patientId: string;
  legacyView?: boolean;
  episodeOnly?: boolean;
  priorExams?: ChartExam[];
  editable: boolean;
  expected: string;
  reason: string | null;
  summary: string | null;
  diagnosis: string | null;
  bno: string | null;
  episodes: ChartEpisode[];
  exams: ChartExam[];
  surgeries: SurgeryEntry[];
  changes: ChartRevision[];
  referrals: { day: string | null; doctor: string; institution: string; indication: string; source: ChartSource }[];
}
export type ChartResult = { chart: PatientChart; patient: Patient };

/** A single input accepts exact Hungarian or ISO calendar dates, a year or a free period. */
export function parseSurgeryDate(input: string) {
  const value = input.trim();
  const match = /^(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?$/.exec(value);
  if (!match) {
    if (/^\d{4}$/.test(value) && value > budapestToday().slice(0,4))
      throw new Error('A műtét éve nem lehet jövőbeli.');
    return { occurredOn: null, approximateDate: value };
  }
  const day = [match[1], match[2].padStart(2,'0'), match[3].padStart(2,'0')].join('-');
  if (!reviewDate.safeParse(day).success) throw new Error('Ellenőrizd a műtét dátumát.');
  return { occurredOn: day, approximateDate: '' };
}
