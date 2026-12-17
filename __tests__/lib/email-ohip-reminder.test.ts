import { describe, it, expect, vi } from 'vitest';
import { sendOhipReminderEmail } from '@/lib/email/senders';
import { getTimepointAvailability } from '@/lib/ohip14-timepoint-stage';

const send = vi.hoisted(() => vi.fn(async (_options: { html: string }) => {}));
vi.mock('@/lib/email/config', () => ({ sendEmail: send }));
vi.mock('@/lib/email/admin-notification-queue', () => ({ queueAdminNotification: vi.fn() }));

describe('OHIP reminder deadline in Budapest', () => {
  it.each([
    ['2026-02-28T00:00:00+01:00', '2026. március 29.'],
    ['2026-09-26T00:00:00+02:00', '2026. október 25.'],
  ])('shows the last day T1 is fillable for a delivery on %s', async (delivery, expected) => {
    const { closesAt } = getTimepointAvailability('T1', null, new Date(delivery));
    await sendOhipReminderEmail('test@example.test', null, null, 'T1', closesAt!, 'https://example.test/patient-portal/ohip14',
      { patientId: 'patient', episodeId: 'episode' });
    expect(send.mock.calls.at(-1)?.[0].html).toContain(expected);
  });

  it('does not present a deadline for the open-ended T5', async () => {
    await sendOhipReminderEmail('test@example.test', null, null, 'T5', null, 'https://example.test/patient-portal/ohip14',
      { patientId: 'patient', episodeId: 'episode' });
    expect(send.mock.calls.at(-1)?.[0].html).not.toContain('Határidő');
  });
});
