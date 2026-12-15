// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST, PUT } from '@/app/api/patient-portal/ohip14/[timepoint]/route';
import { POST as upload } from '@/app/api/patient-portal/documents/route';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ getDbPool: () => ({ query }) }));
vi.mock('@/lib/patient-portal-server', () => ({ verifyPatientPortalSession: async () => 'patient' }));
vi.mock('@/lib/ohip14-stage', () => ({
  getCurrentEpisodeAndStage: async () => ({ episodeId: 'current', stageCode: 'STAGE_2', deliveryDate: null }),
}));
vi.mock('@/lib/ohip14-patient-tasks', () => ({ closeOpenOhipPatientTasksSilent: vi.fn() }));
vi.mock('@/lib/ftp-client', () => ({
  isFtpConfigured: () => true,
  getMaxFileSize: () => 1024,
  generateDocumentFilename: () => 'synthetic.png',
  uploadFile: async () => '/mock/synthetic.png',
}));
vi.mock('@/lib/api/route-handler', () => ({
  apiHandler: (fn: (req: NextRequest, ctx: object) => unknown) =>
    (req: NextRequest) => fn(req, { correlationId: 'test', params: { timepoint: 'T0' } }),
}));

beforeEach(() => {
  query.mockReset();
});

describe('Portal questionnaire context', () => {
  it.each([{ method: 'POST', save: POST }, { method: 'PUT', save: PUT }])(
    'rejects a stale episode before saving via $method',
    async ({ method, save }) => {
      const response = await save(new NextRequest('https://example.test/api/patient-portal/ohip14/T0', {
        method, body: JSON.stringify({ episodeId: 'previous' }),
      }));
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('már nem aktuális') });
      expect(query).not.toHaveBeenCalled();
    },
  );
});

describe('Portal document request context', () => {
  const messageId = '00000000-0000-0000-0000-000000000001';
  it.each([
    { source: messageId, expected: messageId },
    { source: 'invalid', expected: null },
    { source: null, expected: null },
  ])('scopes task completion to the signed-in patient and a valid request ($source)', async ({ source, expected }) => {
    query.mockResolvedValueOnce({ rows: [{ id: 'patient', email: 'synthetic@example.test' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'document' }] });
    const body = new FormData();
    body.append('file', new File(['mock'], 'synthetic.png', { type: 'image/png' }));
    if (source) body.append('sourceMessageId', source);
    const response = await upload(new NextRequest('https://example.test/api/patient-portal/documents', {
      method: 'POST', body,
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, document: { id: 'document' } });
    const [sql, params] = query.mock.calls[1];
    expect(sql).toContain('INSERT INTO patient_documents');
    expect(sql).toContain("WHERE source_message_id=$9 AND task_type='document_upload' AND status='open'");
    expect(sql).toContain("assignee_kind='patient' AND assignee_patient_id=$1 AND patient_id=$1");
    expect(params[0]).toBe('patient');
    expect(params[8]).toBe(expected);
  });
});
