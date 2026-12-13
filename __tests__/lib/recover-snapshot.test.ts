// @vitest-environment node
import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { archiveClient, outputPath, recover } from '../../scripts/recover-snapshot.cjs';

const id = 'synthetic-snapshot';
const hash = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const spki = (k: crypto.KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

function fixture() {
  const local = crypto.generateKeyPairSync('x25519');
  const ephemeral = crypto.generateKeyPairSync('x25519');
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: local.publicKey });
  const iv = crypto.randomBytes(12);
  const key = crypto.hkdfSync('sha256', shared, iv, Buffer.from(id), 32);
  const enc = crypto.createCipheriv('aes-256-gcm', Buffer.from(key), iv);
  enc.setAAD(Buffer.from(id));
  const data = Buffer.concat([Buffer.from('PGDMP'), crypto.randomBytes(201)]);
  const encrypted = Buffer.concat([enc.update(data), enc.final()]);
  const pieces = [encrypted.subarray(0, 3), encrypted.subarray(3, 42), encrypted.subarray(42)];
  const meta = {
    id,
    pk: spki(ephemeral.publicKey),
    recipient: spki(local.publicKey),
    iv: iv.toString('hex'),
    tag: enc.getAuthTag().toString('hex'),
    parts: pieces.length,
    size: data.length,
    archive: hash(data),
    encrypted: hash(encrypted),
  };
  const queries: string[] = [];
  let reads = 0;
  let damageReplay = false;
  const db = {
    async query(sql: string, args: (string | number)[] = []) {
      queries.push(sql);
      if (sql.startsWith('SELECT')) expect(args[0]).toBe(id);
      if (sql.startsWith('SELECT meta')) return { rows: [{ meta }] };
      if (sql.startsWith('SELECT count')) return { rows: [{ n: String(pieces.length) }] };
      if (sql.startsWith('SELECT payload')) {
        const payload = Buffer.from(pieces[Number(args[1])]);
        reads++;
        if (damageReplay && reads > meta.parts) payload[0] ^= 1;
        return { rows: [{ payload }] };
      }
      return { rows: [] };
    },
  };
  return {
    data, meta, queries, pieces, db, privateKey: local.privateKey,
    corruptSecondPass: () => { damageReplay = true; },
  };
}

describe('encrypted recovery', () => {
  it('only reads from the selected snapshot and returns integrity metadata by default', async () => {
    const { db, meta, queries, privateKey } = fixture();
    expect(outputPath([])).toBeUndefined();
    const result = await recover(db, 'public', id, privateKey, undefined);
    expect(result).toEqual({ parts: meta.parts, bytes: meta.size, sha256: meta.archive });
    expect(queries[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(queries[1]).toContain('public.maxrehab_bundles WHERE id=$1 AND verified_at IS NOT NULL');
    expect(queries.slice(1, -1).every(sql => sql.startsWith('SELECT '))).toBe(true);
    expect(queries.at(-1)).toBe('COMMIT');
  });

  it('never interpolates an unapproved schema and requires an explicit output option', async () => {
    const { db, queries, privateKey } = fixture();
    await expect(recover(db, 'unknown', id, privateKey, undefined)).rejects.toThrow();
    expect(queries).toHaveLength(0);
    expect(() => outputPath(['--output', '-'])).toThrow();
    expect(() => outputPath(['file.dump'])).toThrow();
    expect(() => outputPath(['--output', 'file.dump', '--force'])).toThrow();
  });

  it.each(['archive', 'encrypted', 'tag', 'wrongKey', 'missing', 'damaged'])('rejects %s', async which => {
    const f = fixture();
    if (which === 'archive' || which === 'encrypted') f.meta[which] = '00'.repeat(32);
    if (which === 'tag') f.meta.tag = '00'.repeat(16);
    if (which === 'missing') f.pieces.pop();
    if (which === 'damaged') f.pieces[1][0] ^= 1;
    const key = which === 'wrongKey' ? crypto.generateKeyPairSync('x25519').privateKey : f.privateKey;
    await expect(recover(f.db, 'public', id, key, undefined)).rejects.toThrow();
    expect(f.queries.at(-1)).toBe('ROLLBACK');
  });

  it('publishes the authenticated archive at 0600, preserves existing files and cleans failed replays', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'maxrehab-synthetic-'));
    const output = outputPath(['--output', join(dir, 'archive.dump')])!;
    try {
      const first = fixture();
      await recover(first.db, 'maxrehab_archive', id, first.privateKey, output);
      expect(first.queries[1]).toContain('maxrehab_archive.maxrehab_bundles');
      expect((await fs.stat(output)).mode & 0o777).toBe(0o600);
      const next = fixture();
      await expect(recover(next.db, 'public', id, next.privateKey, output)).rejects.toMatchObject({ code: 'EEXIST' });
      const broken = fixture();
      broken.corruptSecondPass();
      await expect(recover(broken.db, 'public', id, broken.privateKey, join(dir, 'bad.dump'))).rejects.toThrow();
      expect(await fs.readdir(dir)).toEqual(['archive.dump']);
      expect(await fs.readFile(output)).toEqual(first.data);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('does not allow URL options to bypass external TLS and checks pins before authentication', async () => {
    const url = 'postgresql://test:fake@db.invalid/pub?sslmode=disable';
    expect(archiveClient(url, undefined).db.ssl).toMatchObject({ rejectUnauthorized: true });
    expect(() => archiveClient(url, 'ff')).toThrow();
    const { db, verifyPin } = archiveClient(url, 'ab'.repeat(32));
    Object.assign(db.connection.stream, { getPeerCertificate: () => ({ fingerprint256: '00'.repeat(32) }) });
    expect(() => verifyPin()).toThrow();
    // pg accepts an async credential callback, but its Client type only declares the resolved password.
    const password: unknown = db.password;
    if (typeof password !== 'function') throw new Error('Missing credential callback');
    await expect(password()).rejects.toThrow();
    Object.assign(db.connection.stream, { getPeerCertificate: () => ({ fingerprint256: Array(32).fill('AB').join(':') }) });
    expect(await password()).toBe('fake');
  });
});
