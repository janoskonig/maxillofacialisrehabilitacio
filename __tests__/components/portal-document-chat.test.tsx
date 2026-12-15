import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PatientMessages } from '@/components/patient-portal/PatientMessages';

const router = { push: vi.fn() };
const toast = vi.fn();
const uploadImage = vi.fn();
const clearImages = vi.fn();
let hasImages = false;
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/patient-portal/messages' }));
vi.mock('@/contexts/ToastContext', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('@/contexts/SocketContext', () => ({ useSocket: () => ({ isConnected: false, socket: null }) }));
vi.mock('@/hooks/useBreakpoint', () => ({ useBreakpoint: () => 'desktop' }));
vi.mock('@/components/DocumentRequestCard', () => ({ DocumentRequestCard: () => <span>Uploaded document</span> }));
vi.mock('@/components/messaging/DocumentLinkComposerButton', () => ({ DocumentLinkComposerButton: () => null }));
vi.mock('@/components/messaging/PendingChatImagesBar', () => ({ PendingChatImagesBar: () => null }));
vi.mock('@/hooks/usePendingChatImages', () => ({ usePendingChatImages: () => ({ images: hasImages ? [{ file: new File(['draft'], 'draft.png') }] : [], hasImages, clear: clearImages }) }));
vi.mock('@/lib/messaging/chat-image-upload', () => ({ uploadChatImage: (...args: unknown[]) => uploadImage(...args) }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Document requests in portal conversations', () => {
  it.each([
    { draft: '', queued: false, retry: false },
    { draft: 'private draft', queued: false, retry: false },
    { draft: 'private caption', queued: true, retry: true },
  ])('sends only the requested file for draft "$draft" and retry $retry', async ({ draft, queued, retry }) => {
    hasImages = queued;
    const uploadId = '00000000-0000-0000-0000-000000000001';
    const messages: object[] = [];
    const uploads: FormData[] = [];
    const modes: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/patient-portal/patient') return Response.json({ patient: { id: 'patient', nev: 'Synthetic' } });
      if (url === '/api/patient-portal/recipients') return Response.json({ recipients: [] });
      if (url === '/api/patient-portal/conversations') return Response.json({ conversations: [
        { doctorId: 'doctor', doctorName: 'Test Doctor', lastMessage: null, unreadCount: 0 },
      ] });
      if (url === '/api/patient-portal/documents' && init?.method === 'POST') {
        uploads.push(init.body as FormData);
        return Response.json({ document: { id: uploadId } });
      }
      if (url === '/api/messages' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        messages.push(body);
        modes.push(new Headers(init.headers).get('X-Chat-Portal'));
        if (retry && messages.length === 1) return Response.json({ error: 'Hiba' }, { status: 500 });
        return Response.json({ message: {
          ...body, id: 'response', senderType: 'patient', senderId: 'patient', createdAt: '2026-07-14T05:11:00Z',
        } });
      }
      if (url.startsWith('/api/messages?')) return Response.json({ messages: [{
        id: 'request', senderId: 'doctor', senderType: 'doctor', patientId: 'patient',
        message: '/request tag="OP"', createdAt: '2026-07-14T05:10:00Z', readAt: '2026-07-14T05:11:00Z',
      }] });
      throw new Error('Unexpected request ' + url);
    }));

    render(<PatientMessages />);
    fireEvent.click(await screen.findByText('Test Doctor'));
    const composer = await screen.findByRole('textbox', { name: 'Üzenet szövege' });
    if (draft) fireEvent.change(composer, { target: { value: draft } });
    fireEvent.click(await screen.findByText('Feltöltés'));
    const dialog = screen.getByRole('dialog', { name: 'Dokumentum feltöltése' });
    fireEvent.change(dialog.querySelector('input[type=file]')!, { target: { files: [new File(['test'], 'test.png', { type: 'image/png' })] } });
    fireEvent.click(within(dialog).getByText('Feltöltés és küldés'));

    await waitFor(() => expect(messages).toHaveLength(1));
    expect(modes).toEqual(['1']);
    expect(uploads[0].get('sourceMessageId')).toBe('request');
    expect(messages[0]).toMatchObject({
      message: '[DOCUMENT_UPLOADED:op::' + uploadId + ']', replyToMessageId: null, recipientDoctorId: 'doctor',
    });
    if (retry) {
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('az üzenet nem ment el'), 'error'));
      fireEvent.click(await screen.findByText('Újraküldés'));
      await waitFor(() => expect(messages).toHaveLength(2));
      expect(messages[1]).toEqual(messages[0]);
    }
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(uploads).toHaveLength(1);
    expect(uploadImage).not.toHaveBeenCalled();
    expect(composer).toHaveValue(draft);
  });
});
