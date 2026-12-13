import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { startDatabaseBackups } from '../../lib/database-backup-schedule';

vi.mock('node:child_process', () => {
  const execFile = vi.fn();
  return { execFile, default: { execFile } };
});

const child = vi.mocked(execFile);
const callback = (n: number) => child.mock.calls[n][3] as unknown as (e: null | Error, stdout: string) => void;

describe('server-side database backup schedule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T01:55:00Z'));
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_URL', 'source');
    vi.stubEnv('MAXREHAB_BACKUP_DATABASE_URL', 'dest');
    vi.stubEnv('MAXREHAB_BACKUP_PUBLIC_KEY', 'recipient');
    vi.stubEnv('JWT_SECRET', 'unrelated-secret');
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('does nothing without a separate archive connection', () => {
    vi.stubEnv('MAXREHAB_BACKUP_DATABASE_URL', '');
    startDatabaseBackups();
    vi.advanceTimersByTime(36 * 3600000);
    expect(child).not.toHaveBeenCalled();
  });

  it('waits until 03:00 Budapest and runs once per local day with a limited environment', () => {
    startDatabaseBackups();
    vi.advanceTimersByTime(60000);
    expect(child).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30 * 60000);
    expect(child).toHaveBeenCalledTimes(1);
    expect(child.mock.calls[0][2]).toMatchObject({ env: { DATABASE_URL: 'source' } });
    expect(JSON.stringify(child.mock.calls[0][2])).not.toContain('unrelated-secret');
    callback(0)(null, '{"status":"verified"}');
    vi.advanceTimersByTime(23 * 3600000);
    expect(child).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3600000);
    expect(child).toHaveBeenCalledTimes(2);
  });

  it('never overlaps checks, retries failures, and suppresses raw child errors', () => {
    vi.setSystemTime(new Date('2026-06-11T01:03:00Z'));
    startDatabaseBackups();
    vi.advanceTimersByTime(31 * 60000);
    expect(child).toHaveBeenCalledTimes(1);
    callback(0)(Error('private'), 'private');
    expect(console.error).toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('private');
    vi.advanceTimersByTime(30 * 60000);
    callback(1)(null, '{"status":"busy"}');
    vi.advanceTimersByTime(30 * 60000);
    callback(2)(null, '{"status":"already-verified"}');
    vi.advanceTimersByTime(3600000);
    expect(child).toHaveBeenCalledTimes(3);
  });
});
