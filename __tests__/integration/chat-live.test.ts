import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { SignJWT } from 'jose';
import { io as connect, type Socket } from 'socket.io-client';
import { expect, it, vi } from 'vitest';
import { initSocketIO, emitNewMessage } from '@/lib/socket-server';
import { GET as patientSearch } from '@/app/api/messages/patients/route';
import { cleanupCreated, createTestEpisode, createTestPatient, createTestUser } from './helpers/factories';
import { tokenFor, authedRequest } from './helpers/auth';
import { testPool } from './helpers/db';

it('routes messages and typing only to the selected doctor, portal and eligible admin sessions', async () => {
  const http = createServer();
  const server = initSocketIO(http);
  const clients: Socket[] = [];
  try {
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    const url = 'http://127.0.0.1:' + address.port;
    const db = testPool();
    const doctor = await createTestUser();
    const second = await createTestUser();
    const admin = await createTestUser(undefined, { role: 'admin' });
    const outside = await createTestUser();
    const name = 'Chat ' + randomUUID();
    const { id: patientId } = await createTestPatient(undefined, { nev: name });
    const episode = await createTestEpisode(undefined, patientId);
    await db.query('UPDATE patients SET kezeleoorvos_user_id = $1 WHERE id = $2', [doctor.id, patientId]);
    await db.query('UPDATE patient_episodes SET assigned_provider_id = $1 WHERE id = $2', [second.id, episode.id]);
    const portal = await new SignJWT({ type: 'patient_portal', patientId }).setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('5m').sign(new TextEncoder().encode(process.env.JWT_SECRET || 'change-this-to-a-random-secret-in-production'));
    const open = async (account: typeof doctor, mode: 'patient' | 'doctor' = 'doctor') => {
      const token = await tokenFor({ ...account, role: account.id === admin.id ? 'admin' : 'fogpótlástanász' });
      const socket = connect(url, {
        extraHeaders: { Cookie: 'auth-token=' + token + '; patient_portal_session=' + portal },
        auth: { mode }, transports: ['websocket'], forceNew: true, reconnection: false,
      });
      clients.push(socket);
      const messages = vi.fn();
      const typing = vi.fn();
      socket.on('new-message', messages);
      socket.on('typing', typing);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      return { socket, messages, typing };
    };
    const [active, other, manager, unrelated, patient] = await Promise.all([
      open(doctor), open(second), open(admin), open(outside), open(admin, 'patient'),
    ]);
    other.socket.emit('join-room', { patientId });
    unrelated.socket.emit('join-room', { patientId });
    patient.socket.emit('leave-room', { patientId });
    patient.socket.emit('typing-start', { patientId, recipientId: doctor.id });
    await vi.waitFor(() => expect(active.typing).toHaveBeenCalledOnce());
    other.socket.emit('typing-start', { patientId });
    await vi.waitFor(() => expect(patient.typing).toHaveBeenCalledOnce());
    unrelated.socket.emit('typing-start', { patientId });
    patient.socket.emit('typing-start', { patientId: randomUUID(), recipientId: doctor.id });
    const message = {
      id: randomUUID(), senderType: 'patient' as const, senderId: patientId, recipientDoctorId: doctor.id,
      clientMessageId: randomUUID(), patientId, message: 'Test', createdAt: new Date(), senderEmail: '', readAt: null, subject: null,
    };
    await emitNewMessage(patientId, message);
    await vi.waitFor(() => {
      expect(patient.messages).toHaveBeenCalledOnce();
      expect(manager.messages).toHaveBeenCalledOnce();
      expect(active.messages).toHaveBeenCalledOnce();
    });
    expect(patient.messages.mock.calls[0][0].message.clientMessageId).toBe(message.clientMessageId);
    expect(active.messages.mock.calls[0][0].message.clientMessageId).toBeUndefined();
    expect(other.messages).not.toHaveBeenCalled();
    expect(unrelated.messages).not.toHaveBeenCalled();
    expect(other.typing).not.toHaveBeenCalled();
    expect(active.typing).toHaveBeenCalledOnce();
    expect(patient.typing).toHaveBeenCalledOnce();
    for (const account of [doctor, second, outside]) {
      const request = await authedRequest(url + '/api/messages/patients?q=' + encodeURIComponent(name), {
        user: { ...account, role: 'fogpótlástanász' },
      });
      const result = await (await patientSearch(request)).json();
      expect(result.patients.map((p: { id: string }) => p.id)).toEqual(account === outside ? [] : [patientId]);
    }
  } finally {
    for (const socket of clients) socket.disconnect();
    await server.close();
    await cleanupCreated();
  }
});
