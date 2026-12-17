// @vitest-environment node
import type { PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { assertTarget, verifyPreviousCutover } from '../../scripts/render-episode-release.cjs';
import { release, releasePlan } from '../../scripts/episode-release';

const target = {
  RENDER: 'true', RENDER_SERVICE_TYPE: 'web', RENDER_SERVICE_ID: 'srv-d417qv15pdvs73c0p9p0',
  RENDER_SERVICE_NAME: 'maxillofacialisrehabilitacio',
  IS_PULL_REQUEST: 'false', RENDER_GIT_BRANCH: 'main',
  DATABASE_URL: 'postgresql://test:test@dpg-dcf6itg473hc739keasg-a/maxrehab_live',
};

describe('managed episode release', () => {
  it('only accepts the private managed primary on the production branch', () => {
    expect(() => assertTarget(target)).not.toThrow();
    for (const change of [
      { RENDER: 'false' }, { RENDER_SERVICE_NAME: 'preview' }, { RENDER_SERVICE_TYPE: 'cron' },
      { IS_PULL_REQUEST: 'true' }, { RENDER_GIT_BRANCH: 'other' }, { RENDER_SERVICE_ID: 'srv-other' },
      { DATABASE_URL: target.DATABASE_URL + '?host=other' },
      { DATABASE_URL: target.DATABASE_URL + '?sslmode=disable' },
      { DATABASE_URL: target.DATABASE_URL.replace('dpg-dcf6itg473hc739keasg-a', 'localhost') },
      { DATABASE_URL: target.DATABASE_URL.replace('maxrehab_live', 'maxrehab_backup_frankfurt') },
    ]) expect(() => assertTarget({ ...target, ...change })).toThrow();
  });

  it('checks a retained historical cutover marker without re-importing the database', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ complete: true }] });
    await verifyPreviousCutover({ query }, {});
    expect(query).not.toHaveBeenCalled();
    const env = { MAXREHAB_CUTOVER_ID: 'previous' };
    await expect(verifyPreviousCutover({ query }, env)).rejects.toThrow();
    await verifyPreviousCutover({ query }, env);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/^SELECT complete /), ['previous']);
  });

  it('wraps exactly seven migrations and both rehearsal checks in one caller-owned transaction', () => {
    const plan = releasePlan();
    expect(plan.steps.map(s => Number(s.name.slice(0, 3)))).toEqual([129, 130, 131, 132, 133, 134, 135]);
    for (const body of [plan.pre, plan.post, ...plan.steps.map(s => s.body)]) {
      expect(body).not.toMatch(/^\s*(BEGIN|COMMIT|ROLLBACK);/im);
    }
    expect(plan.pre).toContain('FROM report ORDER BY');
    expect(plan.post).toContain('FROM checks ORDER BY');
  });

  it.each(['busy', 'incomplete', 'missing baseline', 'missing tables', 'ready'])('handles %s without a new backup or clinical writes', async mode => {
    const names = ['128_appointment_notification_retries.sql', ...releasePlan().steps.map(s => s.name)];
    const query = vi.fn(async (sql: string, args?: string[][]) => {
      if (sql.includes('pg_try_advisory')) return { rows: [{ ok: mode !== 'busy' }] };
      if (sql.includes('node_migrations')) {
        const rows = mode === 'missing baseline' ? [] : mode === 'incomplete' ? names.slice(0, 2) : names;
        return { rows: rows.map(name => ({ name })) };
      }
      if (sql.includes('to_regclass')) return { rowCount: mode === 'missing tables' ? 0 : args?.[0].length };
      if (sql.startsWith('SELECT paused')) return { rowCount: 1, rows: [{ paused: true }] };
      if (!/^(BEGIN|SET LOCAL|ROLLBACK|COMMIT)/.test(sql)) throw new Error('unexpected write');
      return { command: sql };
    });
    const backup = vi.fn();
    const result = release({ query } as unknown as PoolClient, backup, vi.fn());
    if (mode === 'ready') await result;
    else await expect(result).rejects.toThrow();
    expect(backup).not.toHaveBeenCalled();
    expect(query).toHaveBeenLastCalledWith(mode === 'ready' ? 'COMMIT' : 'ROLLBACK');
  });
});
