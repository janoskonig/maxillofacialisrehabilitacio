// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { snapshot } from '../../scripts/render-snapshot.cjs';
import { recover } from '../../scripts/recover-snapshot.cjs';

const key = generateKeyPairSync('x25519');
const recipient = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const env = {
  DATABASE_URL: 'postgresql://db:source%3Apass@dpg-test-a/maxrehab_live?sslmode=require',
  MAXREHAB_BACKUP_DATABASE_URL: 'postgresql://archive:destination@backup.test/maxillofacial_rehab?sslmode=disable',
  MAXREHAB_BACKUP_PUBLIC_KEY: recipient,
  MAXREHAB_BACKUP_TLS_SHA256: 'AB'.repeat(32),
};
const original = Buffer.concat([Buffer.from('PGDMP'), Buffer.alloc(570000, 42)]);
const digest = (input: Buffer) => createHash('sha256').update(input).digest('hex');
const run = (settings: Record<string, string | undefined>, mocks: ReturnType<typeof fixture> & { preEpisode?: boolean }) =>
  snapshot(settings, mocks as unknown as Parameters<typeof snapshot>[1]);

function fixture(options: { busy?: boolean; exists?: boolean; tamper?: boolean; fail?: string } = {}) {
  const parts: Buffer[] = [];
  const restored: Buffer[] = [];
  const queries: string[] = [];
  let manifest: Record<string, string> = {};
  const old = 'daily-2020-01-01T04:30:00.000Z';
  const connect = vi.fn();
  const expired = vi.fn();
  const deleted = vi.fn();
  class Database extends EventEmitter {
    connection = { stream: { getPeerCertificate: () => ({ fingerprint256: Array(32).fill('ab').join(':') }) } };
    constructor(private config: { password: () => Promise<string> }) { super(); }
    async connect() { connect(await this.config.password()); }
    async end() {}
    async query(sql: string, args: unknown[] = []) {
      queries.push(sql);
      if (sql.includes('pg_try_advisory_xact_lock')) return { rows: [{ acquired: !options.busy }] };
      if (sql.includes('to_regnamespace')) return { rows: [{ ns: 'maxrehab_archive' }] };
      if (sql.includes('SELECT 1 FROM')) return { rows: options.exists ? [{}] : [] };
      if (sql.includes('INSERT INTO maxrehab_archive.maxrehab_parts')) parts.push(args[2] as Buffer);
      if (sql.includes('SELECT payload')) {
        const payload = Buffer.from(parts[Number(args[1])]);
        if (options.tamper) payload[0] ^= 1;
        return { rows: [{ payload }] };
      }
      if (sql.startsWith('UPDATE ')) manifest = args[1] as typeof manifest;
      if (sql.includes('FOR UPDATE')) {
        expired(sql, args);
        return { rows: [{ id: old }] };
      }
      if (sql.startsWith('DELETE ')) deleted(args);
      return { rows: [], rowCount: 1 };
    }
  }
  const launch = vi.fn((path: string, _args: string[], _opts: { env: Record<string, string> }) => {
    const dump = path.endsWith('pg_dump');
    const child = Object.assign(new EventEmitter(), {
      stdout: Readable.from([original.subarray(0, 300000), original.subarray(300000)]),
      stdin: new PassThrough(),
      kill: vi.fn(),
    });
    if (!dump) child.stdin.on('data', data => restored.push(data));
    const close = () => child.emit('close', options.fail && path.endsWith(options.fail) ? 1 : 0);
    if (dump) child.stdout.once('end', close);
    else child.stdin.once('finish', close);
    return child;
  });
  return { Database, connect, launch, parts, restored, queries, expired, deleted, old, manifest: () => manifest };
}

