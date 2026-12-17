'use strict';

// Run in the Render private network with "node scripts/render-snapshot.cjs".
// pg_dump takes one consistent snapshot. No plaintext or key material is written to disk.
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const { Client } = require('pg');

const PG_BIN = '/usr/lib/postgresql/16/bin/';
const CHUNK = 256 * 1024;
const sha256 = () => crypto.createHash('sha256');

function database(url, name) {
  const u = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || u.pathname !== '/' + name ||
      !u.hostname || !u.username || !u.password || u.hash) {
    throw new Error('Invalid database configuration');
  }
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: name,
  };
}

function recipientKey(text) {
  const key = crypto.createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(text, 'base64') });
  if (key.asymmetricKeyType !== 'x25519' ||
      key.export({ format: 'der', type: 'spki' }).toString('base64') !== text) {
    throw new Error('Invalid backup public key');
  }
  return key;
}

async function prepare(db, preEpisode) {
  const lock = await db.query(
    "SELECT pg_try_advisory_xact_lock(hashtext('maxrehab_archive.daily')) AS acquired"
  );
  if (!lock.rows[0].acquired) return 'busy';
  await db.query("SET LOCAL search_path TO pg_catalog");
  const schema = await db.query("SELECT to_regnamespace('maxrehab_archive') AS ns");
  if (!schema.rows[0].ns) await db.query('CREATE SCHEMA maxrehab_archive');
  await db.query(`
    SET LOCAL TIME ZONE 'Europe/Budapest';
    CREATE TABLE IF NOT EXISTS maxrehab_archive.maxrehab_bundles (
      id text PRIMARY KEY, meta jsonb NOT NULL, verified_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS maxrehab_archive.maxrehab_parts (
      id text REFERENCES maxrehab_archive.maxrehab_bundles(id),
      seq integer NOT NULL, payload bytea NOT NULL, PRIMARY KEY (id, seq)
    )`);
  // Share the archive lock, but a release backup neither consumes today's
  // daily slot nor treats an earlier backup as proof of the current data.
  if (preEpisode) return null;
  const result = await db.query(`
    SELECT 1 FROM maxrehab_archive.maxrehab_bundles
    WHERE id LIKE 'daily-%'
      AND verified_at >= CURRENT_DATE AND verified_at < CURRENT_DATE + 1 LIMIT 1`);
  return result.rows.length ? 'already-verified' : null;
}

// A successful pipe alone is insufficient: pg_dump or pg_restore may still exit nonzero.
async function pgTool(child, transfer) {
  try {
    const [[code]] = await Promise.all([once(child, 'close'), transfer()]);
    if (code !== 0) throw new Error('Postgres utility failed');
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}

async function save(db, launch, source, meta, key) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'hex'));
  cipher.setAAD(Buffer.from(meta.id));
  const plain = sha256();
  const encrypted = sha256();
  const dump = launch(PG_BIN + 'pg_dump', [
    '-Fc', '--compress=6', '--no-password', '--lock-wait-timeout=5000',
  ], {
    stdio: ['ignore', 'pipe', 'ignore'], timeout: 900000,
    env: {
      PGHOST: source.host, PGPORT: String(source.port), PGDATABASE: source.database,
      PGUSER: source.user, PGPASSWORD: source.password, PGSSLMODE: source.sslmode,
      PGAPPNAME: 'maxrehab-snapshot', PGCONNECT_TIMEOUT: '15',
      PGOPTIONS: '-c default_transaction_read_only=on',
    },
  });
  async function write(payload) {
    if (!payload.length) return;
    encrypted.update(payload);
    await db.query(
      'INSERT INTO maxrehab_archive.maxrehab_parts (id, seq, payload) VALUES ($1, $2, $3)',
      [meta.id, meta.parts, payload]
    );
    meta.parts++;
    meta.size += payload.length;
  }
  await pgTool(dump, async () => {
    let chunks = [], bytes = 0;
    for await (const input of dump.stdout) {
      plain.update(input);
      chunks.push(cipher.update(input));
      bytes += input.length;
      if (bytes >= CHUNK) {
        await write(Buffer.concat(chunks));
        chunks = [];
        bytes = 0;
      }
    }
    chunks.push(cipher.final());
    await write(Buffer.concat(chunks));
  });
  if (!meta.size) throw new Error('Empty dump');
  meta.tag = cipher.getAuthTag().toString('hex');
  meta.archive = plain.digest('hex');
  meta.encrypted = encrypted.digest('hex');
}

async function verify(db, launch, meta, key) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'hex'));
  decipher.setAAD(Buffer.from(meta.id));
  decipher.setAuthTag(Buffer.from(meta.tag, 'hex'));
  const plain = sha256();
  const encrypted = sha256();
  async function* read() {
    for (let seq = 0; seq < meta.parts; seq++) {
      const result = await db.query(
        'SELECT payload FROM maxrehab_archive.maxrehab_parts WHERE id = $1 AND seq = $2',
        [meta.id, seq]
      );
      const { payload } = result.rows[0];
      encrypted.update(payload);
      const data = decipher.update(payload);
      plain.update(data);
      yield data;
    }
    const last = decipher.final();
    plain.update(last);
    yield last;
  }
  const restore = launch(PG_BIN + 'pg_restore', ['--exit-on-error', '--file=/dev/null'], {
    env: {}, stdio: ['pipe', 'ignore', 'ignore'], timeout: 900000,
  });
  await pgTool(restore, () => pipeline(read(), restore.stdin));
  if (plain.digest('hex') !== meta.archive || encrypted.digest('hex') !== meta.encrypted) {
    throw new Error('Archive digest mismatch');
  }
}

