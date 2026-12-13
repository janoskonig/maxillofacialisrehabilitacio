import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markOpenStaffTasksViewed } from '@/lib/user-tasks';
import { getStaffInboxSummary } from '@/lib/staff-inbox-summary';
import { getStaffNotifications } from '@/lib/staff-notifications';
import { resolveTestDatabaseUrl } from './helpers/env';

vi.mock('@/lib/doctor-communication', () => ({ getUnreadDoctorMessageCount: async () => 0 }));
let client: Client;
vi.mock('@/lib/db', () => ({ getDbPool: () => client }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const viewer = { userId: id(1), role: 'fogpótlástanász' as const };
const admin = { ...viewer, role: 'admin' as const };

beforeEach(async () => {
  client = new Client({ connectionString: resolveTestDatabaseUrl() });
  await client.connect();
  await client.query('BEGIN');
  // Only session-local tables with the columns needed by the notification query.
  await client.query(`
    CREATE TEMP TABLE users (id uuid, email text, doktor_neve text);
    CREATE TEMP TABLE patients (id uuid, nev text, kezeleoorvos_user_id uuid, kezeleoorvos text);
    CREATE TEMP TABLE patient_episodes (patient_id uuid, assigned_provider_id uuid);
    CREATE TEMP TABLE appointments (patient_id uuid, dentist_email text, id uuid, time_slot_id uuid, appointment_status text);
    CREATE TEMP TABLE available_time_slots (id uuid, start_time timestamptz);
    CREATE TEMP TABLE staff_appointment_notifications (LIKE public.staff_appointment_notifications INCLUDING DEFAULTS);
    CREATE TEMP TABLE messages (
      patient_id uuid, recipient_doctor_id uuid, sender_type text, read_at timestamptz,
      created_at timestamptz DEFAULT now(), sender_id uuid
    );
    CREATE TEMP TABLE doctor_messages (
      id uuid, sender_id uuid, recipient_id uuid, group_id uuid, read_at timestamptz,
      created_at timestamptz DEFAULT now()
    );
    CREATE TEMP TABLE doctor_message_groups (id uuid, name text);
    CREATE TEMP TABLE doctor_message_group_participants (group_id uuid, user_id uuid);
    CREATE TEMP TABLE doctor_message_reads (message_id uuid, user_id uuid);
    CREATE TEMP TABLE user_tasks (
      id uuid, assignee_user_id uuid, status text, viewed_at timestamptz, created_at timestamptz,
      assignee_kind text DEFAULT 'staff', title text DEFAULT 'Feladat', task_type text DEFAULT 'manual',
      due_at timestamptz
    );
  `);
});

afterEach(async () => {
  try { await client.query('ROLLBACK'); } finally { await client.end(); }
});

describe('staff notification visibility', () => {
  it('groups incoming unread messages by visible patient and respects recipient lanes', async () => {
    await client.query(`
      INSERT INTO patients VALUES ('${id(10)}', 'Anna', '${id(1)}'), ('${id(11)}', 'Béla', '${id(2)}');
      INSERT INTO messages VALUES
        ('${id(10)}', '${id(1)}', 'patient', NULL, '2026-03-01T10:00Z'),
        ('${id(10)}', NULL, 'patient', NULL, '2026-03-01T11:00Z'),
        ('${id(10)}', '${id(2)}', 'patient', NULL, '2026-03-01T12:00Z'),
        ('${id(10)}', '${id(1)}', 'patient', now(), '2026-03-01T13:00Z'),
        ('${id(10)}', NULL, 'doctor', NULL, '2026-03-01T14:00Z'),
        ('${id(11)}', '${id(1)}', 'patient', NULL, '2026-03-01T15:00Z');
    `);
    expect((await getStaffNotifications(viewer)).items).toEqual([{
      id: id(10), kind: 'patient', title: 'Anna', count: 2, unread: true,
      createdAt: '2026-03-01T11:00:00.000Z', dueAt: null,
    }]);
    expect((await getStaffNotifications(admin)).items).toMatchObject([
      { id: id(11), count: 1 }, { id: id(10), count: 3 },
    ]);
  });

  it('keeps direct recipients, group membership and individual group reads private even for admins', async () => {
    await client.query(`
      INSERT INTO users VALUES ('${id(2)}', 'peer@example.test', 'Kolléga');
      INSERT INTO doctor_message_groups VALUES ('${id(10)}', 'Csapat'), ('${id(11)}', 'Privát');
      INSERT INTO doctor_message_group_participants VALUES
        ('${id(10)}', '${id(1)}'), ('${id(11)}', '${id(2)}');
      INSERT INTO doctor_messages VALUES
        ('${id(20)}', '${id(2)}', '${id(1)}', NULL, NULL),
        ('${id(21)}', '${id(2)}', '${id(1)}', NULL, now()),
        ('${id(22)}', '${id(2)}', '${id(3)}', NULL, NULL),
        ('${id(23)}', '${id(2)}', NULL, '${id(10)}', now()),
        ('${id(24)}', '${id(3)}', NULL, '${id(10)}', NULL),
        ('${id(25)}', '${id(1)}', NULL, '${id(10)}', NULL),
        ('${id(26)}', '${id(2)}', NULL, '${id(10)}', NULL),
        ('${id(27)}', '${id(2)}', NULL, '${id(11)}', NULL);
      INSERT INTO doctor_message_reads VALUES ('${id(23)}', '${id(3)}'), ('${id(26)}', '${id(1)}');
    `);
    const result = await getStaffNotifications(admin);
    expect(result.items).toMatchObject([
      { id: id(2), kind: 'doctor', title: 'Kolléga', count: 1 },
      { id: 'group:' + id(10), kind: 'doctor', title: 'Csapat', count: 2 },
    ]);
    expect(await getStaffNotifications(viewer)).toEqual(result);
  });

  it('shows only own open staff tasks and places unseen tasks first without marking them seen', async () => {
    await client.query(`
      INSERT INTO user_tasks VALUES
        ('${id(10)}', '${id(1)}', 'open', now(), now()),
        ('${id(11)}', '${id(1)}', 'open', NULL, now() - interval '1 day'),
        ('${id(12)}', '${id(1)}', 'done', NULL, now()),
        ('${id(13)}', '${id(2)}', 'open', NULL, now());
      INSERT INTO user_tasks VALUES
        ('${id(14)}', NULL, 'open', NULL, now(), 'patient');
    `);
    const result = await getStaffNotifications(admin);
    expect(result.items).toMatchObject([
      { id: id(11), kind: 'task', unread: true }, { id: id(10), kind: 'task', unread: false },
    ]);
    expect(await getStaffNotifications(viewer)).toEqual(result);
  });

  it('marks a single linked task without clearing other badges and keeps the full-list action', async () => {
    await client.query(`
      INSERT INTO user_tasks VALUES
        ('${id(10)}', '${id(1)}', 'open', NULL, now()),
        ('${id(11)}', '${id(1)}', 'open', NULL, now()),
        ('${id(12)}', '${id(1)}', 'done', NULL, now()),
        ('${id(13)}', '${id(2)}', 'open', NULL, now());
    `);
    expect(await markOpenStaffTasksViewed(viewer.userId, id(10))).toBe(1);
    expect(await markOpenStaffTasksViewed(viewer.userId, id(10))).toBe(0);
    expect(await markOpenStaffTasksViewed(viewer.userId, id(12))).toBe(0);
    expect(await markOpenStaffTasksViewed(viewer.userId, id(13))).toBe(0);
    expect((await getStaffNotifications(viewer)).items).toMatchObject([
      { id: id(11), unread: true }, { id: id(10), unread: false },
    ]);
    expect(await markOpenStaffTasksViewed(viewer.userId)).toBe(1);
    expect(await markOpenStaffTasksViewed(viewer.userId)).toBe(0);
    expect((await getStaffNotifications({ ...viewer, userId: id(2) })).items)
      .toMatchObject([{ id: id(13), unread: true }]);
  });

  it('caps each category independently after grouping and reports only actual overflow', async () => {
    await client.query(`
      INSERT INTO user_tasks SELECT gen_random_uuid(), '${id(1)}', 'open', NULL, now() FROM generate_series(1,15);
      INSERT INTO patients SELECT gen_random_uuid(), 'Beteg', '${id(1)}' FROM generate_series(1,16);
      INSERT INTO messages SELECT id, NULL, 'patient', NULL FROM patients CROSS JOIN generate_series(1,2);
      INSERT INTO doctor_messages SELECT gen_random_uuid(), gen_random_uuid(), '${id(1)}', NULL, NULL
        FROM generate_series(1,17);
    `);
    const { items, more } = await getStaffNotifications(viewer);
    expect(items).toHaveLength(45);
    expect(items.filter(item => item.kind === 'patient' && item.count === 2)).toHaveLength(15);
    expect(more).toEqual({ task: false, patient: true, doctor: true, appointment: false });
  });
});

describe('appointment feed and bell', () => {
  it('handles a due reminder, hides future reminders from the badge and respects the recipient', async () => {
    await client.query(`
      INSERT INTO patients(id, nev) VALUES ('${id(10)}','Minta Anna');
      INSERT INTO available_time_slots VALUES ('${id(20)}', now() + interval '1 day');
      INSERT INTO appointments(patient_id, id, time_slot_id) VALUES ('${id(10)}','${id(30)}','${id(20)}');
      INSERT INTO staff_appointment_notifications
        (id, user_id, appointment_id, patient_id, event_type, start_time, previous_start_time,
         created_at, seen_at, remind_at) VALUES
        ('${id(41)}','${id(1)}','${id(30)}','${id(10)}','changed',now()+interval '1 day',
         now()+interval '2 days',now()-interval '2 days',now()-interval '1 day',now()-interval '1 minute'),
        ('${id(42)}','${id(1)}','${id(30)}','${id(10)}','booked',now()+interval '1 day',
         NULL,now()-interval '1 hour',now(),now()+interval '15 minutes'),
        ('${id(43)}','${id(1)}','${id(30)}','${id(10)}','cancelled',now()+interval '1 day',
         NULL,now()-interval '2 hours',NULL,NULL),
        ('${id(44)}','${id(2)}','${id(30)}','${id(10)}','booked',now()+interval '1 day',
         NULL,now(),NULL,NULL);
    `);
    expect(await getStaffInboxSummary(viewer)).toMatchObject({ appointmentUnread: 2, nextReminderInMs: 900000 });
    expect((await getStaffNotifications(viewer)).items).toMatchObject([
      { id: id(41), kind: 'appointment', eventType: 'changed', appointmentId: id(30), title: 'Minta Anna', unread: true },
      { id: id(43), eventType: 'cancelled', appointmentId: null, unread: true },
      { id: id(42), unread: false },
    ]);
    expect((await getStaffNotifications(viewer, {remindersOnly:true})).items).toMatchObject([{id: id(42)}]);
    expect((await getStaffNotifications({...admin, userId: id(2)})).items).toMatchObject([{id: id(44)}]);
    await client.query('UPDATE appointments SET patient_id = $1', [id(11)]);
    expect((await getStaffNotifications(viewer)).items[0]).toMatchObject({ appointmentId: null, title: 'Minta Anna' });
    await client.query('UPDATE staff_appointment_notifications SET seen_at = now(), remind_at = NULL WHERE user_id = $1',[id(1)]);
    expect(await getStaffInboxSummary(viewer)).toMatchObject({appointmentUnread: 0, nextReminderInMs: null});
    expect(await getStaffInboxSummary({...viewer, userId:id(2)})).toMatchObject({appointmentUnread: 1});
  });

  it('keeps older appointments reachable even when created at exactly the same instant', async () => {
    await client.query(`
      INSERT INTO staff_appointment_notifications(user_id, appointment_id, event_type, start_time, created_at)
      SELECT '${id(1)}', gen_random_uuid(), 'cancelled', now(), now() FROM generate_series(1,21);
    `);
    const first = await getStaffNotifications(viewer);
    const second = await getStaffNotifications(viewer,{appointmentPage:1});
    expect(first.more.appointment).toBe(true);
    expect(second.more.appointment).toBe(false);
    expect(new Set([...first.items,...second.items].map(i=>i.id)).size).toBe(21);
    expect((await getStaffInboxSummary(viewer)).appointmentUnread).toBe(21);
  });
});
