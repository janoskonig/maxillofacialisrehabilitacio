'use strict';

const { Pool } = require('pg');
const { snapshot } = require('./render-snapshot.cjs');

function assertTarget(env) {
  const url = new URL(env.DATABASE_URL);
  const params = Array.from(url.searchParams.keys());
  if (env.RENDER !== 'true' || env.RENDER_SERVICE_TYPE !== 'web' ||
      env.RENDER_SERVICE_NAME !== 'maxillofacialisrehabilitacio' ||
      env.IS_PULL_REQUEST !== 'false' || env.RENDER_GIT_BRANCH !== 'main' ||
      !/^srv-[a-z0-9]+$/.test(env.RENDER_SERVICE_ID || '') ||
      !['postgres:', 'postgresql:'].includes(url.protocol) || !url.username || !url.password ||
      !/^dpg-[a-z0-9]+-a$/.test(url.hostname) || (url.port && url.port !== '5432') ||
      url.pathname !== '/maxrehab_live' || url.hash ||
      params.some(name => name !== 'sslmode') || params.length > 1 ||
      (params.length && url.searchParams.get('sslmode') !== 'require') || env.MAXREHAB_CUTOVER_ID) {
    throw new Error('Unconfirmed episode release target');
  }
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

module.exports = { assertTarget };
if (require.main === module) {
  start(process.env).catch(error => {
    const sqlstate = /^[A-Z0-9]{5}$/.test(error?.code || '') ? error.code : 'stopped';
    console.error('[episode-release] startup failed', sqlstate);
    process.exitCode = 1;
  });
}