describe('Render encrypted daily snapshot', () => {
  it('can be independently decrypted with the recovery key only, and is verified before commit', async () => {
    const f = fixture();
    const result = await run(env, f);
    expect(result.status).toBe('verified');
    expect(result.id).toMatch(/^daily-/);
    expect(f.connect).toHaveBeenCalledWith('destination');
    expect(f.queries.join(' ')).toContain('Europe/Budapest');
    expect(f.queries.join(' ')).toContain("id LIKE 'daily-%'");
    expect(f.queries.join(' ')).not.toMatch(/CREATE SCHEMA|DELETE /);
    expect(f.queries.slice(-2)).toEqual([expect.stringContaining('verified_at = clock_timestamp()'), 'COMMIT']);
    const [dump, restore] = f.launch.mock.calls;
    expect(dump[0]).toBe('/usr/lib/postgresql/16/bin/pg_dump');
    expect(dump[1]).toContain('-Fc');
    expect(dump[2].env).toMatchObject({
      PGPASSWORD: 'source:pass', PGSSLMODE: 'require', PGOPTIONS: '-c default_transaction_read_only=on',
    });
    expect(restore[1]).toEqual(['--exit-on-error', '--file=/dev/null']);
    expect(restore[2].env).toEqual({});
    expect(f.parts.length).toBeGreaterThan(1);
    expect(Buffer.concat(f.restored).equals(original)).toBe(true);
    const encrypted = Buffer.concat(f.parts);
    const meta = f.manifest();
    expect(meta.archive).toEqual(digest(original));
    expect(meta.encrypted).toEqual(digest(encrypted));
    expect(meta.recipient).toBe(recipient);
    expect(encrypted.equals(original)).toBe(false);
    const shared = diffieHellman({
      privateKey: key.privateKey,
      publicKey: createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(meta.pk, 'base64') }),
    });
    const iv = Buffer.from(meta.iv, 'hex');
    const recovery = Buffer.from(hkdfSync('sha256', shared, iv, Buffer.from(meta.id), 32));
    expect(result.proof).toBe(digest(recovery));
    const decipher = createDecipheriv('aes-256-gcm', recovery, iv);
    decipher.setAAD(Buffer.from(meta.id));
    decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
    expect(Buffer.concat([decipher.update(encrypted), decipher.final()]).equals(original)).toBe(true);
  });

  it('creates a fresh, recoverable pre-episode backup despite today’s daily backup and never prunes', async () => {
    const f = fixture({ exists: true });
    const result = await run({ ...env, MAXREHAB_BACKUP_RETENTION_DAYS: '30' }, { ...f, preEpisode: true });
    expect(result.status).toBe('verified');
    expect(result.id).toMatch(/^pre-episode-/);
    expect(result.id).toBe(f.manifest().id);
    expect(f.expired).not.toHaveBeenCalled();
    expect(f.deleted).not.toHaveBeenCalled();
    expect(f.queries.slice(-2)).toEqual([expect.stringContaining('verified_at = clock_timestamp()'), 'COMMIT']);
    const archive = {
      async query(sql: string, args: unknown[] = []) {
        if (sql.startsWith('SELECT')) expect(args[0]).toBe(result.id);
        if (sql.startsWith('SELECT meta')) return { rows: [{ meta: f.manifest() }] };
        if (sql.startsWith('SELECT count')) return { rows: [{ n: String(f.parts.length) }] };
        if (sql.startsWith('SELECT payload')) return { rows: [{ payload: f.parts[Number(args[1])] }] };
        return { rows: [] };
      },
    };
    await expect(recover(archive, 'maxrehab_archive', result.id, key.privateKey, undefined))
      .resolves.toEqual({ parts: f.parts.length, bytes: original.length, sha256: digest(original) });
  });

  it('keeps the archive lock and integrity checks for a pre-episode backup', async () => {
    const busy = fixture({ busy: true });
    expect((await run(env, { ...busy, preEpisode: true })).status).toBe('busy');
    expect(busy.launch).not.toHaveBeenCalled();
    const corrupt = fixture({ exists: true, tamper: true });
    await expect(run(env, { ...corrupt, preEpisode: true })).rejects.toThrow();
    expect(corrupt.queries.at(-1)).toBe('ROLLBACK');
    expect(corrupt.queries.join(' ')).not.toMatch(/COMMIT|verified_at = clock_timestamp/);
  });

  it.each([{ busy: true }, { exists: true }])('skips concurrent or existing verified snapshots %o', async opts => {
    const f = fixture(opts);
    expect((await run(env, f)).status).toBe(opts.busy ? 'busy' : 'already-verified');
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.queries.at(-1)).toBe('ROLLBACK');
  });

  it.each([{ fail: 'pg_dump' }, { fail: 'pg_restore' }, { tamper: true }])('rolls back failures %o without rotation', async opts => {
    const f = fixture(opts);
    await expect(run({ ...env, MAXREHAB_BACKUP_RETENTION_DAYS: '30' }, f)).rejects.toThrow();
    expect(f.queries.at(-1)).toBe('ROLLBACK');
    expect(f.queries.join(' ')).not.toMatch(/DELETE |COMMIT|verified_at = clock_timestamp/);
  });

  it('validates the pin before releasing even the remote password', async () => {
    const f = fixture();
    await expect(run({ ...env, MAXREHAB_BACKUP_TLS_SHA256: '00'.repeat(32) }, f)).rejects.toThrow('TLS fingerprint');
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });

  it.each([
    { DATABASE_URL: env.MAXREHAB_BACKUP_DATABASE_URL },
    { DATABASE_URL: env.DATABASE_URL.replace('dpg-test-a', 'public.test') },
    { MAXREHAB_BACKUP_DATABASE_URL: env.MAXREHAB_BACKUP_DATABASE_URL.replace('backup.test', 'dpg-test-a') },
    { MAXREHAB_BACKUP_PUBLIC_KEY: 'invalid' },
    { MAXREHAB_BACKUP_RETENTION_DAYS: '29' },
    { MAXREHAB_BACKUP_RETENTION_DAYS: '30.1' },
  ])('fails closed on invalid configuration %#', async patch => {
    const f = fixture();
    await expect(run({ ...env, ...patch }, f)).rejects.toThrow();
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.launch).not.toHaveBeenCalled();
  });

  it('limits optional rotation to older verified daily bundles for the same recipient', async () => {
    const f = fixture();
    await run({ ...env, MAXREHAB_BACKUP_RETENTION_DAYS: '30' }, f);
    const [sql, args] = f.expired.mock.calls[0];
    expect(sql).toContain("id ~ '^daily-");
    expect(sql).toContain("Z$'");
    expect(sql).toContain("meta->>'recipient' = $1");
    expect(sql).toContain('verified_at IS NOT NULL AND verified_at < CURRENT_DATE - $2::integer');
    expect(args).toEqual([recipient, 30]);
    expect(f.deleted.mock.calls).toEqual([[[[f.old]]], [[[f.old]]]]);
    expect(f.queries.slice(-5)).toEqual([
      expect.stringContaining('verified_at = clock_timestamp()'), sql,
      expect.stringContaining('DELETE FROM maxrehab_archive.maxrehab_parts'),
      expect.stringContaining('DELETE FROM maxrehab_archive.maxrehab_bundles'), 'COMMIT',
    ]);
  });
});
