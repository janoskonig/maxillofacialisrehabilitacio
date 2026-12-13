import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/lib/db';
import { sendDoctorMessage } from '@/lib/doctor-communication';
import { sendMessage } from '@/lib/communication';
import { processChatNotification } from '@/lib/messaging/chat-notification-worker';
import { withRollback } from './helpers/db';
import { createTestPatient, createTestUser } from './helpers/factories';

const { email, push } = vi.hoisted(() => ({
  email: vi.fn(), push: vi.fn(async () => ({ sent: 1, failed: 0 })),
}));
vi.mock('@/lib/email', () => ({
  isEmailDryRun: () => false,
  getBaseUrlForEmail: () => 'https://example.invalid',
  sendDoctorMessageNotification: email, sendNewMessageNotification: email,
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: push }));
vi.mock('@/lib/patient-roster', () => ({ getPatientRoster: async () => [] }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function setup(client: PoolClient) {
  // Both send functions and all of their queries use this transaction.
  vi.spyOn(db, 'getDbPool').mockReturnValue(client as unknown as Pool);
  const doctor = await createTestUser(client);
  const peer = await createTestUser(client);
  const patient = await createTestPatient(client);
  await client.query('UPDATE patients SET kezeleoorvos_user_id = $1 WHERE id = $2', [doctor.id, patient.id]);
  const input = {
    senderId: doctor.id, senderEmail: doctor.email, message: 'Hello',
    clientMessageId: randomUUID(), queueNotifications: true,
  };
  return { doctor, peer, patient, input };
}

async function jobs(client: PoolClient, message: string) {
  return (await client.query(
    `SELECT channel, recipient_id, medium, status FROM public.chat_notification_outbox
      WHERE message_id = $1 ORDER BY recipient_id, medium`, [message],
  )).rows;
}

function expected(channel: string, ...recipients: string[]) {
  return recipients.sort().flatMap(recipient_id => ['email', 'push'].map(medium => ({
    channel, recipient_id, medium, status: 'queued',
  })));
}

// A worker can only see the jobs created in THIS test, even in a shared test DB.
// The real INSERT trigger always writes to public.chat_notification_outbox.
async function runWorker(client: PoolClient, messages: string[]) {
  await client.query('CREATE TEMP TABLE chat_notification_outbox (LIKE public.chat_notification_outbox INCLUDING ALL) ON COMMIT DROP');
  await client.query(
    'INSERT INTO pg_temp.chat_notification_outbox SELECT * FROM public.chat_notification_outbox WHERE message_id = ANY($1::uuid[])',
    [messages],
  );
  for (let i = 0; i < 10; i++) {
    if (!await processChatNotification()) break;
  }
  return (await client.query('SELECT status FROM pg_temp.chat_notification_outbox ORDER BY status')).rows.map(row => row.status);
}

describe('chat notification triggers and worker', () => {
  it('only enqueues on an opted-in INSERT and keeps the existing jobs on conflict', () => withRollback(async client => {
    const { doctor, peer, input } = await setup(client);
    const direct = { ...input, recipientId: peer.id };
    const saved = await sendDoctorMessage(direct);
    expect(await jobs(client, saved.id)).toEqual(expected('doctor', peer.id));
    expect(await sendDoctorMessage(direct)).toMatchObject({ replayed: true, id: saved.id });
    await expect(sendDoctorMessage({ ...direct, recipientId: doctor.id })).rejects.toMatchObject({ status: 409 });
    expect(await jobs(client, saved.id)).toEqual(expected('doctor', peer.id));
    const sync = { ...direct, clientMessageId: randomUUID(), queueNotifications: false };
    const original = await sendDoctorMessage(sync);
    expect(await sendDoctorMessage({ ...sync, queueNotifications: true })).toMatchObject({ replayed: true });
    expect(await jobs(client, original.id)).toEqual([]);
  }));

  it('excludes the group author and inactive accounts, then rechecks membership at delivery', () => withRollback(async client => {
    const { doctor, peer, input } = await setup(client);
    const left = await createTestUser(client);
    const inactive = await createTestUser(client);
    await client.query('UPDATE users SET active = false WHERE id = $1', [inactive.id]);
    const group = await client.query('INSERT INTO doctor_message_groups (created_by) VALUES ($1) RETURNING id', [doctor.id]);
    const groupId = group.rows[0].id;
    await client.query(
      'INSERT INTO doctor_message_group_participants (group_id, user_id) SELECT $1, unnest($2::uuid[])',
      [groupId, [doctor.id, peer.id, left.id, inactive.id]],
    );
    const message = await sendDoctorMessage({ ...input, groupId });
    expect(await jobs(client, message.id)).toEqual(expected('doctor', peer.id, left.id));
    await client.query('DELETE FROM doctor_message_group_participants WHERE group_id = $1 AND user_id = $2', [groupId, left.id]);
    expect(await runWorker(client, [message.id])).toEqual(['sent', 'sent', 'skipped', 'skipped']);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(peer.id, expect.anything());
    expect(email).toHaveBeenCalledTimes(1);
  }));

  it('routes both directions of patient chat once and rolls back messages and jobs together', () => withRollback(async client => {
    const { doctor, peer, patient, input } = await setup(client);
    // Még egyező címmel se jusson betegnek szánt push a munkatárs eszközére.
    await client.query('UPDATE patients SET email = $1 WHERE id = $2', [peer.email, patient.id]);
    const fromDoctor = { ...input, patientId: patient.id, senderType: 'doctor' as const };
    const fromPatient = {
      ...input, patientId: patient.id, senderType: 'patient' as const,
      senderId: patient.id, senderEmail: 'fixture@example.invalid', recipientDoctorId: doctor.id,
    };
    await client.query('SAVEPOINT before_chat');
    const sent = await sendMessage(fromDoctor);
    const reply = await sendMessage(fromPatient);
    expect(await sendMessage(fromPatient)).toMatchObject({ id: reply.id, replayed: true });
    expect(await jobs(client, sent.id)).toEqual(expected('patient', patient.id));
    expect(await jobs(client, reply.id)).toEqual(expected('patient', doctor.id));
    expect(await runWorker(client, [sent.id, reply.id])).toEqual(['sent', 'sent', 'sent', 'skipped']);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(doctor.id, expect.anything());
    expect(email).toHaveBeenCalledTimes(2);
    await client.query('ROLLBACK TO SAVEPOINT before_chat');
    expect(await jobs(client, sent.id)).toEqual([]);
    expect(await jobs(client, reply.id)).toEqual([]);
    expect((await client.query('SELECT id FROM messages WHERE id = ANY($1::uuid[])', [[sent.id, reply.id]])).rows).toEqual([]);
  }));
});
