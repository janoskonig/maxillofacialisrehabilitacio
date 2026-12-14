import type { Pool, PoolClient } from 'pg';
import { logger } from '@/lib/logger';
import { closePatientInteraction, publishPatientInteraction } from '@/lib/messaging/patient-interactions';
import type { OhipInteractionState } from '@/lib/ohip14-stage';
import type { PatientInteraction } from '@/lib/types/patient-interaction';
import { ohip14TimepointOptions } from '@/lib/types/ohip14';

type Db = Pool | PoolClient;
type Reminder = 'self_fill' | 'consent' | OhipInteractionState;

export function reminderKey(reminder: Reminder): string {
  return typeof reminder === 'string' ? reminder : `ohip:${reminder.episodeId}:${reminder.timepoint}`;
}

export function ohipHref(state: OhipInteractionState) {
  return '/patient-portal/ohip14?' + new URLSearchParams({
    episodeId: state.episodeId,
    timepoint: state.timepoint,
  }).toString();
}

// Never copy responses, consent decisions, missing field names or the email body into a message.
function reminderCard(reminder: Reminder): PatientInteraction {
  if (typeof reminder === 'string') {
    const consent = reminder === 'consent';
    return {
      kind: reminder,
      status: 'pending',
      title: consent ? 'Nyilatkozatok' : 'Adatpótlás',
      action: 'profile',
      actionLabel: consent ? 'Nyilatkozatok megnyitása' : 'Adataim kiegészítése',
      href: '/patient-portal/profile',
    };
  }
  return {
    kind: 'ohip',
    status: 'pending',
    title: 'OHIP-14 kérdőív',
    description: ohip14TimepointOptions.find(t => t.value === reminder.timepoint)?.description,
    timepoint: reminder.timepoint,
    episodeId: reminder.episodeId,
    expiresAt: reminder.closesAt?.toISOString(),
    action: 'questionnaire',
    actionLabel: 'Kérdőív kitöltése',
    href: ohipHref(reminder),
  };
}

/** Safe to retry on portal load and on every cron pass, including the email cooldown. */
export async function publishReminderCard(db: Db, patientId: string, reminder: Reminder) {
  try {
    const id = await publishPatientInteraction(db, {
      patientId, key: reminderKey(reminder), interaction: reminderCard(reminder),
    });
    return id !== null;
  } catch (error) {
    logger.error('A chatben nem sikerült megjeleníteni a teendőt.', error);
    return false;
  }
}

/** A real repeat reminder adds a dated line, never a second actionable card. */
export async function recordRepeatReminder(db: Db, patientId: string, reminder: Reminder) {
  const day = new Date().toISOString().slice(0, 10);
  const { title, description } = reminderCard(reminder);
  await publishPatientInteraction(db, {
    patientId, key: `reminder:${reminderKey(reminder)}:${day}`,
    interaction: { kind: 'activity', title: `Emlékeztető · ${title}`, description },
  }).catch(error => logger.error('A chatben nem sikerült rögzíteni az emlékeztetőt.', error));
}

export async function completeReminderCard(db: Db, patientId: string, reminder: Reminder, byPatient: boolean) {
  const key = reminderKey(reminder);
  try {
    if (byPatient && typeof reminder !== 'string') {
      // A patient may open the form directly before a reminder exists. The same
      // unique key lets a prior request win, in which case we close it below.
      const { kind, title, description, episodeId, timepoint } = reminderCard(reminder);
      const inserted = await publishPatientInteraction(db, {
        patientId, key, byPatient,
        interaction: { kind, title, description, episodeId, timepoint, status: 'completed' },
      });
      if (inserted) return;
    }
    await closePatientInteraction(db, { patientId, key, status: 'completed', byPatient });
  } catch (error) {
    logger.error('A chatben nem sikerült lezárni a teendőt.', error);
  }
}
