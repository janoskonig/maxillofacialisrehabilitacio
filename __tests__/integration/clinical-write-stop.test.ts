import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { getDbPool } from '@/lib/db';
import { clinicalWritePaused } from '@/lib/clinical-write-stop';
import { GET as chartExport } from '@/app/api/patients/[id]/chart/export/route';
import { PUT as patientUpdate } from '@/app/api/patients/[id]/route';
import { GET as recall } from '@/app/api/episodes/[id]/recall-tasks/route';
import { GET as reminders } from '@/app/api/patients/self-fill-reminders/route';
import { PUT as portal } from '@/app/api/patient-portal/health-habits/route';
import { authedRequest } from './helpers/auth';
import { createTestUser, createTestPatient, createTestEpisode, cleanupCreated } from './helpers/factories';

const toggle = 'UPDATE public.clinical_write_control SET paused = $1 WHERE singleton';

afterEach(async () => cleanupCreated());

describe('clinical emergency stop (isolated integration database only)', () => {
  it('waits for an admitted writer, even for an old route that knows nothing about the switch', async () => {
    const pool = getDbPool();
    const writer = await pool.connect();
    const controller = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE patients SET nev=nev WHERE false');
      await controller.query('BEGIN');
      await controller.query("SET LOCAL lock_timeout='150ms'");
      await expect(controller.query(toggle, [true])).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await writer.query('ROLLBACK');
      await controller.query('ROLLBACK');
      writer.release();
      controller.release();
    }
  });

  it('also stops direct SQL for a process in local read-only mode', async () => {
    const client = await getDbPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL maxrehab.clinical_read_only='on'");
      await expect(client.query('UPDATE patients SET nev=nev WHERE false')).rejects.toMatchObject({ code: 'PCL01' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('protects the old and new tables and preserves sign-in, read audit, recall and wide exports', async () => {
    const pool = getDbPool();
    expect(await clinicalWritePaused()).toBe(false);
    const user = { ...await createTestUser(undefined, { role: 'admin' }), role: 'admin' as const };
    const patient = await createTestPatient();
    const episode = await createTestEpisode(undefined, patient.id);
    const url = 'http://test.local/api/patients/' + patient.id;
    try {
      expect((await pool.query(toggle, [true])).rowCount).toBe(1);
      expect(await clinicalWritePaused()).toBe(true);
      for (const table of [
        'patients', 'patient_anamnesis', 'patient_episodes', 'patient_treatment_plans', 'patient_documents',
        'appointments', 'clinical_exams', 'exam_drafts', 'episode_portal_habits', 'episode_source_decisions',
        'ohip14_responses', 'patient_chart_revisions', 'episode_tasks', 'prostheses', 'patient_data_access_log',
      ]) {
        // Zero-row DML tests the statement guard without changing clinical records.
        await expect(pool.query('DELETE FROM public.' + table + ' WHERE false')).rejects.toMatchObject({ code: 'PCL01' });
      }
      await expect(pool.query("UPDATE users SET role='admin' WHERE false")).rejects.toMatchObject({ code: 'PCL01' });
      expect((await pool.query('UPDATE users SET last_login=now() WHERE id=$1', [user.id])).rowCount).toBe(1);
      const oldRoute = await patientUpdate(await authedRequest(url, { user, method: 'PUT', body: {} }),
        { params: { id: patient.id } });
      expect(oldRoute.status).toBe(423);
      expect((await portal(new NextRequest('http://test.local/api/patient-portal/health-habits', { method: 'PUT' }))).status).toBe(423);
      expect((await reminders(new NextRequest('http://test.local/api/patients/self-fill-reminders'))).status).toBe(423);
      const recallResult = await recall(await authedRequest('http://test.local/api/episodes/' + episode.id + '/recall-tasks',
        { user }), { params: { id: episode.id } });
      expect(recallResult.status).toBe(200);
      const download = await chartExport(await authedRequest(url + '/chart/export', { user }),
        { params: { id: patient.id } });
      expect(download.status).toBe(200);
      expect(download.headers.get('Content-Type')).toContain('spreadsheetml');
      const logs = await pool.query('SELECT 1 FROM patient_data_access_log WHERE patient_id=$1 AND actor_email=$2',
        [patient.id, user.email]);
      expect(logs.rowCount).toBeGreaterThan(0);
    } finally {
      await pool.query(toggle, [false]);
    }
    expect(await clinicalWritePaused()).toBe(false);
    expect((await pool.query('UPDATE patients SET nev=nev WHERE id=$1', [patient.id])).rowCount).toBe(1);
  });
});
