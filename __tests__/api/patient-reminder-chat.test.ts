// @vitest-environment node
import type { PoolClient } from 'pg';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getTasks } from '@/app/api/patient-portal/tasks/route';
import { GET as getOhip } from '@/app/api/patient-portal/ohip14/route';
import { POST, PUT } from '@/app/api/patient-portal/ohip14/[timepoint]/route';
import { sendOhipReminders } from '@/lib/ohip14-reminders';
import { closePreviousOhipEpisode, completeOhipPatientTask } from '@/lib/ohip14-patient-tasks';
import { ohip14Questions } from '@/lib/ohip14-questions';
import { pendingOhipQuestionnaire } from '@/lib/ohip14-stage';
import { triggerConsentRequest, closeConsentNudgeTasksIfSettled } from '@/lib/consent-reminders';
import { sendPatientSelfFillReminders, closeOpenSelfFillTasks } from '@/lib/patient-selffill-reminders';

const m = vi.hoisted(() => ({
  query: vi.fn(), release: vi.fn(), list: vi.fn(), session: vi.fn(), info: vi.fn(), publish: vi.fn(), close: vi.fn(),
  queue: vi.fn(), email: vi.fn(), push: vi.fn(), report: vi.fn(), log: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  getDbPool: () => ({ query: m.query, connect: async () => ({ query: m.query, release: m.release }) }),
}));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: m.session, getPatientPortalSessionInfo: m.info }));
vi.mock('@/lib/user-tasks', () => ({ listOpenTasksForPatient: m.list, insertUserTask: vi.fn() }));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: m.push }));
vi.mock('@/lib/email', () => ({
  sendOhipReminderEmail: m.email, sendConsentRequestEmail: m.email, sendEmail: m.email,
  getBaseUrlForEmail: () => 'https://test.local',
}));
vi.mock('@/lib/email/admin-notification-queue', () => ({ queueAdminNotification: m.queue }));
vi.mock('@/lib/logger', () => ({ logger: { error: m.log } }));
vi.mock('@/lib/patient-data-completeness', () => ({ getPatientDataCompleteness: m.report }));
vi.mock('@/lib/messaging/patient-interactions', () => ({
  publishPatientInteraction: m.publish, closePatientInteraction: m.close,
}));

const patientId = 'portal-patient';
const episodeId = 'episode-2';
const url = 'https://test.local/api/patient-portal';
const href = '/patient-portal/ohip14?episodeId=episode-2&timepoint=T0';
const task = { id: 'ohip', taskType: 'ohip14', metadata: { episodeId, timepoint: 'T0' } };
const patient = { patient_id: patientId, email: 'test@example.test' };
const current = { episodeId, stageCode: 'STAGE_0', stage: null, deliveryDate: null, useNewModel: true };

