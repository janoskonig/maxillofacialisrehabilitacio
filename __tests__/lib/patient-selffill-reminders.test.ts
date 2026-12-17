import { describe, expect, it, vi } from 'vitest';
import { sendPatientSelfFillReminders } from '@/lib/patient-selffill-reminders';

const m = vi.hoisted(() => ({ query: vi.fn(), email: vi.fn(), task: vi.fn(), push: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: m.query }) }));
vi.mock('@/lib/user-tasks', () => ({ insertUserTask: m.task }));
vi.mock('@/lib/ohip14-patient-tasks', () => ({
  resolveTaskCreator: async () => 'staff',
  resolvePatientPortalUserId: async () => 'portal',
}));
vi.mock('@/lib/push-notifications', () => ({ sendPushNotification: m.push }));
vi.mock('@/lib/email', () => ({ getBaseUrlForEmail: () => 'https://example.test', sendEmail: m.email }));

describe('Episode-specific patient self-fill reminders', () => {
  it('rechecks scope, patient opt-out and requested fields before scheduling tasks and sending notifications', async () => {
    const done = { patientId: 'same', episodeId: 'done', optedOut: false };
    const pending = { patientId: 'same', episodeId: 'pending', optedOut: false };
    const rows = [
      done,
      pending,
      { ...done, episodeId: 'closed' },
      { patientId: 'other', episodeId: 'other', optedOut: true },
    ];
    m.query.mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('UPDATE user_tasks t')) return { rowCount: 1 };
      if (sql.includes('SELECT e.patient_id AS')) return { rows };
      if (sql.includes('FROM episode_clinical_reviews')) {
        if (params[1] === 'closed') return { rows: [] };
        const completed = params[1] === 'done';
        return {
          rows: [
            {
              ...(completed ? done : pending),
              editable: true,
              version: 1,
              suppressed: [],
              answers: { dohanyzasSzam: 'nem', alkoholfogyasztas: completed ? 'soha' : null },
            },
          ],
        };
      }
      if (sql.includes('UPDATE user_tasks')) return { rowCount: params[1] === 'done' ? 1 : 0 };
      if (sql.includes('SELECT p.email')) return { rows: [{ email: 'sample@example.test', nev: 'Teszt' }] };
      return { rows: [] };
    });
    const result = await sendPatientSelfFillReminders();
    expect(result).toMatchObject({
      optedOut: 1,
      patientsWithMissing: 1,
      tasksCreated: 1,
      tasksClosed: 2,
      emailsSent: 1,
      errors: 0,
    });
    expect(m.task).toHaveBeenCalledTimes(1);
    expect(m.task.mock.calls[0][0]).toMatchObject({
      patientId: 'same',
      metadata: { episodeId: 'pending', missingKeys: ['alkohol'] },
    });
    expect(m.email.mock.calls[0][0].html).toContain('?habitsEpisode=pending#health-habits');
    expect(m.push.mock.calls[0][1].data.url).toContain('?habitsEpisode=pending#health-habits');
  });
});
