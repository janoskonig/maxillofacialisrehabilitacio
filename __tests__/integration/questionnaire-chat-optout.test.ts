import { describe, expect, it } from 'vitest';
import { completeReminderCard, publishReminderCard, recordRepeatReminder } from '@/lib/patient-reminder-chat';
import { setQuestionnaireReminderOptOut } from '@/lib/questionnaire-reminder-optout';
import { withRollback } from './helpers/db';
import { createTestPatient, createTestUser, createTestEpisode } from './helpers/factories';

describe('Kérdőíves chat és leiratkozás', () => {
  it('lezárja a kéréseket, a késve érkező emlékeztetőket kihagyja, majd visszakapcsoláskor új kérés érkezhet', async () => {
    await withRollback(async client => {
      const doctor = await createTestUser(client);
      const { id } = await createTestPatient(client);
      const episode = await createTestEpisode(client, id);
      await client.query('UPDATE patients SET kezeleoorvos_user_id = $1 WHERE id = $2', [doctor.id, id]);
      const state = { episodeId: episode.id, timepoint: 'T0' as const };
      const chat = async () => (await client.query(
        'SELECT interaction FROM messages WHERE patient_id=$1 ORDER BY created_at, id', [id],
      )).rows.map(r => r.interaction);

      expect(await publishReminderCard(client, id, state)).toBe(true);
      expect(await publishReminderCard(client, id, 'self_fill')).toBe(true);
      await setQuestionnaireReminderOptOut(client, id, true, 'patient');
      const closed = await chat();
      expect(closed).toHaveLength(2);
      for (const card of closed) {
        expect(card.status).toBe('closed');
        expect(card).not.toHaveProperty('action');
        expect(card).not.toHaveProperty('href');
      }
      expect(await publishReminderCard(client, id, state)).toBe(false);
      expect(await publishReminderCard(client, id, 'self_fill')).toBe(false);
      await recordRepeatReminder(client, id, state);
      await recordRepeatReminder(client, id, 'self_fill');
      expect(await chat()).toEqual(closed);

      // Consent and an acknowledgement of voluntary completion are distinct from a reminder.
      expect(await publishReminderCard(client, id, 'consent')).toBe(true);
      await completeReminderCard(client, id, state, true);
      expect(await chat()).toMatchObject([
        { status: 'closed' }, { status: 'closed' }, { status: 'pending', kind: 'consent' },
        { status: 'completed', kind: 'ohip' },
      ]);
      await setQuestionnaireReminderOptOut(client, id, false, 'patient');
      expect(await publishReminderCard(client, id, state)).toBe(false);
      expect(await publishReminderCard(client, id, 'self_fill')).toBe(true);
      expect(await chat()).toHaveLength(5);
    });
  });
});
