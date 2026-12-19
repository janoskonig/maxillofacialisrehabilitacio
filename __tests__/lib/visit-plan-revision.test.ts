import { describe, expect, it } from 'vitest';
import { visitPlanRevision } from '@/lib/treatment-flow/visit-version';

describe('Treatment Flow visit-plan concurrency', () => {
  const phase = {
    id: 'phase', visitId: 'visit', status: 'pending', clinicalScope: 'review',
    teeth: ['11'], prosthesisIds: [] as string[], repairCaseId: null, toothTreatmentId: null,
  };
  const revision = (change: Record<string, unknown> = {}) =>
    visitPlanRevision('episode', [{ id: 'visit' }], [{ ...phase, ...change }]);

  it.each([
    { teeth: ['12'] },
    { prosthesisIds: ['device'] },
    { clinicalScope: 'episode' },
    { repairCaseId: 'repair' },
    { toothTreatmentId: 'treatment' },
  ])('invalidates an otherwise unchanged plan on a clinical scope change %o', update => {
    expect(revision(update)).not.toBe(revision());
  });

  it('does not depend on database row ordering', () => {
    const other = { ...phase, id: 'later' };
    expect(visitPlanRevision('episode', [], [phase, other]))
      .toBe(visitPlanRevision('episode', [], [other, phase]));
  });
});
