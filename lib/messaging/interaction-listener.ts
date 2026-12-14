import { Client } from 'pg';
import type { Server } from 'socket.io';
import { isValidUUID } from '../validation';

/** LISTEN belongs to a dedicated connection, never to a pooled checkout.
 * Works across the custom server, Next workers and cron processes. Only a
 * refresh signal goes to authenticated clients, never a patient's record. */
export function listenForPatientInteractions(io: Server) {
  let stopped = false;
  let active: Client | undefined;
  let retry: NodeJS.Timeout | undefined;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return () => {};

  function connect() {
    if (stopped || !connectionString) return;
    const client = new Client({
      connectionString,
      connectionTimeoutMillis: 10000,
      keepAlive: true,
      ssl: process.env.NODE_ENV === 'production' || /sslmode=require|render\.com/.test(connectionString)
        ? { rejectUnauthorized: false } : false,
    });
    active = client;
    function reconnect() {
      if (stopped || active !== client) return;
      active = undefined;
      void client.end().catch(() => {});
      retry = setTimeout(connect, 15000);
      retry.unref();
    }
    client.once('error', reconnect);
    client.once('end', reconnect);
    client.on('notification', ({ channel, payload }) => {
      if (channel !== 'patient_interaction_change' || !payload || stopped) return;
      try {
        const { patient, doctor } = JSON.parse(payload);
        if (!isValidUUID(patient) || !isValidUUID(doctor)) return;
        io.to(['patient:' + patient, 'user:' + doctor, 'staff:admin']).emit('patient-interactions-changed');
      } catch {
        // Ignore malformed notifications from unrelated database clients.
      }
    });
    void client.connect().then(() => client.query('LISTEN patient_interaction_change')).catch(reconnect);
  }
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    void active?.end().catch(() => {});
  };
}
