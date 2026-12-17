'use strict';

const { Pool } = require('pg');
const { snapshot } = require('./render-snapshot.cjs');

function assertTarget(env) {
  const url = new URL(env.DATABASE_URL);
  const params = Array.from(url.searchParams.keys());
  if (env.RENDER !== 'true' || env.RENDER_SERVICE_TYPE !== 'web' ||
      env.RENDER_SERVICE_NAME !== 'maxillofacialisrehabilitacio' ||
      env.IS_PULL_REQUEST !== 'false' || env.RENDER_GIT_BRANCH !== 'main' ||
      env.RENDER_SERVICE_ID !== 'srv-d417qv15pdvs73c0p9p0' ||
      !['postgres:', 'postgresql:'].includes(url.protocol) || !url.username || !url.password ||
      url.hostname !== 'dpg-dcf6itg473hc739keasg-a' || (url.port && url.port !== '5432') ||
      url.pathname !== '/maxrehab_live' || url.hash ||
      params.some(name => name !== 'sslmode') || params.length > 1 ||
      (params.length && url.searchParams.get('sslmode') !== 'require')) {
    throw new Error('Unconfirmed episode release target');
  }
}

async function verifyPreviousCutover(db, env) {
  // Retained by older Render installations even after cutover. Check its
  // completed receipt, never invoke the retired import as part of this release.
  if (!env.MAXREHAB_CUTOVER_ID) return;
  const receipt = await db.query('SELECT complete FROM maxrehab_ops.cutover WHERE id=$1', [env.MAXREHAB_CUTOVER_ID]);
  if (receipt.rows[0]?.complete !== true) throw new Error('Unverified previous cutover');
}

async function start(env) {
  assertTarget(env);
  const { release } = require('./episode-release.ts');
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 1, connectionTimeoutMillis: 10000,
    application_name: 'maxrehab-episode-release',
  });
  // This child contains no HTTP server. A disconnected database must stop startup.
  const db = await pool.connect();
  db.on('error', () => { process.exitCode = 1; });
  try {
    const target = await db.query("SELECT current_database()='maxrehab_live' AND current_schema()='public' AND NOT pg_is_in_recovery() AS ok");
    if (!target.rows[0].ok) throw new Error('Invalid database');
    await verifyPreviousCutover(db, env);
    await release(db, async () => {
      if (env.PATIENT_CHART_READ_ONLY === 'true' || !env.MAXREHAB_BACKUP_TLS_SHA256) {
        throw new Error('Read-only or missing archive pin');
      }
      return snapshot(env, { preEpisode: true });
    }, message => console.log('[episode-release]', message));
  } finally {
    db.release(true);
    await pool.end();
  }
}

module.exports = { assertTarget, verifyPreviousCutover };
if (require.main === module) {
  start(process.env).catch(error => {
    const sqlstate = /^[A-Z0-9]{5}$/.test(error?.code || '') ? error.code : 'stopped';
    console.error('[episode-release] startup failed', sqlstate);
    process.exitCode = 1;
  });
}
