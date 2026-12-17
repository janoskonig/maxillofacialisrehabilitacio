import { Pool } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { RULE } from '../lib/episode-source-ledger/catalog';
import { inLedgerTransaction, inventoryPatient } from '../lib/episode-source-ledger/service';

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      resume: { type: 'string' },
      patient: { type: 'string' },
      limit: { type: 'string' },
      'dry-run': { type: 'boolean' },
    },
  });
  if ((values.apply && values['dry-run']) || (!values.apply && values.resume)) throw new Error('flags');
  const write = !!values.apply;
  const runId = z
    .string()
    .uuid()
    .parse(values.resume ?? randomUUID());
  const patient = z.string().uuid().optional().parse(values.patient);
  const limit = z.coerce
    .number()
    .int()
    .positive()
    .safe()
    .parse(values.limit ?? Number.MAX_SAFE_INTEGER);
  const connectionString = process.env.EPISODE_LEDGER_DATABASE_URL;
  if (!connectionString) throw new Error('url');
  const pool = new Pool({ connectionString, max: 1 });
  const result = { patients: 0, total: 0, proven: 0, retained: 0, review: 0, invalid: 0, created: 0 };
  const groups = new Map<string, { count: number; hash: ReturnType<typeof createHash> }>();
  console.log(JSON.stringify({ runId, rule: RULE, mode: write ? 'apply' : 'dry-run' }));
  try {
    let cursor: string | null = null;
    while (result.patients < limit) {
      const ids: { id: string }[] = (
        await pool.query(
          `SELECT id FROM patients p WHERE ($1::uuid IS NULL OR p.id>$1)
           AND ($2::uuid IS NULL OR p.id=$2)
           AND NOT EXISTS (SELECT 1 FROM episode_inventory_batches b WHERE b.patient_id=p.id AND b.run_id=$3)
         ORDER BY p.id LIMIT $4`,
          [cursor, patient ?? null, runId, Math.min(100, limit - result.patients)],
        )
      ).rows;
      if (!ids.length) break;
      for (const { id } of ids) {
        const batch = await inLedgerTransaction(pool, write, (db) =>
          inventoryPatient(db, id, write ? runId : undefined),
        );
        result.patients++;
        for (const k of ['total', 'proven', 'retained', 'review', 'invalid', 'created'] as const)
          result[k] += batch[k];
        for (const [table, item] of Object.entries(batch.bySource)) {
          const g = groups.get(table) ?? { count: 0, hash: createHash('sha256') };
          g.count += item.count;
          g.hash.update(id).update(item.fingerprint);
          groups.set(table, g);
        }
        cursor = id;
      }
    }
    const bySource = Object.fromEntries(
      Array.from(groups, ([name, g]) => [name, { count: g.count, fingerprint: g.hash.digest('hex') }]),
    );
    console.log(JSON.stringify({ runId, ...result, bySource }));
    if (result.invalid) process.exitCode = 2;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  // Driver messages and parameter dumps can contain clinical values.
  console.error(
    'A leltár megszakadt. Ellenőrizze a kapcsolati beállítást és a kapcsolókat.',
    error?.code ?? '',
  );
  process.exitCode = 1;
});