function mockState(options: {
  optedOut?: boolean; noEpisode?: boolean; completed?: boolean; count?: number; recent?: boolean; notice?: boolean; research?: string;
} = {}) {
  m.query.mockImplementation(async (sql: string) => {
    if (sql.includes('kerdoiv_emlekezteto_tiltva_at')) return { rows: [{ opted_out: options.optedOut ?? false }] };
    if (sql.includes('information_schema.tables')) return { rows: [{}] };
    if (sql.includes('SELECT id FROM patient_episodes')) return { rows: options.noEpisode ? [] : [{ id: episodeId }] };
    if (sql.includes('SELECT stage_code')) return { rows: [{ stage_code: current.stageCode }] };
    if (sql.includes('INSERT INTO ohip14_responses')) return { rows: [{ id: 'answered' }] };
    if (sql.includes('FROM ohip14_responses')) return { rows: options.completed ? [{ timepoint: 'T0' }] : [] };
    if (sql.includes('FROM ohip_reminder_log')) return { rows: [{ c: options.count ?? 0, recent: options.recent }] };
    if (sql.includes('p.id AS patient_id') || sql.includes('SELECT DISTINCT pe.patient_id')) {
      return { rows: [{ ...patient, opted_out: options.optedOut ?? false }] };
    }
    if (sql.includes('JOIN users u')) return { rows: [{ id: 'staff-with-same-email' }] };
    if (sql.includes('SELECT p.email')) return { rows: [patient] };
    if (sql.includes('SELECT kezeleoorvos_user_id')) return { rows: [{ kezeleoorvos_user_id: 'doctor' }] };
    if (sql.includes('AS notice_acknowledged')) {
      return { rows: [{ notice_acknowledged: options.notice, research_status: options.research }] };
    }
    return { rows: [], rowCount: 0 };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue(patientId);
  m.info.mockResolvedValue({ patientId });
  m.list.mockResolvedValue([]);
  m.publish.mockResolvedValue('new-id');
  m.close.mockResolvedValue(undefined);
  m.queue.mockResolvedValue(undefined);
  mockState();
});

describe('OHIP-14 portal and chat', () => {
  it('only exposes one active task, routing the two profile tasks to the profile', async () => {
    m.list.mockResolvedValue([
      { ...task, id: 'old', metadata: { episodeId: 'old', timepoint: 'T0' } },
      task, task, { id: 'legacy', taskType: 'ohip14', metadata: { timepoint: 'T0' } },
      { id: 'a', taskType: 'manual', metadata: { source: 'consent_nudge' } },
      { id: 'b', taskType: 'missing_data', metadata: { source: 'patient_selffill' } },
      { id: 'c', taskType: 'document_upload', metadata: {} },
    ]);
    const result = await getTasks(new NextRequest(url + '/tasks'));
    const { items } = await result.json();
    expect(items).toMatchObject([
      { id: 'ohip', href }, { id: 'a', href: '/patient-portal/profile' },
      { id: 'b', href: '/patient-portal/profile' }, { id: 'c', href: '/patient-portal/documents' },
    ]);
    expect(m.publish).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      patientId, key: 'ohip:episode-2:T0',
      interaction: expect.objectContaining({ kind: 'ohip', status: 'pending', href, episodeId, timepoint: 'T0' }),
    });
    expect(m.email).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
  });

  it('hides opted-out reminders and profile requests but keeps voluntary answers and consent available', async () => {
    mockState({ optedOut: true });
    m.list.mockResolvedValue([
      task, { id: 'a', taskType: 'manual', metadata: { source: 'consent_nudge' } },
      { id: 'b', taskType: 'missing_data', metadata: { source: 'patient_selffill' } },
    ]);
    const result = await getTasks(new NextRequest(url + '/tasks'));
    expect((await result.json()).items).toMatchObject([{ id: 'a', href: '/patient-portal/profile' }]);
    const ohip = await getOhip(new NextRequest(url + '/ohip14'));
    expect(await ohip.json()).toMatchObject({ remindersEnabled: false, pendingTimepoint: 'T0' });
    expect(await sendOhipReminders()).toMatchObject({ sent: 0, optedOut: 1 });
    expect(await sendPatientSelfFillReminders()).toMatchObject({ emailsSent: 0, optedOut: 1 });
    expect(m.publish).not.toHaveBeenCalled();
    expect(m.email).not.toHaveBeenCalled();
    expect(m.push).not.toHaveBeenCalled();
  });

  it('backfills a virtual task and still serves it if chat delivery fails', async () => {
    m.publish.mockRejectedValue(new Error('chat unavailable'));
    const result = await getTasks(new NextRequest(url + '/tasks'));
    expect((await result.json()).items).toMatchObject([{ kind: 'virtual_ohip', href }]);
    expect(m.log).toHaveBeenCalled();
  });

  it.each([{ noEpisode: true }, { completed: true }])('hides stale tasks for %j', async (options) => {
    mockState(options);
    m.list.mockResolvedValue([task]);
    const tasks = await getTasks(new NextRequest(url + '/tasks'));
    expect((await tasks.json()).items).toEqual([]);
    const ohip = await getOhip(new NextRequest(url + '/ohip14'));
    expect((await ohip.json()).pendingTimepoint).toBeNull();
    expect(m.publish).not.toHaveBeenCalled();
  });

  it('opens the next questionnaire at the exact end of a missed window', () => {
    const deliveryDate = new Date('2026-01-01T10:00:00Z');
    const delivered = { ...current, stageCode: 'STAGE_6', deliveryDate };
    const close = new Date('2026-01-31T10:00:00Z');
    expect(pendingOhipQuestionnaire(delivered, [], deliveryDate)).toEqual({ episodeId, timepoint: 'T1', closesAt: close });
    expect(pendingOhipQuestionnaire(delivered, [], close)?.timepoint).toBe('T2');
    expect(pendingOhipQuestionnaire(delivered, ['T2'], close)).toBeNull();
  });

  it.each([POST, PUT])('refuses a stale episode before any answer is written', async (submit) => {
    const response = await submit(new NextRequest(url + '/ohip14/T0', {
      method: 'POST', body: JSON.stringify({ episodeId: 'old', timepoint: 'T0' }),
    }), { params: { timepoint: 'T0' } });
    expect(response.status).toBe(409);
    expect(m.query).not.toHaveBeenCalledWith(expect.stringContaining('INSERT'), expect.anything());
    expect(m.close).not.toHaveBeenCalled();
  });

  it.each([true, false])('closes only the answered questionnaire (byPatient=%s)', async (byPatient) => {
    m.publish.mockResolvedValue(null);
    await completeOhipPatientTask(patientId, episodeId, 'T2', byPatient);
    expect(m.close).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      patientId, key: 'ohip:episode-2:T2', status: 'completed', byPatient,
    });
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining("metadata->>'episodeId'"), [patientId, episodeId, 'T2']);
  });

  it.each([true, false])('mirrors direct responses without answers or a stale link (impersonated=%s)', async (impersonated) => {
    m.info.mockResolvedValue({ patientId, impersonatedBy: impersonated ? 'staff' : undefined });
    const answers = Object.fromEntries(ohip14Questions.map(q => [`${q.id}_${q.dimension}`, 2]));
    const response = await POST(new NextRequest(url + '/ohip14/T0', {
      method: 'POST', body: JSON.stringify({ ...answers, episodeId, timepoint: 'T0', notes: 'private' }),
    }), { params: { timepoint: 'T0' } });
    expect(response.status).toBe(201);
    if (impersonated) {
      expect(m.publish).not.toHaveBeenCalled();
      expect(m.close).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ byPatient: false }));
    } else {
      expect(m.publish).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        patientId, key: 'ohip:episode-2:T0', byPatient: true,
        interaction: {
          kind: 'ohip', title: 'OHIP-14 kérdőív', status: 'completed', timepoint: 'T0', episodeId,
          description: 'Protetikai fázis előtt',
        },
      });
      expect(m.close).not.toHaveBeenCalled();
    }
  });

  it('closes earlier episode cards on the existing transaction client without attributing completion to a patient', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('information_schema.columns')) return { rows: [{}] };
      if (sql.includes('FROM messages')) return { rows: [{ interaction_key: 'ohip:episode-1:T3' }] };
      return { rows: [], rowCount: 0 };
    });
    const client = { query } as unknown as PoolClient;
    await closePreviousOhipEpisode(client, patientId, episodeId);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('IS DISTINCT FROM $2'), [patientId, episodeId]);
    expect(m.close).toHaveBeenCalledExactlyOnceWith(client, {
      patientId, key: 'ohip:episode-1:T3', status: 'closed',
    });
    expect(m.query).not.toHaveBeenCalled();
  });

  it('uses the same chat key during email cooldown without sending again', async () => {
    mockState({ count: 1, recent: true });
    const result = await sendOhipReminders();
    expect(result).toMatchObject({ skipped: 1, sent: 0, errors: 0 });
    expect(m.publish).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ key: 'ohip:episode-2:T0' }));
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('AND episode_id = $3'), [patientId, 'T0', episodeId]);
    expect(m.query).toHaveBeenCalledWith(expect.stringContaining('FOR UPDATE'), [patientId]);
    expect(m.release).toHaveBeenCalledOnce();
    expect(m.email).not.toHaveBeenCalled();
  });

  it('adds only a dated activity for a real subsequent reminder', async () => {
    mockState({ count: 1 });
    m.publish.mockResolvedValueOnce(null);
    const result = await sendOhipReminders();
    expect(result).toMatchObject({ sent: 1, errors: 0 });
    expect(m.push).not.toHaveBeenCalled();
    expect(m.email.mock.calls[0][5]).toContain(href);
    expect(m.publish).toHaveBeenCalledTimes(2);
    expect(m.publish.mock.calls[1][1]).toMatchObject({
      key: expect.stringMatching(/^reminder:ohip:episode-2:T0:\d{4}-\d{2}-\d{2}$/),
      interaction: { kind: 'activity' },
    });
    expect(m.publish.mock.calls[1][1].interaction).not.toHaveProperty('action');
  });
});

