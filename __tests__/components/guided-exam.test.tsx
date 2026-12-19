import { afterEach, describe, it, vi, expect } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EpisodeClinicalReviewPanel } from '@/components/episode-overview/EpisodeClinicalReviewPanel';
import { asContent, initialPacket, type Workspace, commandSchema } from '@/lib/episode-clinical/guide-data';
import { fdi, type Review } from '@/lib/episode-clinical/guide';
import { clinicalTemplate } from '@/lib/episode-clinical/model';
vi.mock('@/contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn(), confirm: async () => true }),
}));
vi.mock('next/link', () => ({ default: ({ children, href }: any) => <a href={href}>{children}</a> }));
const template = clinicalTemplate({ nev: 'Minta Anna' }, 'traumás sérülés');
function fixture() {
  const initial: Workspace = {
    episode: { id: crypto.randomUUID(), status: 'open', chiefComplaint: null, reason: null },
    current: null,
    history: [],
    template,
    templateProvenance: 'legacy_unreviewed',
    latestVersion: 0,
    availableReviews: [],
    guidedContext: {
      legacy: template,
      patientBasics: template.basics,
      draft: null,
      devices: [],
      appointments: [],
      reviews: [],
      planVersion: 0,
      plan: '',
      hasOP: false,
    },
  };
  return initial;
}
function setup(w: Workspace, fail = false, chartEdit = false, patientId: string = crypto.randomUUID()) {
  const posted: any[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/bno-codes') return Response.json([{ kod: 'K0000', nev: 'Anodontia' }]);
    if (url.includes('fogpotlastanasz')) return Response.json({ users: [] });
    if (init?.method === 'POST') {
      const c = commandSchema.parse(JSON.parse(init.body as string));
      posted.push(c);
      if (fail) return Response.json({ error: 'Másik munkatárs már módosította.' }, { status: 409 });
      const ack = { id: c.id, version: c.version + 1, recordedAt: new Date().toISOString() };
      if (c.action === 'final') {
        const payload = c.payload;
        const review: Review = {
          id: crypto.randomUUID(), patientId, episodeId: w.episode.id, version: ++w.latestVersion,
          effectiveOn: payload.day, source: payload.source, note: payload.note,
          sourceReviewId: null, recorder: 'Teszt', recordedBy: crypto.randomUUID(), recordedAt: ack.recordedAt,
          content: asContent(payload, w.guidedContext.reviews, template.reason),
        };
        w.current = review;
        w.history.unshift(review);
        w.guidedContext.reviews.unshift(review);
        w.guidedContext.draft = null;
        return Response.json({ ...ack, reviewId: review.id });
      }
      return Response.json(ack);
    }
    return Response.json(w);
  });
  vi.stubGlobal('fetch', fetch);
  render(
    <EpisodeClinicalReviewPanel
      canEdit
      chartEdit={chartEdit}
      patientId={patientId}
      episodeId={w.episode.id}
      states={[]}
      onSaved={vi.fn()}
      onStateChange={vi.fn()}
    />,
  );
  return posted;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
