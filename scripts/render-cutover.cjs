'use strict';

// One-off Render cutover. No automatic fallback or destructive target reset.
// No data or credentials in logs, files, argv or the source tree.
const { Client } = require('pg');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const bin = '/usr/lib/postgresql/16/bin/';
const patch = '117_patient_chart_revisions.sql';
const hash = data => createHash('sha256').update(data).digest('hex');
const check = (v, code) => { if (!v) throw Object.assign(new Error(), { cutover: code }); };
const ident = s => '"' + s.replaceAll('"', '""') + '"';
const queryOne = async (c, q, args) => (await c.query(q, args)).rows[0];
function config(url) {
  const x = new URL(url);
  check(['postgresql:', 'postgres:'].includes(x.protocol) && x.username && x.password, 'URL');
  return {
    host: x.hostname, database: x.pathname.slice(1), port: Number(x.port || 5432),
    user: decodeURIComponent(x.username), password: decodeURIComponent(x.password),
  };
}
function connection(cfg, pin) {
  const client = new Client({
    ...cfg, ssl: { rejectUnauthorized: false }, application_name: 'maxrehab-cutover',
    connectionTimeoutMillis: 12000, statement_timeout: 90000,
    password: async () => {
      if (pin) check(client.connection.stream.getPeerCertificate().fingerprint256 === pin, 'SOURCE_TLS');
      return cfg.password;
    },
  });
  client.on('error', () => {});
  return client;
}
function tool(name, cfg, args, source) {
  const child = spawn(bin + name, args, {
    env: {
      PGHOST: cfg.host, PGPORT: String(cfg.port), PGUSER: cfg.user, PGDATABASE: cfg.database,
      PGPASSWORD: cfg.password, PGSSLMODE: 'require', PGAPPNAME: 'maxrehab-cutover',
      PGCONNECT_TIMEOUT: '12', PGOPTIONS: source ? '-c default_transaction_read_only=on -c lock_timeout=5000' : '-c lock_timeout=5000',
    },
    stdio: source ? ['ignore','pipe','pipe'] : ['pipe','ignore','pipe'], timeout: 240000,
  });
  // Restrict server diagnostics to a fixed vocabulary.
  child.stderr.on('data', b => {
    const category = b.toString().match(/permission denied|not permitted|must be owner|already exists|out of memory|no space left|lock timeout|does not exist|syntax error|incompatible|failed to connect|authentication failed/i);
    if (category) console.error('[cutover]', name, category[0]);
  });
  return child;
}
async function transfer(from, to, token) {
  const dump = tool('pg_dump', from, ['-Fc','--no-password','--no-owner','--no-acl','--no-comments','--compress=1','--lock-wait-timeout=5000','--snapshot='+token], true);
  const restore = tool('pg_restore', to, ['--no-password','--no-owner','--no-acl','--no-comments','--exit-on-error','--single-transaction','--dbname='+to.database], false);
  try {
    const [[a],[b]] = await Promise.all([once(dump,'close'), once(restore,'close'), pipeline(dump.stdout,restore.stdin)]);
    check(a === 0 && b === 0, 'COPY');
  } finally {
    for (const p of [dump,restore]) if (p.exitCode === null && !p.signalCode) p.kill();
  }
}
async function relations(db) {
  const { rows } = await db.query("SELECT relname AS name,relkind AS kind FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','S','v','m','f') ORDER BY relname COLLATE \"C\"");
  check(rows.length && rows.every(t=>/^[a-zA-Z0-9_]+$/.test(t.name) && !['f','m'].includes(t.kind)), 'CATALOG');
  return rows;
}
async function fingerprint(db, objects, omit117 = false) {
  const counts = {}, signatures = {}, sequences = {};
  const parts = objects.filter(t=>t.kind==='r').map(({name})=>
    `SELECT '${name}' AS tbl, count(*)::int AS n, encode(sha256(convert_to(coalesce(string_agg(k,'' ORDER BY k COLLATE "C"),''),'UTF8')),'hex') AS fp
     FROM (SELECT encode(sha256(convert_to(row_to_json(r)::text,'UTF8')),'hex') AS k FROM ONLY public."${name}" AS r
     ${omit117 && name==='node_migrations' ? "WHERE r.name <> '"+patch+"'" : ''}) AS src`);
  for(let i=0; i<parts.length; i+=16) {
    for(const {tbl,n,fp} of (await db.query(parts.slice(i,i+16).join(' UNION ALL '))).rows) {
      counts[tbl]=n; signatures[tbl]=fp;
    }
  }
  for(const {name} of objects.filter(t=>t.kind==='S')) {
    sequences[name]=await queryOne(db,'SELECT last_value::text,is_called FROM public.'+ident(name));
  }
  const digest=hash(Object.keys(counts).sort().map(t=>[t,counts[t],signatures[t]].join(':')).join('|'));
  return {counts,signatures,sequences,digest,rows:Object.values(counts).reduce((a,b)=>a+b,0)};
}
async function settings(client) {
  await client.query("SET timezone='UTC'; SET extra_float_digits=3; SET DateStyle TO 'ISO, YMD'; SET intervalstyle TO 'postgres'; SET bytea_output='hex'; SET search_path=pg_catalog; SET lock_timeout=5000");
}
async function protect(source, tables) {
  await source.query(`
    CREATE SCHEMA IF NOT EXISTS maxrehab_archive;
    CREATE FUNCTION maxrehab_archive.prevent_legacy_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Retired patient database' USING ERRCODE='25006'; END;
    $$`);
  const triggers=tables.map(t=>'CREATE TRIGGER maxrehab_source_retired BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.'+ident(t.name)+' FOR EACH STATEMENT EXECUTE FUNCTION maxrehab_archive.prevent_legacy_write();');
  for(let i=0;i<triggers.length;i+=40) await source.query(triggers.slice(i,i+40).join('\n'));
  check((await queryOne(source, "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname='maxrehab_source_retired' AND tgenabled='O'")).n===tables.length, 'PROTECTION');
}
async function perform({source, target, vault, from, to, id, encrypted, recipient}) {
  await target.connect();
  await settings(target);
  const marker = await queryOne(target, "SELECT to_regclass('maxrehab_ops.cutover') IS NOT NULL AS ready");
  if (marker.ready) {
    check((await queryOne(target, 'SELECT complete FROM maxrehab_ops.cutover WHERE id=$1', [id]))?.complete, 'UNFINISHED');
    console.log('[cutover] Already verified');
    return;
  }
  await vault.connect();
  const receipt = await queryOne(vault, 'SELECT meta FROM public.maxrehab_bundles WHERE id=$1 AND verified_at IS NOT NULL',[id]);
  check(receipt && receipt.meta.encrypted===encrypted && receipt.meta.recipient===recipient, 'BACKUP');
  const bytes = await queryOne(vault,'SELECT count(*)::int AS n,sum(octet_length(payload)) AS size FROM public.maxrehab_parts WHERE id=$1', [id]);
  check(bytes.n===receipt.meta.parts && Number(bytes.size)===receipt.meta.size,'BACKUP_SIZE');
  await source.connect();
  await settings(source);
  const old = await relations(source);
  const tables = old.filter(t=>['r','p'].includes(t.kind));
  check((await queryOne(source, "SELECT to_regclass('public.patient_chart_revisions') IS NULL AND to_regprocedure('public.immutable_clinical_record()') IS NOT NULL AND EXISTS (SELECT 1 FROM public.node_migrations WHERE name='116_questionnaire_reminder_optout.sql') AS ok")).ok, 'PREREQUISITES');
  const file=fs.readFileSync(path.join(__dirname,'../database/migrations',patch),'utf8');
  check(hash(file)==='6296cd00aea0f79c52b84be5dd1e6f77f600ec46dc0d718d77d201e5221f303f','PATCH');
  const pre = await queryOne(target, "SELECT count(*)::int AS n FROM pg_class WHERE relnamespace='public'::regnamespace");
  check(pre.n===0,'NONEMPTY_TARGET');
  for(const db of [source,target]) {
    const locale=await queryOne(db,'SELECT datcollate,datctype FROM pg_database WHERE datname=current_database()');
    check(locale.datcollate==='C.UTF-8' && locale.datctype==='C.UTF-8','LOCALE');
  }
  await source.query('BEGIN');
  try {
    await source.query('LOCK TABLE '+tables.map(t=>'ONLY public.'+ident(t.name)).join(',')+' IN SHARE ROW EXCLUSIVE MODE');
    const {token}=await queryOne(source,'SELECT pg_export_snapshot() AS token');
    check(JSON.stringify(await relations(source))===JSON.stringify(old),'SOURCE_SCHEMA_CHANGED');
    const data=await fingerprint(source,old);
    check(data.digest===receipt.meta.digest && data.rows===receipt.meta.rows,'REFRESH_BACKUP');
    console.log('[cutover] Source locked',Object.keys(data.counts).length,data.rows,data.digest);
    await transfer(from,to,token);
    check(JSON.stringify(await relations(target))===JSON.stringify(old),'SCHEMA_COMPARE');
    const compare=async (after)=>{
      const copy=await fingerprint(target,old,after);
      const diff=Object.keys(data.signatures).filter(t=>data.signatures[t]!==copy.signatures[t]);
      if(diff.length)console.error('[cutover] Table count with differences',diff.length);
      check(copy.digest===data.digest && !diff.length && JSON.stringify(copy.sequences)===JSON.stringify(data.sequences),'INTEGRITY');
      check((await queryOne(target,"SELECT to_regclass('public.patients_full') IS NOT NULL AND to_regprocedure('public.immutable_clinical_record()') IS NOT NULL AS ok")).ok,'OBJECTS');
    };
    await compare(false);
    await target.query("SET search_path=public");
    await target.query(file.replace(/COMMIT;\s*$/,''));
    await target.query('INSERT INTO public.node_migrations(name) VALUES ($1)', [patch]);
    await settings(target);
    await compare(true);
    await target.query('CREATE SCHEMA maxrehab_ops; CREATE TABLE maxrehab_ops.cutover (id text PRIMARY KEY, digest text NOT NULL, verified_at timestamptz NOT NULL DEFAULT now(), complete boolean NOT NULL DEFAULT false)');
    await target.query('INSERT INTO maxrehab_ops.cutover(id,digest) VALUES ($1,$2)', [id,data.digest]);
    await protect(source,tables);
    await target.query('COMMIT');
    await source.query('COMMIT');
    check((await target.query('UPDATE maxrehab_ops.cutover SET complete=true WHERE id=$1',[id])).rowCount===1,'FINALIZE');
    console.log('[cutover] VERIFIED',Object.keys(data.counts).length,data.rows,Object.keys(data.sequences).length,data.digest);
  } catch(e) {
    await Promise.allSettled([source.query('ROLLBACK'),target.query('ROLLBACK')]);
    throw e;
  }
}
async function main(env) {
  const id=env.MAXREHAB_CUTOVER_ID;
  if(!id) return;
  const from=config(env.MAXREHAB_BACKUP_DATABASE_URL), to=config(env.DATABASE_URL);
  const pin=env.MAXREHAB_BACKUP_TLS_SHA256;
  check(/^pre-[a-z0-9]+-[0-9TZ:.-]+$/.test(id) && /^[a-f0-9]{64}$/.test(env.MAXREHAB_CUTOVER_SHA256), 'CONFIG');
  check(from.database==='maxillofacial_rehab' && from.host!==to.host && /^dpg-[a-z0-9-]+$/.test(to.host) && to.database==='maxrehab_live' && /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(pin),'DIRECTION');
  const source=connection(from,pin), target=connection(to), vault=connection({...to,database:'maxrehab_backup_frankfurt'});
  try {
    await perform({source,target,vault,from,to,id,encrypted:env.MAXREHAB_CUTOVER_SHA256,recipient:env.MAXREHAB_BACKUP_PUBLIC_KEY});
  } finally { await Promise.allSettled([source.end(),target.end(),vault.end()]); }
}
module.exports={main,perform,fingerprint,relations};
if(require.main===module)main(process.env).catch(e=>{
  console.error('[cutover] Stopped',e.cutover || (/^[A-Z0-9_]{3,30}$/.test(e.code)?e.code:'ERROR'));
  process.exitCode=1;
});
