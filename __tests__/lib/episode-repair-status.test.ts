import { describe, expect, it } from 'vitest';
import { repairStatus } from '@/lib/prosthesis-lifecycle/closure';

const repair = { id: 'target', episode_id: 'episode' };
const episodes = [{ id: 'episode', status: 'open' }];
const completed = {
  kind: 'repair_completed',
  active: true,
  occurred_on: '2026-01-08',
  payload: { command: { repairCaseId: 'target', result: 'Lemez átadva' } },
};

describe('repair status in the owning episode', () => {
  it('uses the specific repair goal and retains event evidence alongside the signed decision', () => {
    const status = repairStatus(repair, {
      episodes: [{ id: 'episode', status: 'closed' }],
      closures: [
        { episode_id: 'elsewhere', goal_outcomes: [{ kind: 'repair', id: 'target', fulfilled: false }] },
        {
          episode_id: 'episode',
          goal_outcomes: [
            { kind: 'construction', id: 'target', fulfilled: false },
            { kind: 'repair', id: 'other', fulfilled: false },
            { kind: 'repair', id: 'target', fulfilled: true },
          ],
        },
      ],
      events: [completed],
    });
    expect(status).toEqual({
      editable: false,
      label: 'A javítás teljesült',
      evidence: '2026-01-08 · Javítás lezárva · Lemez átadva',
    });
  });
  it('never infers an outcome from a paused, closed or missing episode', () => {
    const data = (status: string) => ({ episodes: [{ id: 'episode', status }], events: [] });
    expect(repairStatus(repair, data('paused'))).toMatchObject({ editable: false, label: /szünetel/ });
    expect(repairStatus(repair, data('closed'))).toMatchObject({ editable: false, label: /nincs rögzítve/ });
    expect(repairStatus({ ...repair, episode_id: null }, data('open'))).toMatchObject({
      editable: false,
      label: /tisztázandó/,
    });
  });
  it('keeps completed and remade cases read-only while other repairs can continue', () => {
    expect(repairStatus(repair, { episodes, events: [completed] })).toMatchObject({
      editable: false,
      label: /Lemez átadva/,
    });
    const remake = {
      ...completed,
      kind: 'remake_decided',
      payload: { command: { repairCaseId: repair.id } },
    };
    expect(repairStatus(repair, { episodes, events: [remake] })).toMatchObject({
      editable: false,
      label: /Újrakészítésre váltott/,
    });
    expect(
      repairStatus(repair, {
        episodes,
        events: [
          { ...completed, active: false },
          { ...completed, payload: { command: { repairCaseId: 'earlier' } } },
        ],
      }),
    ).toEqual({ editable: true, label: 'Javítás folyamatban' });
  });
});
