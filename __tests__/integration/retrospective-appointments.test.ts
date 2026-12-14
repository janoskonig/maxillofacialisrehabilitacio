import { afterEach,describe,expect,it } from 'vitest';
import { GET as history } from '@/app/api/patients/[id]/tooth-history/route';
import { listEpisodeVisits } from '@/lib/episode-visits';
import { getDbPool } from '@/lib/db';
import { recordRetrospectiveAppointment,retrospectiveAppointmentSchema } from '@/lib/retrospective-appointments';
import { GET as listAppointments } from '@/app/api/appointments/route';
import { GET as calendarAppointments } from '@/app/api/appointments/calendar/route';
import { GET, POST } from '@/app/api/patients/[id]/historical-appointments/route';
import { authedRequest } from './helpers/auth';
import { createTestPatient,createTestUser,createTestEpisode,createTestSlot,createTestAppointment,createTestWorkPhase,createTestSlotIntent,cleanupCreated } from './helpers/factories';
const patients:string[]=[];
afterEach(async()=>{
  const db=getDbPool();
  const slots=await db.query('SELECT time_slot_id AS id FROM appointments WHERE patient_id=ANY($1::uuid[])',[patients]);
  await db.query(`DELETE FROM scheduling_events WHERE entity_id IN (
    SELECT id FROM appointments WHERE patient_id=ANY($1::uuid[])
    UNION ALL SELECT id FROM patient_episodes WHERE patient_id=ANY($1::uuid[]))`,[patients]);
  await db.query('DELETE FROM appointments WHERE patient_id=ANY($1::uuid[])',[patients]);
  if(slots.rows.length)await db.query('DELETE FROM available_time_slots WHERE id=ANY($1::uuid[])',[slots.rows.map(r=>r.id)]);
  patients.length=0;await cleanupCreated();
});
async function setup(status:'open'|'closed'='closed'){
  const doctor=await createTestUser(),patient=await createTestPatient();patients.push(patient.id);
  const episode=await createTestEpisode(undefined,patient.id,{status});
  const user={...doctor,role:'fogpótlástanász' as const};
  const input=(overrides:Record<string,unknown>={})=>retrospectiveAppointmentSchema.parse({requestKey:crypto.randomUUID(),occurredOn:'2026-09-10',precision:'day',source:'Korabeli papírkarton',clinicianId:doctor.id,episodeId:episode.id,appointmentType:'munkafazis',...overrides});
  const record=(c:ReturnType<typeof input>)=>recordRetrospectiveAppointment(patient.id,{userId:doctor.id,email:doctor.email},c);
  return {doctor,user,patient,episode,input,record};
}
describe('retrospective appointments',()=>{
  it('creates an attended past appointment without pre-existing availability and exposes it in patient list and calendar',async()=>{
    const s=await setup(),input=s.input(),saved=await s.record(input);
    const r=await getDbPool().query(`SELECT a.appointment_status,a.is_future,a.episode_id,r.occurred_on::text,r.occurred_at,r.recorded_at,r.source,s.status,s.state
      FROM appointments a JOIN retrospective_appointment_records r ON r.appointment_id=a.id JOIN available_time_slots s ON s.id=a.time_slot_id WHERE a.id=$1`,[saved.appointmentId]);
    expect(r.rows[0]).toMatchObject({appointment_status:'completed',is_future:false,episode_id:s.episode.id,occurred_on:'2026-09-10',occurred_at:null,source:'Korabeli papírkarton',status:'booked',state:'booked'});
    const list=await listAppointments(await authedRequest(`http://localhost/api/appointments?patientId=${s.patient.id}`,{user:s.user}));
    expect((await list.json()).appointments).toContainEqual(expect.objectContaining({id:saved.appointmentId,timePrecision:'day',occurredOn:'2026-09-10',recordedBy:s.doctor.email}));
    for(const occurredOn of ['2026-09-09','2026-09-11'])await s.record(s.input({occurredOn}));
    const calendar=await calendarAppointments(await authedRequest('http://localhost/api/appointments/calendar?startDate=2026-09-10&endDate=2026-09-11',{user:s.user}));
    const body=await calendar.json();expect(body.appointments).toContainEqual(expect.objectContaining({id:saved.appointmentId,timePrecision:'day',occurredOn:'2026-09-10'}));
    expect(body.appointments.filter((a:{patientId:string})=>a.patientId===s.patient.id)).toHaveLength(1);
  });
  it('is idempotent and rejects another creation for the same historical encounter',async()=>{
    const s=await setup(),input=s.input(),first=await s.record(input),retry=await s.record(input);
    expect(retry.appointmentId).toBe(first.appointmentId);
    await expect(s.record(s.input())).rejects.toMatchObject({status:409});
    await expect(s.record({...input,notes:'Different content'})).rejects.toMatchObject({status:409});
    const count=await getDbPool().query('SELECT count(*)::int AS n FROM appointments WHERE patient_id=$1',[s.patient.id]);expect(count.rows[0].n).toBe(1);
  });
  it('retains the exact actual time and allows distinct visits on the same day',async()=>{
    const s=await setup();
    for(const time of ['08:00','11:00'])await s.record(s.input({precision:'exact',occurredAt:`2026-09-10T${time}:00+02:00`}));
    const rows=await getDbPool().query('SELECT occurred_at,time_precision FROM retrospective_appointment_records WHERE patient_id=$1 ORDER BY occurred_at',[s.patient.id]);
    expect(rows.rows.map(r=>new Date(r.occurred_at).toISOString())).toEqual(['2026-09-10T06:00:00.000Z','2026-09-10T09:00:00.000Z']);
  });
  it('links an existing past appointment without making a second appointment or slot',async()=>{
    const s=await setup(),start=new Date('2026-09-10T08:00:00Z');
    const slot=await createTestSlot(undefined,s.doctor.id,{startTime:start});
    const appointment=await createTestAppointment(undefined,{patientId:s.patient.id,episodeId:s.episode.id,timeSlotId:slot.id,startTime:start});
    await getDbPool().query('UPDATE appointments SET dentist_email=$2 WHERE id=$1',[appointment.id,s.doctor.email]);
    await expect(s.record(s.input())).rejects.toMatchObject({status:409});
    const saved=await s.record(s.input({existingAppointmentId:appointment.id}));expect(saved.appointmentId).toBe(appointment.id);
    const rows=await getDbPool().query('SELECT id,appointment_status FROM appointments WHERE patient_id=$1',[s.patient.id]);
    expect(rows.rows).toEqual([{id:appointment.id,appointment_status:'completed'}]);
  });
  it('rejects future dates, cross-patient episodes and cancelled appointments',async()=>{
    const s=await setup();
    await expect(s.record(s.input({occurredOn:'2099-01-01'}))).rejects.toMatchObject({status:400});
    const other=await createTestPatient();patients.push(other.id);const ep=await createTestEpisode(undefined,other.id);
    await expect(s.record(s.input({episodeId:ep.id}))).rejects.toMatchObject({status:400});
    const slot=await createTestSlot(undefined,s.doctor.id,{startTime:new Date('2026-09-10T08:00:00Z')});
    const a=await createTestAppointment(undefined,{patientId:s.patient.id,episodeId:s.episode.id,timeSlotId:slot.id,startTime:new Date('2026-09-10T08:00:00Z'),appointmentStatus:'cancelled_by_patient'});
    await expect(s.record(s.input({existingAppointmentId:a.id}))).rejects.toMatchObject({status:409});
  });
  it('enforces clinical staff roles on the new endpoint',async()=>{
    const s=await setup(),tech=await createTestUser(undefined,{role:'technikus'});
    const response=await POST(await authedRequest(`http://localhost/api/patients/${s.patient.id}/historical-appointments`,{user:{...tech,role:'technikus'},method:'POST',body:s.input()}),{params:{id:s.patient.id}});
    expect(response.status).toBe(403);
  });
});

