import { execFile } from 'node:child_process';
import { join } from 'node:path';

// A second instance during a rolling deploy is harmless. The destination
// database serializes jobs and checks today's verified archive under the lock.
export function startDatabaseBackups() {
  const {
    NODE_ENV, DATABASE_URL, MAXREHAB_BACKUP_DATABASE_URL,
    MAXREHAB_BACKUP_PUBLIC_KEY, MAXREHAB_BACKUP_TLS_SHA256, MAXREHAB_BACKUP_RETENTION_DAYS,
  } = process.env;
  if (NODE_ENV !== 'production' || !MAXREHAB_BACKUP_DATABASE_URL) return;
  if (!DATABASE_URL || !MAXREHAB_BACKUP_PUBLIC_KEY) {
    console.error('[backup] Missing database configuration or recovery public key');
    return;
  }
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Budapest', hourCycle: 'h23', hour: '2-digit',
  });
  const calendar = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Budapest' });
  let completed = '';
  let running = false;
  function tick() {
    const now = new Date();
    const day = calendar.format(now);
    if (running || completed === day || Number(clock.format(now)) < 3) return;
    running = true;
    execFile(process.execPath, ['--max-old-space-size=64', join(process.cwd(), 'scripts/render-snapshot.cjs')], {
      env: {
        NODE_ENV, DATABASE_URL, MAXREHAB_BACKUP_DATABASE_URL, MAXREHAB_BACKUP_PUBLIC_KEY,
        MAXREHAB_BACKUP_TLS_SHA256, MAXREHAB_BACKUP_RETENTION_DAYS,
      }, timeout: 35 * 60_000, maxBuffer: 8192,
    }, (error, stdout) => {
      running = false;
      if (!error) {
        try {
          const result = JSON.parse(stdout);
          if (result.status === 'verified' || result.status === 'already-verified') {
            completed = day;
            console.log('[backup] Verified archive for', day);
            return;
          }
          if (result.status === 'busy') return;
        } catch { /* Do not log child output or connection errors. */ }
      }
      console.error('[backup] No confirmed daily archive. Retrying in 30 minutes.');
    });
  }
  setTimeout(tick, 45_000).unref();
  setInterval(tick, 30 * 60_000).unref();
}
