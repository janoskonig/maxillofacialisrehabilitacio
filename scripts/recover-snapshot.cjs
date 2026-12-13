#!/usr/bin/env node
'use strict';

// ARCHIVE_DATABASE_URL, ARCHIVE_SCHEMA, ARCHIVE_ID, ARCHIVE_KEY_FILE
// Optional ARCHIVE_TLS_SHA256 for a pinned database certificate.
// node scripts/recover-snapshot.cjs                 (verification, no output file)
// node scripts/recover-snapshot.cjs --output /secure/new.dump
// Never executes the archive or modifies the connected database.

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Client } = require('pg');

function check(ok) {
  if (!ok) throw new Error('Invalid archive or recovery settings');
}

function outputPath(args) {
  if (!args.length) return undefined;
  check(args.length === 2 && args[0] === '--output' && args[1] && args[1] !== '-');
  return path.resolve(args[1]);
}

function archiveClient(url, fingerprint) {
  const u = new URL(url);
  check(['postgresql:', 'postgres:'].includes(u.protocol) && u.hostname && u.username && u.password && u.pathname.length > 1);
  const pin = fingerprint?.replaceAll(':', '').toLowerCase();
  if (fingerprint !== undefined) check(/^[0-9a-f]{64}$/.test(pin));
  const internal = /^dpg-[a-z0-9]+-[a-z]$/.test(u.hostname);
  // Parse credentials separately so a connection string cannot override TLS settings.
  const ssl = internal && !pin && !u.searchParams.has('sslmode') ? false : { rejectUnauthorized: !pin };
  const verifyPin = () => {
    if (pin) {
      const cert = db.connection.stream.getPeerCertificate();
      check(cert.fingerprint256?.replaceAll(':', '').toLowerCase() === pin);
    }
  };
  const db = new Client({
    host: u.hostname,
    port: Number(u.port || 5432),
    database: decodeURIComponent(u.pathname.slice(1)),
    user: decodeURIComponent(u.username),
    password: async () => {
      verifyPin();
      return decodeURIComponent(u.password);
    },
    ssl,
    connectionTimeoutMillis: 10000,
    application_name: 'maxrehab-verify',
    options: '-c default_transaction_read_only=on',
  });
  return { db, verifyPin };
}

function deriveKey(m, privateKey) {
  const recipient = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  check(privateKey.asymmetricKeyType === 'x25519' && recipient.toString('base64') === m.recipient);
  const publicKey = crypto.createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(m.pk, 'base64') });
  check(publicKey.asymmetricKeyType === 'x25519');
  const shared = crypto.diffieHellman({ privateKey, publicKey });
  try {
    return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(m.iv, 'hex'), Buffer.from(m.id), 32));
  } finally {
    shared.fill(0);
  }
}

async function verifyParts(db, schema, m, key, file) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(m.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(m.tag, 'hex'));
  decipher.setAAD(Buffer.from(m.id));
  const encrypted = crypto.createHash('sha256');
  const archive = crypto.createHash('sha256');
  let size = 0;
  let header = Buffer.alloc(0);
  for (let seq = 0; seq < m.parts; seq++) {
    const { rows } = await db.query(
      'SELECT payload FROM ' + schema + '.maxrehab_parts WHERE id=$1 AND seq=$2',
      [m.id, seq],
    );
    check(rows.length === 1 && Buffer.isBuffer(rows[0].payload));
    const { payload } = rows[0];
    size += payload.length;
    encrypted.update(payload);
    const block = decipher.update(payload);
    if (header.length < 5) header = Buffer.concat([header, block.subarray(0, 5 - header.length)]);
    archive.update(block);
    if (file) await file.writeFile(block);
  }
  // GCM authenticates the complete message only at final().
  const last = decipher.final();
  archive.update(last);
  check(size === m.size && header.equals(Buffer.from('PGDMP')));
  check(encrypted.digest('hex') === m.encrypted && archive.digest('hex') === m.archive);
  if (file && last.length) await file.writeFile(last);
}

async function recover(db, schema, id, privateKey, output) {
  check(['public', 'maxrehab_archive'].includes(schema) && typeof id === 'string' && id.length);
  let key, temp, file;
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const result = await db.query(
      'SELECT meta FROM ' + schema + '.maxrehab_bundles WHERE id=$1 AND verified_at IS NOT NULL',
      [id],
    );
    check(result.rows.length === 1);
    const m = result.rows[0].meta;
    check(m.id === id && /^[0-9a-f]{24}$/.test(m.iv) && /^[0-9a-f]{32}$/.test(m.tag));
    check(Number.isSafeInteger(m.parts) && m.parts > 0 && Number.isSafeInteger(m.size) && m.size >= 5);
    const counts = await db.query('SELECT count(*) AS n FROM ' + schema + '.maxrehab_parts WHERE id=$1', [id]);
    check(Number(counts.rows[0].n) === m.parts);
    key = deriveKey(m, privateKey);

    // Authenticate once without writing. Only then replay the same immutable
    // snapshot into a private file, and publish it atomically without overwriting.
    await verifyParts(db, schema, m, key);
    if (output) {
      const fresh = path.join(path.dirname(output), '.maxrehab-' + crypto.randomUUID());
      file = await fs.open(fresh, 'wx', 0o600);
      temp = fresh;
      await verifyParts(db, schema, m, key, file);
      await file.sync();
      await file.close();
      file = undefined;
    }
    await db.query('COMMIT');
    if (output) await fs.link(temp, output);
    return { parts: m.parts, bytes: m.size, sha256: m.archive };
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    key?.fill(0);
    if (file) await file.close().catch(() => {});
    if (temp) await fs.unlink(temp);
  }
}

async function main(env, args) {
  const output = outputPath(args);
  const { db, verifyPin } = archiveClient(env.ARCHIVE_DATABASE_URL, env.ARCHIVE_TLS_SHA256);
  const key = crypto.createPrivateKey(await fs.readFile(env.ARCHIVE_KEY_FILE));
  // Do not surface driver diagnostics, SQL or connection details to stderr.
  db.on('error', () => {});
  try {
    await db.connect();
    verifyPin();
    const result = await recover(db, env.ARCHIVE_SCHEMA, env.ARCHIVE_ID, key, output);
    console.log(JSON.stringify({ verified: true, exported: Boolean(output), ...result }));
  } finally {
    await db.end();
  }
}

if (require.main === module) {
  main(process.env, process.argv.slice(2)).catch(() => {
    console.error('A mentés ellenőrzése vagy kiírása sikertelen. Ellenőrizd a kapcsolatot, a kulcsot, a mentés azonosítóját és a célfájlt.');
    process.exitCode = 1;
  });
}

module.exports = { recover, archiveClient, outputPath };
