import { Server as SocketIOServer } from 'socket.io';
import { Server as HTTPServer } from 'http';
import { verifySocketAuth, SocketAuthPayload } from './socket-auth';
import { getDbPool } from './db';
import { hasEverTreatedPatient } from './patient-doctor-access';
import type { MessageDeliveryStatusEvent } from './types/messaging';

import type { Message } from './communication';
import type { DoctorMessage } from './doctor-communication';
import { sqlPatientEverTreated } from './messaging/patient-message-scope';

// A Next útvonalak és a tsx szerver külön modulbetöltőt használnak.
const host = globalThis as typeof globalThis & { maxRehabIO?: SocketIOServer };

/**
 * Jelenlét (presence) — CSAK staff (orvos) felhasználókra. userId → aktív
 * kapcsolatok száma (egy user több fülön/eszközön is lehet). A `staff` szobába
 * minden orvos belép connect-kor; a presence-broadcast ide megy, így a betegek
 * (akik sosem lépnek be a `staff` szobába) nem látják az orvosok jelenlétét.
 */
const connectedDoctors = new Map<string, number>();

/**
 * A patient:{id} szoba kizárólag a beteg munkameneteié. A dolgozók
 * felhasználónként kapnak üzeneteket. A csoportszoba olvasási,
 * gépelési és említésfeloldási eseményeket továbbít.
 */
export function initSocketIO(httpServer: HTTPServer): SocketIOServer {
  if (host.maxRehabIO) return host.maxRehabIO;

  const io = host.maxRehabIO = new SocketIOServer(httpServer, {
    cors: {
      origin: process.env.NEXT_PUBLIC_BASE_URL || '*',
      methods: ['GET', 'POST'],
      credentials: true,
    },
    path: '/socket.io',
  });

  httpServer.once('close', () => {
    if (host.maxRehabIO === io) delete host.maxRehabIO;
  });

  // Authentication middleware
  io.use(async (socket, next) => {
    try {
      const cookies: Record<string, string> = {};
      
      // Parse cookies from handshake
      if (socket.handshake.headers.cookie) {
        socket.handshake.headers.cookie.split(';').forEach((cookie) => {
          const parts = cookie.trim().split('=');
          if (parts.length === 2) {
            cookies[parts[0]] = decodeURIComponent(parts[1]);
          }
        });
      }

      const auth = await verifySocketAuth(cookies, socket.handshake.auth?.mode);
      
      if (!auth) {
        return next(new Error('Authentication failed'));
      }

      // Store auth data in socket
      socket.data.auth = auth;
      next();
    } catch (error) {
      console.error('Socket auth middleware error:', error);
      next(new Error('Authentication failed'));
    }
  });

  // Connection handler
  io.on('connection', (socket) => {
    const auth = socket.data.auth as SocketAuthPayload;

    // Auto-join per-user room — 1:1 cél (orvos → orvos new-doctor-message,
    // 1:1 doctor-message-read a feladónak).
    const userRoom = `user:${auth.userId}`;
    if (auth.userType === 'doctor') socket.join(userRoom);

    // Join patient room if applicable (sajat szal)
    if (auth.userType === 'patient' && auth.patientId) {
      const room = `patient:${auth.patientId}`;
      socket.join(room);
    }

    // Presence (staff-only): belépés a `staff` szobába + online broadcast.
    if (auth.userType === 'doctor') {
      if (auth.role === 'admin') socket.join('staff:admin');
      socket.join('staff');
      const prev = connectedDoctors.get(auth.userId) ?? 0;
      connectedDoctors.set(auth.userId, prev + 1);
      if (prev === 0) {
        io?.to('staff').emit('presence-update', { userId: auth.userId, online: true });
      }
    }

    // Presence snapshot kérése (mountkor a kliens hidratálja az online listát).
    socket.on('presence-request', () => {
      if (auth.userType !== 'doctor') return;
      socket.emit('presence-snapshot', { onlineUserIds: Array.from(connectedDoctors.keys()) });
    });

    // Typing relay — efemer, nem perzisztált. A megfelelő szobába továbbítjuk,
    // a feladót kizárva (`socket.to`).
    const relayTyping = async (
      data: { patientId?: string; groupId?: string; recipientId?: string },
      typing: boolean,
    ) => {
      if (!data) return;
      const groupId = typeof data.groupId === 'string' ? data.groupId.replace(/^doctor-group:/, '') : null;
      const payload = { userId: auth.userId, userType: auth.userType, typing, patientId: data.patientId ?? null, groupId };
      try {
        if (groupId && auth.userType === 'doctor' && !data.patientId) {
          const result = await getDbPool().query(
            'SELECT 1 FROM doctor_message_group_participants WHERE group_id = $1 AND user_id = $2',
            [groupId, auth.userId]);
          if (result.rowCount) socket.to('doctor-group:' + groupId).emit('typing', payload);
        } else if (data.patientId && !groupId) {
          if (auth.userType === 'patient') {
            if (auth.patientId !== data.patientId || !data.recipientId) return;
            if (await canReceivePatientMessage(data.recipientId, data.patientId)) {
              socket.to('user:' + data.recipientId).emit('typing', payload);
            }
          } else if (await canReceivePatientMessage(auth.userId, data.patientId)) {
            socket.to('patient:' + data.patientId).emit('typing', payload);
          }
        } else if (data.recipientId && auth.userType === 'doctor' && !data.patientId && !groupId) {
          socket.to('user:' + data.recipientId).emit('typing', payload);
        }
      } catch { /* Érvénytelen beszélgetésre nem küldünk jelzést. */ }
    };
    socket.on('typing-start', data => void relayTyping(data, true));
    socket.on('typing-stop', data => void relayTyping(data, false));

    // Handle join-room event — Slice 0.7 ACL ellenőrzéssel.
    socket.on('join-room', async (data: { patientId?: string; groupId?: string }) => {
      if (data?.patientId) {
        // Doctor: csak ha valaha kezelte ezt a beteget (vagy admin).
        if (auth.userType !== 'doctor') {
          console.warn(`[Socket] join-room patient rejected: ${auth.userType} not allowed`);
          return;
        }
        try {
          const allowed = auth.role === 'admin'
            || (await hasEverTreatedPatient(auth.userId, data.patientId));
          if (!allowed) {
            return;
          }
          const room = `staff-patient:${data.patientId}:${auth.userId}`;
          socket.join(room);
        } catch (err) {
          console.error(`[Socket] join-room patient ACL error:`, err);
        }
      } else if (data?.groupId) {
        // Doctor: csak ha tényleg résztvevő a csoportban.
        if (auth.userType !== 'doctor') return;
        try {
          // A groupId érkezhet bare uuid-ként vagy `doctor-group:<uuid>` prefixszel.
          const rawId = data.groupId.startsWith('doctor-group:')
            ? data.groupId.slice('doctor-group:'.length)
            : data.groupId;
          const pool = getDbPool();
          const result = await pool.query(
            `SELECT 1 FROM doctor_message_group_participants
              WHERE group_id = $1 AND user_id = $2 LIMIT 1`,
            [rawId, auth.userId],
          );
          if (result.rows.length === 0) {
            return;
          }
          const room = `doctor-group:${rawId}`;
          socket.join(room);
        } catch (err) {
          console.error(`[Socket] join-room group ACL error:`, err);
        }
      }
    });

    // Handle leave-room event
    socket.on('leave-room', (data: { patientId?: string; groupId?: string }) => {
      if (data?.patientId) {
        const room = `staff-patient:${data.patientId}:${auth.userId}`;
        socket.leave(room);
      } else if (data?.groupId) {
        if (typeof data.groupId !== 'string') return;
        const room = 'doctor-group:' + data.groupId.replace(/^doctor-group:/, '');
        socket.leave(room);
      }
    });

    // Handle disconnect
    socket.on('disconnect', () => {

      // Presence (staff-only): utolsó kapcsolat bontásakor offline broadcast.
      if (auth.userType === 'doctor') {
        const prev = connectedDoctors.get(auth.userId) ?? 0;
        if (prev <= 1) {
          connectedDoctors.delete(auth.userId);
          io?.to('staff').emit('presence-update', { userId: auth.userId, online: false });
        } else {
          connectedDoctors.set(auth.userId, prev - 1);
        }
      }
    });
  });

  return io;
}

