import type { Pool } from 'pg';
import { getDbPool } from './db';

// No cache. Missing control row is a stop. A query failure propagates before
// the handler. Old builds and writes racing the check are stopped by migration 135.
export async function databaseWritePaused(db?: Pick<Pool, 'query'>): Promise<boolean> {
  const state = await (db ?? getDbPool()).query<{ paused: boolean }>(
    'SELECT paused FROM public.clinical_write_control WHERE singleton',
  );
  return state.rows[0]?.paused !== false;
}
