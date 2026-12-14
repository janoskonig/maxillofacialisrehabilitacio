import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getHistory } from '@/app/api/messages/route';
import { PUT as putPatientSingle } from '@/app/api/messages/[id]/read/route';
import { PUT as putDoctorSingle } from '@/app/api/doctor-messages/[id]/read/route';
import { PUT as putPatientRead } from '@/app/api/messages/read/route';
import { PUT as putDoctorRead } from '@/app/api/doctor-messages/read/route';
import { getPatientMessages } from '@/lib/communication';
import { getDoctorMessages, getGroupMessages } from '@/lib/doctor-communication';
import type { HistoryPage } from '@/lib/messaging/history-page';
import { readDoctorRows, readPatientRows } from '@/lib/messaging/read-receipts';
import { emitDoctorMessageRead, emitDoctorMessageReadDirect, emitMessageRead } from '@/lib/socket-server';
import { authedRequest, type TestAuthUser } from './helpers/auth';
import { testPool } from './helpers/db';
import { cleanupCreated, createTestPatient, createTestUser } from './helpers/factories';

let portalId: string | null;
vi.mock('@/lib/patient-portal-server', () => ({
  verifyPatientPortalSession: async () => portalId,
  getPatientPortalSessionInfo: async () => portalId ? { patientId: portalId } : null,
}));
vi.mock('@/lib/socket-server', () => ({
  emitDoctorMessageRead: vi.fn(),
  emitDoctorMessageReadDirect: vi.fn(),
  emitMessageRead: vi.fn(),
  emitMessageDeliveryStatusBatch: vi.fn(),
}));

let doctor: TestAuthUser;
let peer: TestAuthUser;
let outsider: TestAuthUser;
let patient: string;
const groups: string[] = [];
const doctorRows: string[] = [];
const patientRows: string[] = [];

async function user(): Promise<TestAuthUser> {
  const role = 'fogpótlástanász';
  return { ...await createTestUser(undefined, { role, doktorNeve: 'Chat ' + randomUUID() }), role };
}

beforeEach(async () => {
  vi.clearAllMocks();
  portalId = null;
  doctor = await user();
  peer = await user();
  outsider = await user();
  patient = (await createTestPatient()).id;
  await testPool().query('UPDATE patients SET kezeleoorvos_user_id = $1 WHERE id = $2', [doctor.id, patient]);
});

afterEach(async () => {
  // The group reader uses its own transaction. Only clean up this test's inserts.
  const db = testPool();
  await db.query('DELETE FROM doctor_messages WHERE id = ANY($1::uuid[])', [doctorRows.splice(0)]);
  await db.query('DELETE FROM messages WHERE id = ANY($1::uuid[])', [patientRows.splice(0)]);
  await db.query('DELETE FROM doctor_message_groups WHERE id = ANY($1::uuid[])', [groups.splice(0)]);
  await cleanupCreated();
});

async function createGroup(...members: TestAuthUser[]): Promise<string> {
  const db = testPool();
  const { rows } = await db.query('INSERT INTO doctor_message_groups (created_by) VALUES ($1) RETURNING id', [members[0].id]);
  const id = rows[0].id;
  groups.push(id);
  await db.query(
    'INSERT INTO doctor_message_group_participants (group_id, user_id) SELECT $1, unnest($2::uuid[])',
    [id, members.map(m => m.id)],
  );
  return id;
}

async function staffMessages(sender: TestAuthUser, target: { recipientId: string } | { groupId: string }, count = 1) {
  const { rows } = await testPool().query(
    `INSERT INTO doctor_messages (sender_id, sender_email, recipient_id, group_id, message, created_at, client_message_id)
       SELECT $1, $2, $3, $4, 'test ' || n, '2026-01-02 12:00:00.123456+00', gen_random_uuid()::text
         FROM generate_series(1, $5::int) n RETURNING id`,
    [sender.id, sender.email, 'recipientId' in target ? target.recipientId : null, 'groupId' in target ? target.groupId : null, count],
  );
  const ids = rows.map((r): string => r.id).sort();
  doctorRows.push(...ids);
  return ids;
}