async function setupVisit() {
  const s = await setup('open');
  const db = getDbPool();
  const episodeId = s.episode.id;
  const { rows: [visit] } = await db.query(
    'INSERT INTO episode_visits(episode_id,seq) VALUES ($1,1) RETURNING id', [episodeId],
  );
  const phase = await createTestWorkPhase(undefined, episodeId, { seq: 1, pathwayOrderIndex: 7 });
  await db.query('UPDATE episode_work_phases SET visit_id=$1 WHERE id=$2', [visit.id, phase.id]);
  const values = {
    workPhaseId: phase.id, visitId: visit.id, source: 'Szóbeli egyeztetés',
    appointmentStatus: 'completed', notes: 'A lenyomat elkészült.',
  };
  const make = (overrides: Record<string,unknown> = {}) => s.input({ ...values, ...overrides });
  const url = 'http://localhost/api/patients/' + s.patient.id + '/historical-appointments';
  const options = async () => {
    const response = await GET(await authedRequest(url, { user:s.user }), { params: { id:s.patient.id } });
    expect(response.status).toBe(200);
    return response.json();
  };
  async function book(startTime: Date, attached = true) {
    const slot = await createTestSlot(undefined,s.doctor.id,{ startTime,state:'booked',status:'booked' });
    const intent = attached ? await createTestSlotIntent(undefined,episodeId,{ state:'converted',workPhaseId:phase.id,stepSeq:7 }) : null;
    const a = await createTestAppointment(undefined,{
      patientId:s.patient.id, timeSlotId:slot.id, startTime, episodeId,
      ...(attached && { workPhaseId:phase.id, stepCode:phase.work_phase_code, stepSeq:7, slotIntentId:intent?.id }),
    });
    if (attached) {
      await db.query("UPDATE episode_work_phases SET status='scheduled', appointment_id=$1 WHERE id=$2",[a.id,phase.id]);
      await db.query('UPDATE episode_visits SET appointment_id=$1 WHERE id=$2',[a.id,visit.id]);
    }
    const { rows:[row] } = await db.query('SELECT xmin::text AS version FROM appointments WHERE id=$1',[a.id]);
    return { existingAppointmentId:a.id, expectedVersion:row.version };
  }
  return { ...s, db, visit, phase, make, options, book, url };
}

