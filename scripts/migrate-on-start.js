/**
 * The managed chart service has an explicit, transactional 128 → 135 upgrade.
 * Other installations retain the existing opt-in, general migration command.
 */
const { spawnSync } = require('child_process');
const path = require('path');

if (process.env.RENDER === 'true' && (process.env.RENDER_SERVICE_NAME === 'maxillofacialisrehabilitacio' ||
    process.env.DATABASE_URL?.split('?')[0].endsWith('/maxrehab_live'))) {
  const result = spawnSync(process.execPath, [
    '--import', 'tsx', path.join(__dirname, 'render-episode-release.cjs'),
  ], { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

if (process.env.MAXREHAB_CUTOVER_ID) {
  const migration = spawnSync(process.execPath, [path.join(__dirname, 'render-cutover.cjs')], {stdio: 'inherit'});
  if (migration.status !== 0) process.exit(1);
}

if (process.env.AUTO_MIGRATE_ON_START !== 'true') process.exit(0);

console.log('[migrate-on-start] AUTO_MIGRATE_ON_START=true → tracked migrációk futtatása indulás előtt');
const result = spawnSync(process.execPath, [path.join(__dirname, 'run-all-migrations.js')], {
  stdio: 'inherit',
  env: process.env,
});
if (result.status !== 0) {
  console.error(
    `[migrate-on-start] Migráció sikertelen (exit ${result.status ?? 'signal'}) — az indulást megszakítjuk, hogy ne fusson félkész sémán a szolgáltatás.`
  );
  process.exit(result.status ?? 1);
}
console.log('[migrate-on-start] Migrációk rendben, indulás.');
