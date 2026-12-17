import { z } from 'zod';

export const failureReasons = {
  patient_choice: 'Beteg döntése',
  lost_to_followup: 'Beteg nem jelent meg, elveszett az utánkövetésből',
  health_change: 'Egészségi állapot változása',
  progression: 'Alapbetegség progressziója vagy recidíva',
  technical: 'Anatómiai vagy technikai akadály',
  financial: 'Finanszírozási ok',
  other_provider: 'Más intézményben folytatott kezelés',
  deceased: 'Beteg halála',
  other: 'Egyéb',
} as const;
export const closureLabels = { full: 'Teljes', partial: 'Részleges', failed: 'Sikertelen' } as const;
export type FailureReason = keyof typeof failureReasons;
export type ClosureOutcome = keyof typeof closureLabels;

export const goalDecisionSchema = z.object({
  kind: z.enum(['construction', 'repair', 'episode']),
  id: z.string().uuid(),
  fulfilled: z.boolean(),
  reason: z.enum(Object.keys(failureReasons) as [FailureReason, ...FailureReason[]]).optional(),
  detail: z.string().trim().max(2000).optional(),
});
export type GoalDecision = z.infer<typeof goalDecisionSchema>;
export const closureDecisionsSchema = z
  .array(goalDecisionSchema)
  .min(1)
  .superRefine((goals, ctx) => {
    const seen = new Set<string>();
    goals.forEach((g, index) => {
      const key = g.kind + ':' + g.id;
      const issue = (message: string) => ctx.addIssue({ code: 'custom', path: [index], message });
      if (seen.has(key)) issue('Ismétlődő kezelési cél.');
      seen.add(key);
      if (!g.fulfilled && !g.reason) issue('A nem teljesült célhoz adj meg indokot.');
      if (g.reason === 'other' && !g.detail) issue('Az egyéb indokot röviden írd le.');
      if (g.fulfilled && (g.reason || g.detail))
        issue('Teljesült célhoz nem adható meg sikertelenségi indok.');
    });
  });
export function closureOutcome(goals: Pick<GoalDecision, 'fulfilled'>[]): ClosureOutcome {
  const count = goals.filter((g) => g.fulfilled).length;
  return count === 0 ? 'failed' : count === goals.length ? 'full' : 'partial';
}

type RepairHistory = {
  episodes: Array<{ id: string; status: string }>;
  closures?: Array<{ episode_id: string; goal_outcomes?: GoalDecision[] | null }>;
  events: Array<{
    active: boolean;
    kind: string;
    occurred_on?: string;
    payload?: { command?: { repairCaseId?: string; result?: string } };
  }>;
};

/** The episode can end without a separate repair_completed event.
 * Match the individual repair, since one device can be repaired repeatedly. */
export function repairStatus(
  repair: { id: string; episode_id: string | null },
  data: RepairHistory,
): { editable: boolean; label: string; evidence?: string } {
  const episode = data.episodes.find((e) => e.id === repair.episode_id);
  const closure = data.closures?.find((c) => c.episode_id === repair.episode_id);
  const outcome = closure?.goal_outcomes?.find((g) => g.kind === 'repair' && g.id === repair.id);
  const event = data.events.find(
    (e) =>
      e.active &&
      (e.kind === 'repair_completed' || e.kind === 'remake_decided') &&
      e.payload?.command?.repairCaseId === repair.id,
  );
  const evidence = event
    ? [
        event.occurred_on,
        event.kind === 'remake_decided' ? 'Újrakészítésre váltott' : 'Javítás lezárva',
        event.payload?.command?.result,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;
  if (outcome) {
    const label = outcome.fulfilled
      ? 'A javítás teljesült'
      : ['A javítás nem teljesült', outcome.reason && failureReasons[outcome.reason], outcome.detail]
          .filter(Boolean)
          .join(' · ');
    return { editable: false, label, evidence };
  }
  if (evidence) return { editable: false, label: evidence };
  if (closure || episode?.status === 'closed')
    return { editable: false, label: 'Lezárt epizód · A javítás eredménye nincs rögzítve' };
  if (episode?.status === 'paused') return { editable: false, label: 'Az epizód szünetel' };
  if (episode?.status !== 'open') return { editable: false, label: 'Az epizódkapcsolat tisztázandó' };
  return { editable: true, label: 'Javítás folyamatban' };
}

export type ClosureGoal = {
  kind: GoalDecision['kind'];
  id: string;
  label: string;
  evidenceId: string | null;
};
type GoalData = {
  devices: Array<{
    id: string;
    label: string;
    episode_id: string | null;
    origin: string;
    delivery_date?: string | null;
  }>;
  repairs: Array<{ id: string; prosthesis_id: string; episode_id: string; reason: string }>;
  events: Array<{
    id: string;
    active?: boolean;
    episode_id?: string | null;
    kind: string;
    prosthesis_id: string | null;
    payload?: { command?: { repairCaseId?: string } };
  }>;
};
/** Same derivation for the clinician's preview and the locked server transaction.
 * A repair references an existing appliance without re-counting its construction. */
export function closureGoals(episodeId: string, data: GoalData): ClosureGoal[] {
  const events = data.events.filter(
    (e) => e.active !== false && (!e.episode_id || e.episode_id === episodeId),
  );
  const goals: ClosureGoal[] = [];
  for (const p of data.devices) {
    if (p.episode_id !== episodeId || p.origin !== 'local') continue;
    const accepted = events.find((e) => e.prosthesis_id === p.id && e.kind === 'accepted');
    const delivered = events.find((e) => e.prosthesis_id === p.id && e.kind === 'delivered');
    goals.push({
      kind: 'construction',
      id: p.id,
      label: p.label,
      evidenceId: accepted?.id ?? delivered?.id ?? null,
    });
  }
  for (const repair of data.repairs) {
    if (repair.episode_id !== episodeId) continue;
    const device = data.devices.find((p) => p.id === repair.prosthesis_id);
    const completed = events.find(
      (e) => e.kind === 'repair_completed' && e.payload?.command?.repairCaseId === repair.id,
    );
    goals.push({
      kind: 'repair',
      id: repair.id,
      label: [device?.label, 'Javítás', repair.reason].filter(Boolean).join(' · '),
      evidenceId: completed?.id ?? null,
    });
  }
  if (!goals.length)
    goals.push({ kind: 'episode', id: episodeId, label: 'Az epizód ellátási célja', evidenceId: null });
  return goals;
}