const failed = { appointmentStatus:'unsuccessful', reason:'A lenyomat sérült.', notes:'' };
const september = new Date('2026-09-10T09:00:00+02:00');

describe('Retrospective planner outcomes', () => {
  it('disallows bypassing a phase outcome using the general chart form, including reverse-only links', async () => {
    const s = await setupVisit();
    const { existingAppointmentId:id } = await s.book(september,false);
    const legacy = () => s.record(s.input({ existingAppointmentId:id }));
    await s.db.query('UPDATE episode_visits SET appointment_id=$1 WHERE id=$2',[id,s.visit.id]);
    await expect(legacy()).rejects.toMatchObject({ status:409 });
    await s.db.query('UPDATE episode_visits SET appointment_id=NULL WHERE id=$1',[s.visit.id]);
    await s.db.query('UPDATE episode_work_phases SET appointment_id=$1 WHERE id=$2',[id,s.phase.id]);
    await expect(legacy()).rejects.toMatchObject({ status:409 });
    await s.db.query('UPDATE episode_work_phases SET appointment_id=NULL WHERE id=$1',[s.phase.id]);
    await s.db.query('UPDATE appointments SET step_code=$1, step_seq=7 WHERE id=$2',[s.phase.work_phase_code,id]);
    await expect(legacy()).rejects.toMatchObject({ status:409 });
    expect((await s.options()).appointments[0].workPhaseId).toBe(s.phase.id);
    await s.db.query('UPDATE appointments SET work_phase_id=$1 WHERE id=$2',[s.phase.id,id]);
    await expect(legacy()).rejects.toMatchObject({ status:409 });
    const { appointments:[row] } = await s.options();
    expect(row).toMatchObject({ id, status:null, documented:false });
  });

  it.each([null, '2026-09-11T12:00:00Z'])('uses the slot for duplicates, dates and completion when the copied start is %s', async copied => {
    const s = await setupVisit();
    const { existingAppointmentId:id } = await s.book(september,false);
    await s.db.query('UPDATE appointments SET start_time=$2 WHERE id=$1',[id,copied]);
    const { appointments:[row] } = await s.options();
    expect(row).toMatchObject({ id, day:'2026-09-10', startTime:september.toISOString() });
    const when = { precision:'exact',occurredAt:september.toISOString() };
    await expect(s.record(s.make(when))).rejects.toMatchObject({ status:409 });
    await s.record(s.make({ ...when,existingAppointmentId:id,expectedVersion:row.rowVersion }));
    const { rows:[phase] } = await s.db.query('SELECT completed_at FROM episode_work_phases WHERE id=$1',[s.phase.id]);
    expect(phase.completed_at).toEqual(september);
  });

  it('rolls back the new slot and outcome if the audit cannot be saved, then serializes a simultaneous retry', async () => {
    const s = await setupVisit();
    const command = s.make();
    await expect(recordRetrospectiveAppointment(s.patient.id,{ userId:crypto.randomUUID(),email:s.doctor.email },command))
      .rejects.toMatchObject({ code:'23503' });
    expect((await s.db.query('SELECT id FROM available_time_slots WHERE user_id=$1',[s.doctor.id])).rows).toHaveLength(0);
    const attempts = await Promise.all([s.record(command),s.record(command)]);
    expect(attempts[0].appointmentId).toBe(attempts[1].appointmentId);
    expect((await s.options()).appointments).toHaveLength(1);
  });

  it('creates a single day-only attendance and closes its exact merged phase group with clinical date and audit', async () => {
    const s = await setupVisit();
    const child = await createTestWorkPhase(undefined,s.episode.id,{ seq:2 });
    const sibling = await createTestWorkPhase(undefined,s.episode.id,{ seq:3 });
    await s.db.query('UPDATE episode_work_phases SET visit_id=$1, merged_into_episode_work_phase_id=$2 WHERE id=$3',[s.visit.id,s.phase.id,child.id]);
    const input = s.make();
    const result = await POST(await authedRequest(s.url,{ user:s.user,method:'POST',body:input }),{ params:{ id:s.patient.id } });
    expect(result.status).toBe(201);
    const { appointmentId } = await result.json();
    expect((await s.record(input)).appointmentId).toBe(appointmentId);
    await expect(s.record(s.make())).rejects.toMatchObject({ status:409 });
    const { rows } = await s.db.query(
      `SELECT id, status, appointment_id, completed_at FROM episode_work_phases WHERE episode_id=$1 ORDER BY seq`, [s.episode.id],
    );
    const instant = new Date('2026-09-09T22:00:00Z');
    expect(rows).toEqual([
      { id:s.phase.id,status:'completed',appointment_id:appointmentId,completed_at:instant },
      { id:child.id,status:'completed',appointment_id:null,completed_at:instant },
      { id:sibling.id,status:'pending',appointment_id:null,completed_at:null },
    ]);
    const audit = await s.db.query(
      `SELECT a.id,a.work_phase_id,a.step_seq,a.step_code,r.time_precision,r.occurred_at,r.recorded_by,e.new_status,e.created_by
       FROM appointments a JOIN retrospective_appointment_records r ON a.id=r.appointment_id
       JOIN appointment_status_events e ON a.id=e.appointment_id JOIN episode_visits v ON v.appointment_id=a.id WHERE v.id=$1`,
      [s.visit.id],
    );
    expect(audit.rows).toEqual([{ id:appointmentId,work_phase_id:s.phase.id,step_seq:7,step_code:s.phase.work_phase_code,
      time_precision:'day',occurred_at:null,recorded_by:s.doctor.id,new_status:'completed',created_by:s.doctor.email }]);
    expect((await s.db.query('SELECT * FROM episode_work_phase_audit WHERE episode_id=$1',[s.episode.id])).rows).toHaveLength(2);
    expect((await s.db.query('SELECT * FROM staff_appointment_notifications WHERE appointment_id=$1',[appointmentId])).rows).toHaveLength(0);
  });

  it('documents a past booking with one transaction, releases an unsuccessful step, and records the next trial', async () => {
    const s = await setupVisit();
    const existing = await s.book(september);
    const before = await s.options();
    expect(before.appointments).toContainEqual(expect.objectContaining({
      id:existing.existingAppointmentId, rowVersion:existing.expectedVersion, status:null, day:'2026-09-10',
      startTime:september.toISOString(), workPhaseId:s.phase.id, visitId:s.visit.id, clinicianId:s.doctor.id, documented:false,
    }));
    const first = await s.record(s.make({ ...existing, ...failed, precision:'exact', occurredAt:september.toISOString() }));
    expect(first).toEqual({ appointmentId:existing.existingAppointmentId,reused:true });
    const booking = await s.db.query(
      `SELECT a.attempt_failed_by, a.attempt_failed_at, a.slot_intent_id, i.state, p.status, p.appointment_id, v.appointment_id AS owner
       FROM appointments a JOIN episode_work_phases p ON p.id=a.work_phase_id JOIN episode_visits v ON v.id=p.visit_id
       JOIN slot_intents i ON i.work_phase_id=p.id WHERE a.id=$1`,[first.appointmentId],
    );
    expect(booking.rows[0]).toMatchObject({ attempt_failed_by:s.doctor.email, attempt_failed_at:expect.any(Date),
      slot_intent_id:null, state:'expired', status:'pending', appointment_id:null, owner:null });
    const later = await s.record(s.make({ occurredOn:'2026-09-11' }));
    expect((await s.options()).appointments).toEqual([
      expect.objectContaining({ id:later.appointmentId,status:'completed',attemptNumber:2,documented:true }),
      expect.objectContaining({ id:first.appointmentId,status:'unsuccessful',attemptNumber:1,unsuccessfulReason:failed.reason,documented:true }),
    ]);
  });

  it('shows the dated failed and successful attempts on the same tooth with no invented time', async () => {
    const s = await setupVisit();
    await s.db.query("INSERT INTO episode_work_phase_teeth VALUES ($1,'24')", [s.phase.id]);
    const existing = await s.book(september);
    await s.db.query("UPDATE appointments SET start_time='2026-09-11T12:00:00Z' WHERE id=$1", [existing.existingAppointmentId]);
    expect((await listEpisodeVisits(s.db, s.episode.id))[0].appointmentStart).toBe(september.toISOString());
    const [a] = (await s.options()).appointments;
    await s.record(s.make({ ...existing, expectedVersion: a.rowVersion, ...failed, precision: 'exact', occurredAt: a.startTime }));
    await s.record(s.make({ occurredOn: '2026-09-12' }));
    const url = 'http://localhost/api/patients/' + s.patient.id + '/tooth-history';
    const result = await history(await authedRequest(url, { user:s.user }), { params: { id:s.patient.id } });
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    const { patientId, events, missing } = await result.json();
    expect(patientId).toBe(s.patient.id);
    expect(missing).toEqual([]);
    const visits = events.filter((e: { kind:string }) => e.kind === 'visit');
    expect(visits).toEqual([
      expect.objectContaining({ day: '2026-09-12', teeth:[24], note:s.make().notes }),
      expect.objectContaining({ day: '2026-09-10', at:september.toISOString(), teeth:[24], note:failed.reason }),
    ]);
    expect(visits[0].at).toBeUndefined();
    const tech = await createTestUser(undefined, { role:'technikus' });
    const denied = await history(await authedRequest(url, { user:{ ...tech, role:'technikus' } }), { params:{ id:s.patient.id } });
    expect(denied.status).toBe(403);
  });

  it('associates an unassigned past appointment and rejects stale versions or an already recorded result', async () => {
    const s = await setupVisit();
    const existing = await s.book(september,false);
    await expect(s.record(s.make({ ...existing,expectedVersion:'0' }))).rejects.toMatchObject({ status:409,code:'APPOINTMENT_CONFLICT' });
    const saved = await s.record(s.make({ ...existing,precision:'exact',occurredAt:september.toISOString() }));
    const { appointments:[appointment] } = await s.options();
    expect(appointment).toMatchObject({ id:saved.appointmentId,workPhaseId:s.phase.id,visitId:s.visit.id,completionNotes:s.make().notes });
    await expect(s.record(s.input({ existingAppointmentId:saved.appointmentId }))).rejects.toMatchObject({ status:409 });
    const { rows:[phase] } = await s.db.query('SELECT completed_at FROM episode_work_phases WHERE id=$1',[s.phase.id]);
    expect(phase.completed_at).toEqual(september);
  });

  it('preserves a later reservation unchanged when an earlier failed trial is documented', async () => {
    const s = await setupVisit();
    const future = await s.book(new Date(Date.now()+7*86400000));
    await expect(s.record(s.make())).rejects.toMatchObject({ status:409 });
    await expect(s.record(s.make({ ...future,...failed }))).rejects.toMatchObject({ status:409 });
    const past = await s.record(s.make(failed));
    const { rows } = await s.db.query(
      `SELECT a.xmin::text AS version, a.appointment_status, v.appointment_id AS owner, p.appointment_id, p.status, i.state
       FROM appointments a JOIN episode_work_phases p ON p.id=a.work_phase_id JOIN episode_visits v ON v.id=p.visit_id
       JOIN slot_intents i ON i.id=a.slot_intent_id WHERE a.id=$1`,[future.existingAppointmentId],
    );
    expect(rows).toEqual([{ version:future.expectedVersion,appointment_status:null,owner:future.existingAppointmentId,
      appointment_id:future.existingAppointmentId,status:'scheduled',state:'converted' }]);
    expect((await s.options()).appointments).toEqual([expect.objectContaining({ id:past.appointmentId,status:'unsuccessful',unsuccessfulReason:failed.reason })]);
  });

  it('rejects invalid results, unrelated phases, ambiguous visit members and cross-patient references before creating slots', async () => {
    const s = await setupVisit();
    for (const invalid of [{ notes:' ' },{ ...failed,reason:' ' },{ ...failed,reason:'abcd' },{ visitId:undefined },{ episodeId:null }]) {
      expect(() => s.make(invalid)).toThrow();
    }
    const other = await setupVisit();
    await expect(s.record(s.make({ workPhaseId:other.phase.id }))).rejects.toMatchObject({ status:409 });
    await expect(s.record(s.make({ visitId:other.visit.id }))).rejects.toMatchObject({ status:409 });
    await expect(s.record(s.make(await other.book(september,false)))).rejects.toMatchObject({ status:404 });
    const sibling = await createTestWorkPhase(undefined,s.episode.id,{ seq:2 });
    await s.db.query('UPDATE episode_work_phases SET visit_id=$1 WHERE id=$2',[s.visit.id,sibling.id]);
    await expect(s.record(s.make())).rejects.toMatchObject({ status:409 });
    expect((await s.db.query('SELECT id FROM available_time_slots WHERE user_id=$1',[s.doctor.id])).rows).toHaveLength(0);
  });
});
