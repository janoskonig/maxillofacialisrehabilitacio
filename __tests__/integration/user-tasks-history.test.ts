import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  delegateStaffTask,
  listOpenTasksForStaff,
  listRecentlyCompletedTasksForStaff,
  markTaskDoneForStaff,
} from '@/lib/user-tasks';
import { resolveTestDatabaseUrl } from './helpers/env';

let client: Client;
vi.mock('@/lib/db', () => ({ getDbPool: () => client }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const owner = id(1);
const colleague = id(2);

beforeEach(async () => {
  client = new Client({ connectionString: resolveTestDatabaseUrl() });
  await client.connect();
  await client.query('BEGIN');
  // Transaction-scoped NOW() keeps both ends of the history window deterministic.
  await client.query(`
    CREATE TEMP TABLE patients (id uuid PRIMARY KEY, nev text);
    CREATE TEMP TABLE user_tasks (
      id uuid PRIMARY KEY, assignee_kind text DEFAULT 'staff', assignee_user_id uuid,
      patient_id uuid, status text DEFAULT 'open', task_type text DEFAULT 'manual',
      title text DEFAULT 'Teendő', metadata jsonb DEFAULT '{}'::jsonb,
      created_at timestamptz DEFAULT now(), completed_at timestamptz,
      due_at timestamptz, viewed_at timestamptz
    );
  `);
});

afterEach(async () => {
  try { await client.query('ROLLBACK'); } finally { await client.end(); }
});

describe('personal staff task history', () => {
  it('selects only the assignee’s completed staff tasks in the last 30 days, newest first', async () => {
    await client.query(`
      INSERT INTO patients VALUES ('${id(30)}', 'Minta Anna');
      INSERT INTO user_tasks (id, assignee_kind, assignee_user_id, status, completed_at, patient_id) VALUES
        ('${id(10)}', 'staff', '${owner}', 'done', now() - interval '30 days', NULL),
        ('${id(12)}', 'staff', '${owner}', 'done', now(), NULL),
        ('${id(11)}', 'staff', '${owner}', 'done', now(), '${id(30)}'),
        ('${id(13)}', 'staff', '${owner}', 'done', now() - interval '30 days 1 second', NULL),
        ('${id(14)}', 'staff', '${owner}', 'done', now() + interval '1 second', NULL),
        ('${id(15)}', 'staff', '${owner}', 'done', NULL, NULL),
        ('${id(16)}', 'staff', '${owner}', 'cancelled', now(), NULL),
        ('${id(17)}', 'staff', '${owner}', 'open', NULL, NULL),
        ('${id(18)}', 'staff', '${colleague}', 'done', now(), NULL),
        ('${id(19)}', 'patient', '${owner}', 'done', now(), NULL);
    `);

    const tasks = await listRecentlyCompletedTasksForStaff(owner);
    expect(tasks).toMatchObject([
      { id: id(11), patientName: 'Minta Anna', completedAt: expect.any(Date), status: 'done' },
      { id: id(12), patientName: null },
      { id: id(10) },
    ]);
    expect(await listRecentlyCompletedTasksForStaff(colleague)).toMatchObject([{ id: id(18) }]);
    expect(await listOpenTasksForStaff(owner)).toMatchObject([{ id: id(17), viewedAt: null }]);
    expect((await client.query('SELECT id FROM user_tasks WHERE viewed_at IS NOT NULL')).rows).toEqual([]);
  });

  it.each(['manual', 'document_upload', 'meeting_action'])('moves an open %s task between owners and into read-only history', async type => {
    const taskId = id(20);
    const transfer = { taskId, fromUserId: owner, toUserId: colleague };
    await client.query(
      'INSERT INTO user_tasks (id, assignee_user_id, task_type, viewed_at) VALUES ($1, $2, $3, now())',
      [taskId, owner, type],
    );
    expect(await markTaskDoneForStaff(taskId, colleague)).toBe(false);
    expect(await delegateStaffTask({ taskId, fromUserId: colleague, toUserId: owner })).toBe(false);
    expect(await delegateStaffTask(transfer)).toBe(true);
    expect(await listOpenTasksForStaff(colleague)).toMatchObject([{
      id: taskId, viewedAt: null, metadata: { delegatedFromUserId: owner },
    }]);
    expect(await markTaskDoneForStaff(taskId, owner)).toBe(false);
    expect(await markTaskDoneForStaff(taskId, colleague)).toBe(true);
    expect(await listRecentlyCompletedTasksForStaff(owner)).toEqual([]);
    expect(await listRecentlyCompletedTasksForStaff(colleague)).toMatchObject([{ id: taskId }]);
    expect(await markTaskDoneForStaff(taskId, colleague)).toBe(false);
    expect(await delegateStaffTask({ taskId, fromUserId: colleague, toUserId: owner })).toBe(false);
  });

  it.each(['missing_data', 'staff_registration_review', 'ohip14'])('leaves %s tasks to their owning workflow', async type => {
    const taskId = id(21);
    await client.query(
      'INSERT INTO user_tasks (id, assignee_user_id, task_type) VALUES ($1, $2, $3)',
      [taskId, owner, type],
    );
    expect(await markTaskDoneForStaff(taskId, owner)).toBe(false);
    expect(await delegateStaffTask({ taskId, fromUserId: owner, toUserId: colleague })).toBe(false);
    expect(await listOpenTasksForStaff(owner)).toMatchObject([{ id: taskId, completedAt: null, metadata: {} }]);
  });
});