async function patientMessages(patientId: string, doctorId: string | null, from: 'patient' | 'doctor', count = 1) {
  const { rows } = await testPool().query(
    `INSERT INTO messages (patient_id, sender_type, sender_id, sender_email, recipient_doctor_id, message, created_at, client_message_id)
       SELECT $1, $2, $3, 'chat@example.test', $4, 'test ' || n, '2026-01-02 12:00:00.123456+00', gen_random_uuid()::text
         FROM generate_series(1, $5::int) n RETURNING id`,
    [patientId, from, from === 'patient' ? patientId : doctorId, from === 'patient' ? doctorId : null, count],
  );
  const ids = rows.map((r): string => r.id).sort();
  patientRows.push(...ids);
  return ids;
}

describe('chat history', () => {
  it.each(['direct', 'group', 'patient'] as const)('paginates tied timestamps and scopes %s cursors', async channel => {
    const groupId = await createGroup(doctor, peer);
    const ids = channel === 'patient'
      ? await patientMessages(patient, doctor.id, 'patient', 57)
      : await staffMessages(peer, channel === 'group' ? { groupId } : { recipientId: doctor.id }, 57);
    const [foreign] = channel === 'patient'
      ? await patientMessages(patient, peer.id, 'patient')
      : await staffMessages(outsider, { recipientId: doctor.id });

    async function check(mode: HistoryPage['mode'], cursor: string | undefined, expected: string[], hasMore: boolean) {
      const page: HistoryPage = { mode, cursor, hasMore: false };
      const rows = channel === 'patient'
        ? await getPatientMessages(patient, { doctorId: doctor.id, page })
        : channel === 'direct'
          ? await getDoctorMessages(doctor.id, { recipientId: peer.id, page })
          : await getGroupMessages(groupId, doctor.id, { page });
      expect(rows.map(r => r.id)).toEqual(channel === 'patient' ? [...expected].reverse() : expected);
      expect(page.hasMore).toBe(hasMore);
      expect(rows.every(r => !r.clientMessageId)).toBe(true);
    }

    await check('latest', undefined, ids.slice(7), true);
    await check('before', ids[7], ids.slice(0, 7), false);
    await check('around', ids[3], ids.slice(0, 4), false);
    await check('after', ids[3], ids.slice(4, 54), true);
    await check('after', ids[53], ids.slice(54), false);
    for (const mode of ['around', 'before', 'after'] as const) await check(mode, foreign, [], false);

    const sent = channel === 'patient'
      ? await getPatientMessages(patient, { doctorId: doctor.id, isPatientPortal: true })
      : channel === 'direct'
        ? await getDoctorMessages(peer.id, { recipientId: doctor.id })
        : await getGroupMessages(groupId, peer.id);
    expect(sent).toHaveLength(57);
    expect(sent.every(r => r.clientMessageId)).toBe(true);
  });

  it('distinguishes simultaneous staff and portal sessions, including legacy unaddressed messages', async () => {
    const [legacy] = await patientMessages(patient, null, 'patient');
    const [toDoctor] = await patientMessages(patient, doctor.id, 'patient');
    const [fromPeer] = await patientMessages(patient, peer.id, 'doctor');
    const url = `http://localhost/api/messages?patientId=${patient}&doctorId=${peer.id}`;

    expect((await getHistory(new NextRequest(url))).status).toBe(401);
    expect((await getHistory(await authedRequest(url, { user: outsider }))).status).toBe(403);
    portalId = patient;
    const request = await authedRequest(url, { user: doctor });
    request.headers.set('X-Chat-Page', 'latest');
    request.headers.set('X-Chat-Portal', '0');
    const staff = await getHistory(request);
    expect(staff.status).toBe(200);
    expect((await staff.json()).messages.map((m: { id: string }) => m.id).sort()).toEqual([legacy, toDoctor].sort());
    request.headers.set('X-Chat-Portal', '1');
    const portal = await getHistory(request);
    expect(portal.status).toBe(200);
    expect((await portal.json()).messages).toEqual([expect.objectContaining({ id: fromPeer })]);
    portalId = randomUUID();
    expect((await getHistory(request)).status).toBe(403);
  });
});

