import { createHash } from 'node:crypto';

// Hash the same read model on load and under row locks on save. This includes
// appointment links, phase membership and scope, even for hidden/skipped rows.
export function visitPlanRevision(episodeId: string, visits: { id: string }[], phases: Record<string, unknown>[]) {
  const byId = (a: { id?: unknown }, b: { id?: unknown }) => String(a.id).localeCompare(String(b.id));
  const content = [episodeId, [...visits].sort(byId), [...phases].sort(byId)];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}