describe('Profile requests', () => {
  it('reveals no declaration choices and completes only after both obligations are settled', async () => {
    await triggerConsentRequest({ id: patientId, email: patient.email, nev: null, nem: null },
      { needsNoticeAck: true, needsResearch: false });
    expect(m.publish.mock.calls[0][1].interaction).toEqual({
      kind: 'consent', title: 'Nyilatkozatok', status: 'pending',
      action: 'profile', actionLabel: 'Nyilatkozatok megnyitása', href: '/patient-portal/profile',
    });
    mockState({ notice: true, research: 'pending' });
    await closeConsentNudgeTasksIfSettled(patientId);
    expect(m.close).not.toHaveBeenCalled();
    mockState({ notice: true, research: 'declined' });
    await closeConsentNudgeTasksIfSettled(patientId, undefined, true);
    expect(m.close).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      patientId, key: 'consent', status: 'completed', byPatient: true,
    });
  });

  it('keeps missing health fields out of chat and closes the card on completion', async () => {
    m.report.mockResolvedValue({ patients: [{
      patientId, patientName: 'Private name', researchMissing: [{ key: 'alkohol', label: 'Sensitive field' }],
    }] });
    await sendPatientSelfFillReminders();
    expect(m.publish.mock.calls[0][1].interaction).toEqual({
      kind: 'self_fill', title: 'Adatpótlás', status: 'pending',
      action: 'profile', actionLabel: 'Adataim kiegészítése', href: '/patient-portal/profile',
    });
    await closeOpenSelfFillTasks(patientId, true);
    expect(m.close).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      patientId, key: 'self_fill', status: 'completed', byPatient: true,
    });
  });
});
