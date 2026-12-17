import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Category, Source } from '@/lib/episode-source-ledger/catalog';
import { choiceSchema, summarize } from '@/lib/episode-source-ledger/service';

const row = (classification: Category, field: string): Source => ({
  source_table: 'patient_anamnesis',
  source_key: 'synthetic',
  field_path: field,
  source_time: null,
  original_episode_id: null,
  source_version: null,
  document_id: null,
  issue: 'test',
  preview: 'Nem naplózható',
  classification,
  fingerprint: field,
});

describe('Episode source ledger checks', () => {
  it('counts each source exactly once and does not print patient-level identifiers or previews', () => {
    const rows = [row('retained', 'a'), row('review', 'b'), row('invalid', 'c'), row('proven', 'd')];
    const report = summarize(rows);
    expect(report).toMatchObject({ total: 4, proven: 1, retained: 1, review: 1, invalid: 1 });
    expect(report.bySource.patient_anamnesis.count).toBe(4);
    expect(summarize([...rows].reverse())).toEqual(report);
    expect(JSON.stringify(report)).not.toMatch(/synthetic|Nem naplózható/);
    expect(() => summarize([...rows, rows[0]])).toThrow(/forráskulcs/);
    expect(summarize([{ ...rows[0], fingerprint: 'changed' }, ...rows.slice(1)]).fingerprint).not.toBe(
      report.fingerprint,
    );
  });

  it('requires a target only for a link and never accepts a patient ID from the decision body', () => {
    const decision = {
      sourceId: randomUUID(),
      expectedDecisionId: randomUUID(),
      requestKey: randomUUID(),
      decision: 'linked',
      episodeId: randomUUID(),
      reason: 'Korábbi lelet',
    };
    expect(choiceSchema.safeParse(decision).success).toBe(true);
    for (const invalid of [
      { episodeId: null },
      { reason: ' ' },
      { decision: 'proven' },
      { patientId: randomUUID() },
      { decision: 'deferred' },
    ]) {
      expect(choiceSchema.safeParse({ ...decision, ...invalid }).success).toBe(false);
    }
    expect(choiceSchema.safeParse({ ...decision, decision: 'deferred', episodeId: null }).success).toBe(true);
  });
});