/**
 * Get Socket.io instance
 */
export function getSocketIO(): SocketIOServer | null {
  return host.maxRehabIO ?? null;
}

/**
 * Egy felhasználó összes élő socket-kapcsolatának bontása (pl. fiók
 * inaktiválásakor). A `user:{id}` szobába minden orvos-socket automatikusan
 * belép csatlakozáskor, így ez a szoba lefedi az összes eszközét/fülét.
 * Biztonságos API-route-ból hívni: ha a Socket.io nincs inicializálva
 * (külön processz), csendben nem csinál semmit.
 */
export function disconnectUserSockets(userId: string): void {
  const socketIO = getSocketIO();
  if (!socketIO) return;
  try {
    socketIO.in(`user:${userId}`).disconnectSockets(true);
  } catch (error) {
    console.error('[socket-server] disconnectUserSockets failed:', error);
  }
}

async function canReceivePatientMessage(userId: string, patientId: string) {
  const result = await getDbPool().query(
    `SELECT 1 FROM users viewer CROSS JOIN (SELECT $2::uuid AS patient_id) m
      WHERE viewer.id = $1 AND viewer.active AND (viewer.role = 'admin' OR ${sqlPatientEverTreated('viewer.id')})`,
    [userId, patientId]);
  return !!result.rowCount;
}

