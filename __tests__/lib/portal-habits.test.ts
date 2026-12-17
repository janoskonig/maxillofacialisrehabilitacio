import { describe, it, expect } from 'vitest';
import { habitsCommand, mergeHabits, missingHabits, type HabitEpisode } from '@/lib/portal-habits';

const episode: HabitEpisode = {
  episodeId: crypto.randomUUID(),
  openedOn: '2026-12-01',
  version: 0,
  editable: true,
  submittedAt: null,
  answers: null,
  felsoFogpotlasVan: true,
  alsoFogpotlasVan: null,
};

describe('Patient-provided answers', () => {
  it('accepts only scoped, versioned and patient-editable fields', () => {
    const cmd = {
      episodeId: episode.episodeId,
      version: 0,
      requestKey: crypto.randomUUID(),
      answers: { dohanyzasSzam: ' nem ' },
    };
    expect(habitsCommand.parse(cmd).answers.dohanyzasSzam).toBe('nem');
    for (const patch of [
      { episodeId: undefined },
      { episodeId: 'wrong' },
      { patientId: crypto.randomUUID() },
      { version: -1 },
      { requestKey: null },
      { answers: { felsoFogpotlasVan: true } },
      { answers: { dohanyzasSzam: 'x'.repeat(501) } },
      { answers: { alsoFogpotlasElegedett: 'yes' } },
    ])
      expect(habitsCommand.safeParse({ ...cmd, ...patch }).success).toBe(false);
  });

  it('keeps unanswered fields and never stores a problem against a satisfied or ineligible jaw', () => {
    expect(() => mergeHabits(episode, {})).toThrow();
    expect(() => mergeHabits(episode, { alsoFogpotlasElegedett: false })).toThrow();
    expect(() => mergeHabits(episode, { felsoFogpotlasProblema: 'nyom' })).toThrow();
    const first = mergeHabits(episode, {
      dohanyzasSzam: 'nem',
      felsoFogpotlasElegedett: false,
      felsoFogpotlasProblema: 'nyom',
    });
    const next = mergeHabits(
      { ...episode, answers: first },
      { dohanyzasSzam: '', felsoFogpotlasElegedett: true },
    );
    expect(next).toMatchObject({
      dohanyzasSzam: 'nem',
      felsoFogpotlasProblema: null,
      felsoFogpotlasElegedett: true,
    });
    expect(first.felsoFogpotlasProblema).toBe('nyom');
  });

  it('honours opt-out, closure and unanswered-field exemptions for each episode separately', () => {
    const context = {
      ...episode,
      optedOut: false,
      patientId: crypto.randomUUID(),
      suppressed: ['alkohol'],
      smokingKnown: false,
      alcoholKnown: false,
      upperKnown: false,
      lowerKnown: false,
    };
    expect(missingHabits(context).map((x) => x.key)).toEqual(['dohanyzas', 'felsoFogpotlasElegedett']);
    expect(missingHabits({ ...context, optedOut: true })).toEqual([]);
    expect(missingHabits({ ...context, editable: false })).toEqual([]);
    expect(
      missingHabits({
        ...context,
        smokingKnown: true,
        answers: mergeHabits(episode, { felsoFogpotlasElegedett: false }),
      }),
    ).toEqual([]);
  });
});