describe('chat read receipts', () => {
  it('updates direct incoming messages only once and ignores other correspondents, groups and outgoing rows', async () => {
    const [incoming] = await staffMessages(peer, { recipientId: doctor.id });
    await staffMessages(doctor, { recipientId: peer.id });
    await staffMessages(outsider, { recipientId: doctor.id });
    await staffMessages(peer, { groupId: await createGroup(doctor, peer) });
    const batch = [...doctorRows, incoming];
    expect(await readDoctorRows(doctor.id, batch, peer.id, false)).toEqual([incoming]);
    expect(await readDoctorRows(doctor.id, batch, peer.id, false)).toEqual([]);
    expect(emitDoctorMessageReadDirect).toHaveBeenCalledTimes(1);
    expect(emitDoctorMessageReadDirect).toHaveBeenCalledWith({ senderUserId: peer.id, recipientUserId: doctor.id, messageId: incoming });
    const { rows } = await testPool().query('SELECT id FROM doctor_messages WHERE id = ANY($1::uuid[]) AND read_at IS NOT NULL', [batch]);
    expect(rows).toEqual([{ id: incoming }]);
  });

  it('isolates group membership and applies all-read only after every recipient reads all 20 messages', async () => {
    const member = await user();
    const groupId = await createGroup(doctor, peer, member);
    const ids = await staffMessages(peer, { groupId }, 20);
    const [own] = await staffMessages(doctor, { groupId });
    const [other] = await staffMessages(peer, { groupId: await createGroup(doctor, peer) });
    const batch = [...ids, ids[0], own, other];
    await expect(getGroupMessages(groupId, outsider.id)).rejects.toThrow(/jogosultság/);
    expect(await readDoctorRows(outsider.id, batch, groupId, true)).toEqual([]);
    expect((await readDoctorRows(doctor.id, batch, groupId, true)).sort()).toEqual(ids);
    expect(await readDoctorRows(doctor.id, batch, groupId, true)).toEqual([]);
    expect(emitDoctorMessageRead).toHaveBeenCalledTimes(20);
    const first = await getGroupMessages(groupId, peer.id);
    expect(first).toHaveLength(21);
    for (const row of first) {
      expect(row.deliveryStatus).not.toBe('read');
      expect(row.readBy).toEqual(row.id === own ? [] : [expect.objectContaining({ userId: doctor.id })]);
    }
    expect((await readDoctorRows(member.id, ids, groupId, true)).sort()).toEqual(ids);
    const final = await getGroupMessages(groupId, peer.id);
    expect(final.filter(r => r.deliveryStatus === 'read').map(r => r.id)).toEqual(ids);
    expect(final.filter(r => r.id !== own).every(r => r.readBy?.length === 2)).toBe(true);
    expect(emitDoctorMessageRead).toHaveBeenCalledTimes(40);
  });

  it('serializes competing final group readers even for opposite batch orders', async () => {
    const groupId = await createGroup(doctor, peer, outsider);
    const ids = await staffMessages(peer, { groupId }, 20);
    const reads = await Promise.all([
      readDoctorRows(doctor.id, ids, groupId, true),
      readDoctorRows(outsider.id, [...ids].reverse(), groupId, true),
    ]);
    for (const changed of reads) expect(changed.sort()).toEqual(ids);
    const result = await getGroupMessages(groupId, peer.id);
    expect(result).toHaveLength(20);
    expect(result.every(row => row.readBy?.length === 2 && row.deliveryStatus === 'read')).toBe(true);
  });

  it('honors treatment history, patient, direction, staff role and selected portal doctor', async () => {
    const other = (await createTestPatient()).id;
    const [unmanaged] = await patientMessages(other, doctor.id, 'patient');
    const [legacy] = await patientMessages(patient, null, 'patient');
    const [toDoctor] = await patientMessages(patient, doctor.id, 'patient');
    const [toPeer] = await patientMessages(patient, peer.id, 'patient');
    const [fromDoctor] = await patientMessages(patient, doctor.id, 'doctor');
    const [fromPeer] = await patientMessages(patient, peer.id, 'doctor');
    const auth = { userId: doctor.id, role: doctor.role, email: doctor.email };
    const batch = [...patientRows, toDoctor, fromDoctor];
    expect(await readPatientRows(auth, other, batch)).toEqual([]);
    expect((await readPatientRows(auth, patient, batch)).sort()).toEqual([legacy, toDoctor].sort());
    expect(await readPatientRows(auth, patient, batch)).toEqual([]);
    expect(await readPatientRows(null, patient, batch, doctor.id)).toEqual([fromDoctor]);
    expect(await readPatientRows(null, patient, batch, doctor.id)).toEqual([]);
    expect(await readPatientRows({ ...auth, role: 'admin' }, patient, batch)).toEqual([toPeer]);
    expect(emitMessageRead).toHaveBeenCalledTimes(4);
    const { rows } = await testPool().query('SELECT id FROM messages WHERE id = ANY($1::uuid[]) AND read_at IS NULL ORDER BY id', [batch]);
    expect(rows.map(r => r.id)).toEqual([unmanaged, fromPeer].sort());
  });

  it('checks the selected peer even when the new client marks just one message', async () => {
    const [incoming] = await patientMessages(patient, doctor.id, 'doctor');
    const [direct] = await staffMessages(peer, { recipientId: doctor.id });
    portalId = patient;
    for (const match of [false, true, true]) {
      const staff = await authedRequest('http://localhost/api/doctor-messages/' + direct + '/read', {
        user: doctor, method: 'PUT', body: { recipientId: match ? peer.id : outsider.id },
      });
      staff.headers.set('X-Chat-Portal', '0');
      const portal = new NextRequest('http://localhost/api/messages/' + incoming + '/read', {
        method: 'PUT', headers: { 'X-Chat-Portal': '1' },
        body: JSON.stringify({ patientId: patient, doctorId: match ? doctor.id : peer.id }),
      });
      const firstRead = match && !vi.mocked(emitDoctorMessageReadDirect).mock.calls.length;
      const doctorResponse = await putDoctorSingle(staff, { params: { id: direct } });
      const patientResponse = await putPatientSingle(portal, { params: { id: incoming } });
      expect((await doctorResponse.json()).ids).toEqual(firstRead ? [direct] : []);
      expect((await patientResponse.json()).ids).toEqual(firstRead ? [incoming] : []);
    }
    expect(emitDoctorMessageReadDirect).toHaveBeenCalledOnce();
    expect(emitMessageRead).toHaveBeenCalledOnce();
  });

  it('rejects unauthenticated, mismatched and oversized read requests before updating rows', async () => {
    const [incoming] = await patientMessages(patient, doctor.id, 'doctor');
    const url = 'http://localhost/api/messages/read';
    const body = { patientId: patient, doctorId: doctor.id, ids: [incoming, incoming] };
    const request = () => new NextRequest(url, { method: 'PUT', body: JSON.stringify(body) });
    expect((await putPatientRead(request())).status).toBe(401);
    expect((await putDoctorRead(new NextRequest('http://localhost/api/doctor-messages/read', { method: 'PUT' }))).status).toBe(401);
    portalId = randomUUID();
    expect((await putPatientRead(request())).status).toBe(403);
    portalId = patient;
    const oversized = new NextRequest(url, { method: 'PUT', body: JSON.stringify({ ...body, ids: Array(101).fill(incoming) }) });
    expect((await putPatientRead(oversized)).status).toBe(400);
    const valid = await authedRequest(url, { user: doctor, method: 'PUT', body });
    valid.headers.set('X-Chat-Portal', '1');
    expect(await (await putPatientRead(valid)).json()).toEqual({ success: true, ids: [incoming] });
    expect(emitMessageRead).toHaveBeenCalledTimes(1);
  });
});
