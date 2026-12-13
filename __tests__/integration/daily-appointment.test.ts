import { afterEach, expect, it } from 'vitest';
import { getDbPool } from '@/lib/db';
import { GET as getAppointments } from '@/app/api/appointments/route';
import { PATCH as status } from '@/app/api/appointments/[id]/status/route';
import { PATCH as attempt } from '@/app/api/appointments/[id]/attempt-outcome/route';
import { fetchTodaysAppointments } from '@/lib/queries/todays-appointments';
import { authedRequest } from './helpers/auth';
import { createTestPatient, createTestSlot, createTestUser, createTestAppointment, cleanupCreated } from './helpers/factories';

afterEach(cleanupCreated);

it('reads the whole DST day and rejects stale outcomes before changing any prior notes', async () => {
  const pool = getDbPool();
  const user = { ...(await createTestUser()), role: 'fogpótlástanász' as const };
  const patient = await createTestPatient();
  const ids:string[] = [];
  for (const iso of ['2026-03-28T22:59:59Z','2026-03-28T23:00:00Z','2026-03-29T21:59:59Z','2026-03-29T22:00:00Z']) {
    const startTime = new Date(iso);
    const slot = await createTestSlot(undefined, user.id, {startTime});
    const appointment = await createTestAppointment(undefined, {patientId:patient.id,timeSlotId:slot.id,startTime});
    ids.push(appointment.id);
  }
  const visits = (await fetchTodaysAppointments(pool,new Date('2026-03-29T14:00:00Z'))).filter(a => a.patientId === patient.id);
  expect(visits.map(v=>v.id)).toEqual(ids.slice(1,3));
  const {id,rowVersion} = visits[0];
  expect(rowVersion).toBeTruthy();
  const byPatient = async (patientId: string) => {
    const req = await authedRequest('http://test.local/api/appointments?' + new URLSearchParams({patientId, appointmentId:id}), {user});
    const response = await getAppointments(req);
    return (await response.json()).appointments;
  };
  expect(await byPatient(patient.id)).toMatchObject([{id,patientId:patient.id}]);
  expect(await byPatient((await createTestPatient()).id)).toEqual([]);
  await pool.query("UPDATE appointments SET completion_notes='Időközben mentett leírás' WHERE id=$1",[id]);
  const req = await authedRequest('http://test.local/api/appointments/' + id + '/status', {
    user, method:'PATCH', body:{appointmentStatus:'no_show',completionNotes:null,expectedVersion:rowVersion}
  });
  expect((await status(req,{params:{id}})).status).toBe(409);
  const retry = await authedRequest('http://test.local/api/appointments/' + id + '/attempt-outcome', {
    user, method:'PATCH',body:{action:'mark_unsuccessful',reason:'Ismételt próba',expectedVersion:rowVersion}
  });
  expect((await attempt(retry,{params:{id}})).status).toBe(409);
  expect((await pool.query('SELECT appointment_status,completion_notes FROM appointments WHERE id=$1',[id])).rows[0])
    .toMatchObject({appointment_status:null,completion_notes:'Időközben mentett leírás'});
});
