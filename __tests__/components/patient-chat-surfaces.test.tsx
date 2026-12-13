import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PatientMessagesList } from '@/components/PatientMessagesList';
import { PatientMessages as Portal } from '@/components/patient-portal/PatientMessages';
import { PatientMessages as Chart } from '@/components/PatientMessages';

const { router, showToast } = vi.hoisted(() => ({ router: { push: vi.fn() }, showToast: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: async () => ({ id: 'me', role: 'admin' }) }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/contexts/SocketContext', () => ({ useSocket: () => ({ socket: null, isConnected: false }) }));

const api = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const json = (data: unknown) => new Response(JSON.stringify(data));
const composer = () => screen.getByRole('textbox', { name: 'Üzenet szövege' }) as HTMLTextAreaElement;
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Vissza' }));
const select = async (name: string) => fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', api);
  api.mockImplementation(async url => {
    if (url === '/api/patient-portal/patient') return json({ patient: { id: 'patient' } });
    if (url === '/api/patient-portal/recipients') return json({ recipients: [] });
    if (url.endsWith('/conversations')) return json({
      conversations: ['Alpha', 'Beta'].map(id => ({
        patientId: id, patientName: id, doctorId: id, doctorName: id, unreadCount: 0,
      })),
    });
    const params = new URL(url, 'https://example.test/').searchParams;
    const doctorId = params.get('doctorId');
    const patientId = params.get('patientId');
    const id = doctorId ?? patientId;
    return json({
      messages: [{
        id, patientId, senderId: id, senderType: doctorId ? 'doctor' : 'patient',
        message: `History ${id}`, createdAt: '2025-01-02T03:04:05.000Z',
      }],
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('real patient chat views', () => {
  it.each(['portal', 'inbox'])('selects a thread, restores drafts and isolates the next recipient (%s)', async kind => {
    render(kind === 'portal' ? <Portal /> : <PatientMessagesList />);
    await select('Alpha');
    await screen.findByText('History Alpha');
    fireEvent.change(composer(), { target: { value: 'Alpha draft' } });
    back();
    await select('Beta');
    expect(composer().value).toBe('');
    expect(screen.queryByText('History Alpha')).toBeNull();
    await screen.findByText('History Beta');
    back();
    await select('Alpha');
    expect(composer().value).toBe('Alpha draft');
    await screen.findByText('History Alpha');
    expect(screen.queryByText('History Beta')).toBeNull();
  });

  it('keeps new text after a delayed send in the patient record and scopes search to this record', async () => {
    const view = render(<Chart patientId="Alpha" patientName="Alpha" />);
    await screen.findByText('History Alpha');
    fireEvent.change(composer(), { target: { value: 'first' } });
    let resolve!: (res: Response) => void;
    api.mockReturnValueOnce(new Promise<Response>(res => { resolve = res; }));
    fireEvent.click(screen.getByRole('button', { name: 'Küldés' }));
    expect(composer().value).toBe('');
    fireEvent.change(composer(), { target: { value: 'second' } });
    await act(async () => {
      resolve(json({ message: {
        id: 'saved', message: 'first', senderType: 'doctor', senderId: 'me',
        patientId: 'Alpha', createdAt: '2025-01-02T03:04:05.000Z',
      } }));
    });
    expect(composer().value).toBe('second');
    expect(screen.getAllByText('first')).toHaveLength(1);
    view.rerender(<Chart patientId="Beta" patientName="Beta" />);
    expect(composer().value).toBe('');
    expect(screen.queryByText('first')).toBeNull();
    await screen.findByText('History Beta');
    fireEvent.click(screen.getByRole('button', { name: /Üzenetek keresése/ }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'query' } });
    await waitFor(() => {
      const search = api.mock.calls.find(([url]) => url.includes('/messages/search?'));
      expect(search?.[0]).toContain('patientId=Beta');
    });
  });
});