// A betegszoba kizárólag a portálé. A dolgozók a GET-tel egyező feltétel
// és az aktuális jogosultság ellenőrzése után saját csatornájukon kapnak adatot.
export async function emitNewMessage(patientId: string, message: Message) {
  const server = getSocketIO();
  if (!server) return;
  const doctor = message.senderType === 'doctor' ? message.senderId : message.recipientDoctorId;
  const { clientMessageId, contextLinks, ...other } = message;
  server.to('patient:' + patientId).emit('new-message', {
    patientId, message: message.senderType === 'patient' ? message : other,
  });
  const result = await getDbPool().query(
    `SELECT viewer.id FROM users viewer CROSS JOIN (SELECT $1::uuid AS patient_id) m
      WHERE viewer.active AND (viewer.role = 'admin' OR
        (($2::uuid IS NULL OR viewer.id = $2) AND ${sqlPatientEverTreated('viewer.id')}))`,
    [patientId, doctor ?? null]);
  for (const { id } of result.rows) {
    server.to('user:' + id).emit('new-message', { patientId, message: id === message.senderId ? message : other });
  }
}

export function emitMessageRead(patientId: string, messageId: string, doctorId?: string | null): void {
  const server = getSocketIO();
  if (!server) return;
  const payload = { messageId, patientId };
  server.to('patient:' + patientId).emit('message-read', payload);
  if (doctorId) server.to('user:' + doctorId).emit('message-read', payload);
}

export function emitDoctorMessageRead(groupId: string, messageId: string, userId: string, userName: string | null): void {
  const socketIO = getSocketIO();
  
  if (!socketIO) {
    return;
  }

  const room = `doctor-group:${groupId}`;
  socketIO.to(room).emit('doctor-message-read', {
    messageId,
    groupId,
    userId,
    userName,
  });

}

// A mentéskor ellenőrzött címzettek a listanézetben is értesülnek.
// A többi résztvevő nem kapja meg a feladó klienskulcsát és saját linkjeit.
export function emitNewDoctorMessage(opts: {
  recipientUserIds: string[];
  groupId: string | null;
  message: DoctorMessage;
}): void {
  const socketIO = getSocketIO();
  if (!socketIO) return;

  const { message } = opts;
  const { clientMessageId, contextLinks, ...other } = message;
  const recipients = Array.from(new Set([...opts.recipientUserIds, message.senderId]));
  for (const id of recipients) {
    socketIO.to('user:' + id).emit('new-doctor-message', {
      groupId: opts.groupId, message: id === message.senderId ? message : other,
    });
  }
}

/**
 * 064 — kétértelmű beteg-említés feloldva egy elküldött üzeneten. Minden
 * résztvevő frissüljön: a most linkelt beteg neve linkké válik, és eltűnik a
 * feloldott „Melyik beteg?” választó.
 *
 *  - csoport: a `doctor-group:{groupId}` szobába,
 *  - 1:1: a feladó ÉS a címzett `user:{id}` szobájába (bárki feloldhatta).
 */
export function emitDoctorMessageMentionResolved(opts: {
  messageId: string;
  groupId: string | null;
  recipientUserIds: string[];
  mentionedPatients: Array<{ id: string; nev: string; taj?: string | null }>;
  unresolvedMentions: unknown;
}): void {
  const socketIO = getSocketIO();
  if (!socketIO) return;

  const { messageId, groupId, recipientUserIds, mentionedPatients, unresolvedMentions } = opts;
  const payload = { messageId, groupId, mentionedPatients, unresolvedMentions };

  if (groupId) {
    const room = `doctor-group:${groupId}`;
    socketIO.to(room).emit('doctor-message-mention-resolved', payload);
    return;
  }

  for (const userId of recipientUserIds) {
    const room = `user:${userId}`;
    socketIO.to(room).emit('doctor-message-mention-resolved', payload);
  }
}

/**
 * Slice 0.7 — orvos üzenet 1:1 olvasott esemény: a feladónak küldjük,
 * hogy az ő UI-jában frissüljön a pipa-status. A group eset továbbra is
 * az `emitDoctorMessageRead`-en megy.
 */
export function emitDoctorMessageReadDirect(opts: {
  senderUserId: string;
  recipientUserId: string;
  messageId: string;
}): void {
  const socketIO = getSocketIO();
  if (!socketIO) return;

  const { senderUserId, recipientUserId, messageId } = opts;
  // Az eredeti feladó kapja a read jelzést.
  const room = `user:${senderUserId}`;
  socketIO.to(room).emit('doctor-message-read', {
    messageId,
    groupId: null,
    userId: recipientUserId,
    userName: null,
  });
}

/**
 * Fázis 2 — kézbesítési állapot változás a küldő felé (`delivered` / `read`).
 * A `room` a küldő socket szobája (`user:{id}` vagy betegnél `patient:{id}`).
 */
export function emitMessageDeliveryStatusBatch(
  items: Array<{ room: string; event: MessageDeliveryStatusEvent }>,
): void {
  const socketIO = getSocketIO();
  if (!socketIO || items.length === 0) return;

  for (const { room, event } of items) {
    socketIO.to(room).emit('message-delivery-status', event);
  }
}
