import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NeakExportPreview } from '@/components/NeakExportPreview';
import { NeakRequest } from '@/components/NeakRequest';
import { buildNeakExportPlan, NEAK_GENERATED_FILES } from '@/lib/neak-export';
import { patientSchema } from '@/lib/types';

vi.mock('@/lib/event-logger', () => ({ logEvent: vi.fn() }));
vi.mock('@/components/NeakPdfView', () => ({
  NeakPdfView: ({ data }: { data: string }) => <div data-testid="page">{data}</div>,
}));

const files = NEAK_GENERATED_FILES.map((name, i) => ({ name, data: 'lap' + i }));
const patient = patientSchema.parse({
  nev: 'Teszt Elek', nem: 'ferfi', szuletesiDatum: '1980-01-01', taj: '123456789',
  kezelesreErkezesIndoka: 'traumás sérülés', diagnozis: 'teszt', meglevoFogak: { '11': { base: 'filled' } },
});
const op = { id: 'op', tags: ['op'], filename: 'panorama.jpg', fileSize: 1024 };
const selection = { episodeId: 'e', clinicalReviewId: 'r', planVersionId: 'p', documentIds: [] };
const request = {
  episodes: [{ id: 'e', title: 'Felső' }], reviews: [{ id: 'r', baseline: 'b' }], versions: [{ id: 'p', baseline: 'b' }],
  issues: [], selection, suggestedDoctor: 'Dr. Ősz Űrlap', available: [{ ...op, op: true }],
};
const ok = (body: object) => ({ ok: true, json: async () => body });
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NEAK submission controls', () => {
  it('switches real document data, allows a single file or package only after confirmation', () => {
    const download = vi.fn();
    render(<NeakExportPreview files={files} standalone={false} onDownload={download} onEdit={vi.fn()} />);
    const downloadOne = screen.getByRole('button', { name: 'Kijelölt PDF letöltése' });
    const downloadPackage = screen.getByRole('button', { name: 'Teljes csomag letöltése' });
    fireEvent.click(downloadPackage);
    expect(download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Kezelési terv' }));
    expect(screen.getByTestId('page').textContent).toBe('lap3');
    fireEvent.click(screen.getByRole('checkbox', { name: /Ellenőriztem/ }));
    fireEvent.click(downloadOne);
    expect(download).toHaveBeenLastCalledWith(3);
    fireEvent.click(downloadPackage);
    expect(download).toHaveBeenLastCalledWith();
  });

  it('offers upload and allows checking the intended OP with no automatic download', async () => {
    const upload = vi.fn();
    const fetch = vi.fn().mockResolvedValueOnce(ok({ ...buildNeakExportPlan(patient, []), request }))
      .mockResolvedValueOnce(ok({ ...buildNeakExportPlan(patient, [op]), request: { ...request, selection: { ...selection, documentIds: ['op'] } } }));
    vi.stubGlobal('fetch', fetch);
    render(<NeakRequest patientId="p1" episodeId="e" standalone={false} onClose={vi.fn()} onUpload={upload} />);
    expect(await screen.findByText(/OP röntgenfelvétel szükséges/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dokumentum feltöltése' }));
    expect(upload).toHaveBeenCalledOnce();
    const preview = screen.getByRole('button', { name: 'Nyomtatási kép' }) as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /panorama.jpg/ }));
    await waitFor(() => expect(preview.disabled).toBe(false));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ action: 'check', selection: { documentIds: ['op'] } });
    expect(screen.getByText(/születési helyet és az anyja nevét/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /csomag letöltése/ })).toBeNull();
  });

  it('uses the verified doctor and invalidates the preview as soon as the paper mode changes', async () => {
    const base = buildNeakExportPlan(patient, [op]);
    const fetch = vi.fn().mockResolvedValueOnce(ok({ ...base, request }))
      .mockResolvedValueOnce(ok({ ...base, request: { ...request, previews: files, verified: 'proof' } }));
    vi.stubGlobal('fetch', fetch);
    render(<NeakRequest patientId="p1" standalone={false} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /ellenőrzött orvosi adatok/ }));
    expect((screen.getByLabelText('Fogorvos neve') as HTMLInputElement).value).toBe('Dr. Ősz Űrlap');
    const preview = screen.getByRole('button', { name: /Nyomtatási kép/ }) as HTMLButtonElement;
    expect(preview.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Pecsétszám'), { target: { value: '12345' } });
    fireEvent.click(preview);
    expect(await screen.findByTestId('page')).toBeTruthy();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({
      action: 'preview', selection: { doctor: { name: 'Dr. Ősz Űrlap', stamp: '12345' } },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: /Előnyomott levélpapír/ }));
    expect(screen.queryByTestId('page')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the selected historical review and supports form 152 independently of the ZIP', async () => {
    const base = buildNeakExportPlan(patient, [op]);
    const fetch = vi.fn().mockResolvedValue(ok({ ...base, request }));
    vi.stubGlobal('fetch', fetch);
    render(<NeakRequest patientId="p1" standalone={false} onClose={vi.fn()} />);
    const link = await screen.findByRole('link', { name: /Vizsgálati adatok ellenőrzése/ });
    expect(link.getAttribute('href')).toEqual('/patients/p1/anamnesis?episodeId=e&clinicalReviewId=r#adatfelulvizsgalat');
    fireEvent.click(screen.getByRole('checkbox', {name:/Csak a 152/}));
    await screen.findByText('Fogorvosi méltányossági kérelem · 152');
    expect(fetch.mock.calls[1][0]).toEqual('/api/patients/p1/generate-equity-request-pdf');
    expect(JSON.parse(fetch.mock.calls[1][1].body).selection).toEqual(selection);
    expect(screen.queryByText(/Árajánlat és mellékletek/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', {name:/Csak a 152/}));
    await screen.findByText(/Árajánlat és mellékletek/);
    expect(fetch.mock.calls[2][0]).toEqual('/api/patients/p1/export-neak');
  });

  it('requires a new review if the issued sources are out of date', async () => {
    const base = buildNeakExportPlan(patient, [op]);
    const fetch = vi.fn().mockResolvedValueOnce(ok({ ...base, request }))
      .mockResolvedValueOnce(ok({ ...base, request: { ...request, previews: files, verified: 'proof' } }))
      .mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'Megváltoztak a mellékletek.' }) });
    vi.stubGlobal('fetch', fetch);
    render(<NeakRequest patientId="p1" standalone={false} onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Nyomtatási kép/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /Ellenőriztem/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Teljes csomag letöltése' }));
    expect(await screen.findByText(/Megváltoztak/)).toBeTruthy();
    expect(screen.queryByTestId('page')).toBeNull();
    expect(screen.getByRole('button', { name: 'Újraellenőrzés' })).toBeTruthy();
  });
});