describe('Vezetett epizódos karton', () => {
  it.each(['closed', 'paused'] as const)(
    'a félbehagyott vizsgálat külön olvasható marad (%s)',
    async (status) => {
      const w = fixture();
      w.episode.status = status;
      const payload = initialPacket(w);
      payload.guide.fields.complaint = 'Megőrzött panasz';
      w.guidedContext.draft = {
        id: crypto.randomUUID(),
        version: 2,
        payload,
        recordedAt: new Date().toISOString(),
      };
      const posted = setup(w);
      fireEvent.click(await screen.findByText(/Mentett piszkozat/));
      expect(screen.getByText('Megőrzött panasz')).toBeTruthy();
      expect(screen.getByText(/nincs véglegesített lelet/)).toBeTruthy();
      expect(screen.queryByText('Piszkozat mentése')).toBeNull();
      expect(posted).toHaveLength(0);
    },
  );
  it('megnyitás és lépésváltás üres vizsgálatnál nem hoz létre adatot', async () => {
    const posted = setup(fixture());
    await screen.findByText('Új vizsgálat');
    fireEvent.click(screen.getByText('Tovább'));
    expect(screen.getByText('Új vizsgálat')).toBeTruthy();
    expect(posted).toHaveLength(0);
    fireEvent.click(screen.getByText('traumás sérülés'));
    fireEvent.change(screen.getByLabelText('Mező keresése'), { target: { value: 'sugardozis' } });
    fireEvent.click(screen.getByText('Sugárkezelés, sugárdózis (Gy)'));
    expect(screen.getByText('Sugárkezelés')).toBeTruthy();
    expect(screen.getByText('traumás sérülés').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByText('Piszkozat mentése'));
    await screen.findByText(/Mentve ·/);
    expect(posted[0]).toMatchObject({
      action: 'draft',
      version: 0,
      payload: { step: 1, guide: { reason: 'traumás sérülés' } },
    });
  });
  it.each([false, true])('a teljes vizsgálat terv nélkül lezárható, innen az epizód tervezője nyílik (karton = %s)', async (chartEdit) => {
    const w = fixture(), payload = initialPacket(w);
    const patientId = crypto.randomUUID(), appointmentId = crypto.randomUUID(), prosthesisId = crypto.randomUUID();
    payload.step = 3;
    payload.guide.reason = template.reason;
    payload.guide.fields = { complaint: 'Panasz', diagnosis: 'Foghiány', allergy: 'Nem jelez', anticoagulant: 'Nem' };
    for (const n of fdi) payload.guide.teeth[n] = { status: 'sound', reason: '' };
    payload.guide.appointmentId = appointmentId;
    payload.guide.legacyPlanDraft = { plan: 'Régi piszkozat', steps: [], planAccepted: false };
    payload.planVersion = 2;
    w.guidedContext.planVersion = 6;
    w.guidedContext.plan = 'Későbbi változat';
    w.guidedContext.appointments = [{ id: appointmentId, day: payload.day }];
    w.guidedContext.devices = [{ id: prosthesisId, label: 'Pótlás', jaw: 'also', role: 'test' }];
    w.guidedContext.draft = { id: crypto.randomUUID(), version: 3, payload, recordedAt: new Date().toISOString() };
    const posted = setup(w, false, chartEdit, patientId);
    fireEvent.click(await screen.findByText('＋ Beavatkozás'));
    expect(screen.queryByText(/Kezelési terv|Tervezett lépés|Későbbi változat|Régi piszkozat|Tervek egyeztetése/i)).toBeNull();
    expect(screen.queryByText(/Treatment Flow/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Elvégzett beavatkozás'), { target: { value: 'Igazítás' } });
    fireEvent.change(screen.getByLabelText('Kapcsolódó pótlás'), { target: { value: prosthesisId } });
    if (!chartEdit) fireEvent.click(screen.getByText('Tovább'));
    expect(screen.getByText('A kötelező adatok teljesek')).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/vizsgálat adatait és a hivatkozott előzményeket ellenőriztem/));
    fireEvent.click(screen.getByText('Vizsgálat véglegesítése'));
    const next = await screen.findByRole('link', { name: /Treatment Flow/ });
    expect(next.getAttribute('href')).toBe('/patients/' + patientId + '/planner?episodeId=' + w.episode.id);
    expect(posted.at(-1)).toMatchObject({
      action: 'final',
      payload: { guide: { appointmentId, plan: '', steps: [], interventions: [{ procedure: 'Igazítás', prosthesisId }] } },
    });
    expect(screen.getByText('Régi piszkozat')).toBeTruthy();
    expect(screen.getByText(/Korábbi tervpiszkozat/)).toBeTruthy();
  });
  it('a mentett változatot folytatja és konfliktusnál a beírt érték látható marad', async () => {
    const w = fixture(),
      p = initialPacket(w);
    p.step = 1;
    p.guide.fields.complaint = 'Eredeti';
    w.guidedContext.draft = {
      id: crypto.randomUUID(),
      version: 3,
      payload: p,
      recordedAt: new Date().toISOString(),
    };
    const posted = setup(w, true);
    fireEvent.change(await screen.findByDisplayValue('Eredeti'), { target: { value: 'Javított panasz' } });
    fireEvent.click(screen.getByText('Piszkozat mentése'));
    await screen.findByText('Másik munkatárs már módosította.');
    expect(posted[0]).toMatchObject({ id: w.guidedContext.draft.id, version: 3 });
    expect(screen.getByDisplayValue('Javított panasz')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByText('Piszkozat mentése') as HTMLButtonElement).disabled).toBe(true),
    );
  });
});
