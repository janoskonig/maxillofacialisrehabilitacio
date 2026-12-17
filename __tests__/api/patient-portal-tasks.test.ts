// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/patient-portal/tasks/route';

const m = vi.hoisted(() => ({ query: vi.fn(), session: vi.fn(), tasks: vi.fn(), episode: vi.fn() }));
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query: m.query }) }));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: m.session }));
vi.mock('@/lib/user-tasks', () => ({ listOpenTasksForPatient: m.tasks }));
vi.mock('@/lib/ohip14-stage', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/ohip14-stage')>(),
  listOhipContexts: m.episode,
}));
vi.mock('@/lib/api/route-handler', () => ({ apiHandler: (fn: unknown) => fn }));

const request = () => GET(new NextRequest('https://example.test/api/patient-portal/tasks'));
const reminder = { id: 'ohip', taskType: 'ohip14', metadata: { source: 'ohip14_reminder', timepoint: 'T0' } };
const documentTask = { id: 'doc', taskType: 'document_upload', sourceMessageId: 'message' };

beforeEach(() => {
  vi.resetAllMocks();
  m.session.mockResolvedValue('portal-patient');
  m.query.mockResolvedValue({ rows: [] });
  m.tasks.mockResolvedValue([]);
  m.episode.mockResolvedValue([{ episodeId: 'active', episodeStatus: 'open', stageCode: 'STAGE_2', deliveryDate: null, completed: [] }]);
});

describe('Patient portal task links', () => {
  it('requires a portal session before listing tasks', async () => {
    m.session.mockResolvedValue(null);
    expect((await request()).status).toBe(401);
    expect(m.tasks).not.toHaveBeenCalled();
  });

  it.each([[], [reminder], [reminder, { ...reminder, id: 'repeat' }]].map(tasks => ({ tasks })))(
    'offers one actionable OHIP task with or without a saved reminder %#', async ({ tasks }) => {
      m.tasks.mockResolvedValue(tasks);
      const data = await (await request()).json();
      expect(data.items).toHaveLength(1);
      expect(data.items[0].href).toBe('/patient-portal/ohip14?episodeId=active&timepoint=T0');
      expect(data.ohipStatusKnown).toBe(true);
      expect(m.tasks).toHaveBeenCalledWith('portal-patient');
    },
  );

  it('links requests, consent and self-fill tasks to their respective screens', async () => {
    m.episode.mockResolvedValue([]);
    m.query.mockImplementation(async (sql: string) => ({
      rows: sql.includes('episode_portal_habits') ? [{ episodeId: 'target', editable: true, suppressed: [] }] : [],
    }));
    m.tasks.mockResolvedValue([
      documentTask, { ...documentTask, id: 'other', sourceMessageId: 'other-message' },
      { id: 'legacy', taskType: 'document_upload' },
      { id: 'consent', taskType: 'manual', metadata: { source: 'consent_nudge' } },
      { id: 'self', taskType: 'missing_data', metadata: { source: 'patient_selffill', episodeId: 'target' } },
      { id: 'retired', taskType: 'missing_data', metadata: { source: 'patient_selffill' } },
      { id: 'expired', taskType: 'missing_data', metadata: { source: 'patient_selffill', episodeId: 'closed' } },
    ]);
    const { items } = await (await request()).json();
    expect(items.map((item: { href: string }) => item.href)).toEqual([
      '/patient-portal/tasks#document-doc', '/patient-portal/tasks#document-other',
      '/patient-portal/documents', '/patient-portal/profile#consent', '/patient-portal/profile?habitsEpisode=target#health-habits',
    ]);
  });

  it('ignores a stale reminder when a new period is available', async () => {
    m.tasks.mockResolvedValue([reminder]);
    m.episode.mockResolvedValue([{ episodeId: 'new', episodeStatus: 'closed', completed: [], stageCode: 'STAGE_6', deliveryDate: new Date(Date.now() - 86400000) }]);
    const data = await (await request()).json();
    expect(data.items).toHaveLength(1);
    expect(data.items[0].href).toBe('/patient-portal/ohip14?episodeId=new&timepoint=T1');
  });

  it('keeps follow-up on a closed episode alongside a separate new baseline', async () => {
    m.episode.mockResolvedValue([
      { episodeId: 'first', episodeStatus: 'closed', completed: [], stageCode: null, deliveryDate: new Date(Date.now() - 31 * 86400000) },
      { episodeId: 'second', episodeStatus: 'open', completed: [], stageCode: null, deliveryDate: null },
    ]);
    const { items } = await (await request()).json();
    expect(items.map((item: { href: string }) => item.href).sort()).toEqual([
      '/patient-portal/ohip14?episodeId=first&timepoint=T2',
      '/patient-portal/ohip14?episodeId=second&timepoint=T0',
    ]);
    expect(items[0].id).not.toEqual(items[1].id);
  });

  it('honours opt-out for virtual tasks even if a reminder still exists', async () => {
    m.episode.mockResolvedValue([{ episodeId: 'active', episodeStatus: 'open', stageCode: 'STAGE_2', completed: [], reminderOptOut: true }]);
    m.tasks.mockResolvedValue([reminder, documentTask]);
    expect((await (await request()).json()).items).toMatchObject([{ id: 'doc' }]);
  });

  it('does not re-open a completed questionnaire while the saved reminder is being closed', async () => {
    m.tasks.mockResolvedValue([reminder, documentTask]);
    m.episode.mockResolvedValue([{ episodeId: 'active', episodeStatus: 'open', stageCode: 'STAGE_2', deliveryDate: null, completed: ['T0'] }]);
    const data = await (await request()).json();
    expect(data.items).toMatchObject([{ id: 'doc' }]);
    expect(data.ohipStatusKnown).toBe(true);
  });

  it('does not offer an unfillable task without an active episode', async () => {
    m.tasks.mockResolvedValue([reminder]);
    m.episode.mockResolvedValue([]);
    expect((await (await request()).json()).items).toEqual([]);
  });

  it('preserves one generic link and other tasks if availability cannot be checked', async () => {
    m.tasks.mockResolvedValue([reminder, reminder, documentTask]);
    m.episode.mockRejectedValue(new Error('unavailable'));
    const data = await (await request()).json();
    expect(data.ohipStatusKnown).toBe(false);
    expect(data.items).toMatchObject([
      { href: '/patient-portal/ohip14' }, { id: 'doc', sourceMessageId: 'message' },
    ]);
  });
});