function archiveClient(Database, remote, fingerprint) {
  const pin = fingerprint?.trim().toLowerCase().replaceAll(':', '');
  if (fingerprint !== undefined && !/^[0-9a-f]{64}$/.test(pin)) {
    throw new Error('Invalid TLS fingerprint');
  }
  function checkPeer() {
    // When the legacy server has a self-signed certificate, verify its exact
    // fingerprint BEFORE releasing the password and again before doing any work.
    if (!pin) return;
    const peer = db.connection.stream.getPeerCertificate();
    if (peer?.fingerprint256?.toLowerCase().replaceAll(':', '') !== pin) {
      throw new Error('TLS fingerprint mismatch');
    }
  }
  const db = new Database({
    ...remote,
    ssl: pin ? { rejectUnauthorized: false } : {
      rejectUnauthorized: true,
      checkServerIdentity: (_, cert) => require('node:tls').checkServerIdentity(remote.host, cert),
    },
    password: async () => { checkPeer(); return remote.password; },
    application_name: 'maxrehab-archive', connectionTimeoutMillis: 15000, statement_timeout: 60000,
  });
  return { db, checkPeer };
}

// Disabled by default. Only rotate complete snapshots produced by this job for
// the same recovery key, while holding the lock and after verifying the new one.
async function rotate(db, days, recipient) {
  const expired = await db.query(`
    SELECT id FROM maxrehab_archive.maxrehab_bundles
    WHERE id ~ '^daily-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
      AND meta->>'recipient' = $1 AND meta->>'id' = id
      AND verified_at IS NOT NULL AND verified_at < CURRENT_DATE - $2::integer
    FOR UPDATE`, [recipient, days]);
  if (!expired.rows.length) return;
  const ids = expired.rows.map(row => row.id);
  await db.query('DELETE FROM maxrehab_archive.maxrehab_parts WHERE id = ANY($1::text[])', [ids]);
  await db.query('DELETE FROM maxrehab_archive.maxrehab_bundles WHERE id = ANY($1::text[])', [ids]);
}

async function snapshot(env, { Database = Client, launch = spawn, preEpisode = false } = {}) {
  if (typeof preEpisode !== 'boolean') throw new Error('Invalid snapshot mode');
  const source = database(env.DATABASE_URL, 'maxrehab_live');
  const remote = database(env.MAXREHAB_BACKUP_DATABASE_URL, 'maxillofacial_rehab');
  if (!/^dpg-[a-z0-9-]+$/.test(source.host) || source.host === remote.host) {
    throw new Error('Invalid backup direction');
  }
  const days = env.MAXREHAB_BACKUP_RETENTION_DAYS;
  if (days !== undefined && (!/^[1-9][0-9]*$/.test(days) || !Number.isSafeInteger(Number(days)) || Number(days) < 30)) {
    throw new Error('Invalid archive retention period');
  }
  const recipient = env.MAXREHAB_BACKUP_PUBLIC_KEY;
  const publicKey = recipientKey(recipient);
  source.sslmode = new URL(env.DATABASE_URL).searchParams.get('sslmode') === 'require' ? 'require' : 'prefer';
  const { db, checkPeer } = archiveClient(Database, remote, env.MAXREHAB_BACKUP_TLS_SHA256);
  // An idle disconnect during the dump also causes the transaction to roll back.
  db.on('error', () => {});
  let key;
  let transaction = false;
  try {
    await db.connect();
    checkPeer();
    await db.query('BEGIN');
    transaction = true;
    const skipped = await prepare(db, preEpisode);
    if (skipped) {
      await db.query('ROLLBACK');
      return { status: skipped };
    }
    const id = (preEpisode ? 'pre-episode-' : 'daily-') + new Date().toISOString();
    const pair = crypto.generateKeyPairSync('x25519');
    const iv = crypto.randomBytes(12);
    const shared = crypto.diffieHellman({ privateKey: pair.privateKey, publicKey });
    key = Buffer.from(crypto.hkdfSync('sha256', shared, iv, Buffer.from(id), 32));
    shared.fill(0);
    const meta = {
      id, format: 'pg_dump 16 custom', crypto: 'X25519 HKDF-SHA256(salt=iv,info=id) AES-256-GCM(aad=id)',
      recipient, pk: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      iv: iv.toString('hex'), parts: 0, size: 0,
    };
    await db.query('INSERT INTO maxrehab_archive.maxrehab_bundles (id, meta) VALUES ($1, $2)', [id, {}]);
    await save(db, launch, source, meta, key);
    await verify(db, launch, meta, key);
    const result = await db.query(
      'UPDATE maxrehab_archive.maxrehab_bundles SET meta = $2, verified_at = clock_timestamp() WHERE id = $1',
      [id, meta]
    );
    if (result.rowCount !== 1) throw new Error('Missing archive manifest');
    if (!preEpisode && days !== undefined) await rotate(db, Number(days), recipient);
    await db.query('COMMIT');
    return {
      status: 'verified', id, pk: meta.pk, iv: meta.iv, proof: sha256().update(key).digest('hex'),
      parts: meta.parts, size: meta.size, archive: meta.archive, encrypted: meta.encrypted,
    };
  } catch (error) {
    if (transaction) await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    key?.fill(0);
    await db.end();
  }
}

module.exports = { snapshot };

if (require.main === module) {
  snapshot(process.env).then(
    result => console.log(JSON.stringify(result)),
    () => {
      // Connection strings and Postgres errors can contain patient or credential data.
      console.error('MaxRehab archive failed');
      process.exitCode = 1;
    }
  );
}
