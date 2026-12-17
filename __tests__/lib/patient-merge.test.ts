import { describe, expect, it } from 'vitest';
import { mergeRequest, MergeConflict, planRegistrationMerge } from '@/lib/patient-merge';

const primary = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', nev: 'Teszt Péter', szuletesi_datum: '1986-01-03' };
const source = { ...primary, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', nev: 'TESZT  PÉTER' };

describe('Administrative registrations', () => {
  it('normalizes UUID case before checking self-merges and duplicates', () => {
    const input = { primaryPatientId: primary.id };
    expect(mergeRequest.safeParse({ ...input, secondaryPatientIds: [source.id, source.id.toUpperCase()] }).success).toBe(false);
    expect(mergeRequest.safeParse({ ...input, secondaryPatientId: primary.id.toUpperCase() }).success).toBe(false);
    expect(mergeRequest.safeParse({ ...input, secondaryPatientIds: [null] }).success).toBe(false);
    expect(mergeRequest.parse({ ...input, secondaryPatientId: source.id.toUpperCase() }).secondaryPatientIds).toEqual([source.id]);
  });

  it('keeps the original TAJ, fills only missing fields and tolerates registration defaults', () => {
    expect(planRegistrationMerge({ ...primary, taj: '123-456-788' }, [{
      ...source, taj: '123456788', telefonszam: '123', szuletesi_datum: null, intake_status: 'JUST_REGISTERED',
      domain_revision: 1, portal_display_scale: 'normal', consent_status: 'unknown', kerdoiv_emlekezteto_tiltva: false,
    }])).toEqual({ telefonszam: '123' });
  });

  it.each([
    { nev: 'Másik beteg' }, { taj: '000000000' }, { taj: '123456789' }, { szuletesi_datum: null }, { szuletesi_datum: '1980-03-01' },
    { consent_status: 'withdrawn' }, { halal_datum: '2021-08-03' }, { new_clinical_field: false },
    { email: 'alias@example.test' }, { kerdoiv_emlekezteto_tiltva: true }, { intake_status: 'DELETED' },
  ])('refuses ambiguous, protected and unknown data (%j)', extra => {
    expect(() => planRegistrationMerge(primary, [{ ...source, ...extra }])).toThrow(MergeConflict);
  });

  it('does not use one donor to identify another or arbitrarily resolve disagreements', () => {
    const first = { ...source, taj: '123456788' };
    const next = { ...source, id: 'other', taj: '987654322' };
    expect(() => planRegistrationMerge(primary, [first, next])).toThrow(MergeConflict);
    expect(() => planRegistrationMerge(primary, [first, { ...first, id: 'other', szuletesi_datum: null }])).toThrow(MergeConflict);
    expect(() => planRegistrationMerge({ ...primary, intake_status: 'DELETED' }, [source])).toThrow(MergeConflict);
  });
});
