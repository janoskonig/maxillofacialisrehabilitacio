import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { getDbPool } from './db';
import { canContactPatient } from './patient-contact-policy';
import { isNotificationOwner, notificationWindow } from './notification-window';
import { deferOwnerNotification } from './email/deferred-notifications';

// VAPID konfiguráció betöltése
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';

if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  data?: {
    url?: string;
    type: 'appointment' | 'message' | 'reminder';
    id?: string;
  };
  requireInteraction?: boolean;
  vibrate?: number[];
  actions?: Array<{
    action: string;
    title: string;
    icon?: string;
  }>;
}

export interface PushDeliveryResult {
  attempted: number;
  sent: number;
  /** Összefoglalóba került címzettek száma, eszközszámtól függetlenül. */
  deferred: number;
  failed: number;
  expired: number;
  skipped: number;
}

const emptyPushDeliveryResult = (): PushDeliveryResult => ({
  attempted: 0,
  sent: 0,
  deferred: 0,
  failed: 0,
  expired: 0,
  skipped: 0,
});

function deferredPushKind({ tag, data }: PushNotificationPayload) {
  if (tag === 'feedback-critical-digest') return 'push_critical_feedback';
  if (tag?.startsWith('feedback-ticket-')) return 'push_feedback';
  if (tag?.startsWith('task-reminder-')) return 'push_task';
  if (tag?.startsWith('consilium-prep-share-')) return 'push_consilium';
  if (data?.type === 'appointment') return 'push_appointment';
  if (data?.type === 'message') return 'push_message';
  return 'push_reminder';
}

async function deferPush(payload: PushNotificationPayload) {
  // Az összefoglalóhoz nem kell név, üzenetszöveg, URL vagy nyers azonosító.
  const key = payload.tag ? createHash('sha256').update(payload.tag).digest('hex') : undefined;
  await deferOwnerNotification(deferredPushKind(payload), key);
}

/**
 * Push notification küldése egy felhasználónak
 */
export async function sendPushNotification(
  userId: string,
  payload: PushNotificationPayload,
  options?: { patientId?: string },
): Promise<PushDeliveryResult> {
  const delivery = emptyPushDeliveryResult();
  if (options?.patientId) {
    const contactAllowed = await canContactPatient(options.patientId);
    if (!contactAllowed) {
      console.warn(`[Push] Betegnek szánt értesítés kihagyva (nem kontaktálható): patientId=${options.patientId}`);
      delivery.skipped++;
      return delivery;
    }
  }

  if (!vapidPublicKey || !vapidPrivateKey) {
    console.warn('[Push] VAPID keys not configured, skipping push notification');
    delivery.skipped++;
    return delivery;
  }

  const pool = getDbPool();
  
  // Felhasználó összes subscription-jének lekérdezése
  const result = await pool.query(
    `SELECT s.endpoint, s.p256dh, s.auth, u.email
       FROM push_subscriptions s JOIN users u ON u.id = s.user_id
      WHERE s.user_id = $1`,
    [userId]
  );

  if (result.rows.length === 0) {
    delivery.skipped++;
    return delivery; // Nincs subscription
  }

  const subscriptions = result.rows;
  const ownerWindow = isNotificationOwner(subscriptions[0].email) ? notificationWindow() : undefined;
  if (ownerWindow === null) {
    await deferPush(payload);
    delivery.deferred++;
    return delivery;
  }
  const body = JSON.stringify(ownerWindow ? { ...payload, expiresAt: ownerWindow.expiresAt } : payload);
  
  const pushPromises = subscriptions.map(async (sub: any) => {
    try {
      const subscription = {
        endpoint: sub.endpoint,
        keys: {
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
      };

      const remaining = ownerWindow && ownerWindow.expiresAt - Date.now();
      if (remaining !== undefined && remaining <= 0) return;
      delivery.attempted++;
      await webpush.sendNotification(
        subscription,
        body,
        {
          ...(payload.data?.type === 'message' ? { timeout: 10_000 } : {}),
          ...(remaining === undefined ? {} : { TTL: Math.floor(remaining / 1000) }),
        },
      );
      delivery.sent++;
      console.log(`[Push] Notification sent successfully to endpoint: ${sub.endpoint.substring(0, 50)}...`);
    } catch (error: any) {
      // Ha a subscription expired vagy invalid, töröljük
      if (error.statusCode === 410 || error.statusCode === 404) {
        delivery.expired++;
        console.log(`[Push] Removing expired subscription for user ${userId}, endpoint: ${sub.endpoint.substring(0, 50)}...`);
        await pool.query(
          'DELETE FROM push_subscriptions WHERE endpoint = $1',
          [sub.endpoint]
        );
      } else {
        delivery.failed++;
        console.error(`[Push] Error sending notification to user ${userId}:`, error);
        console.error(`[Push] Error details:`, {
          statusCode: error.statusCode,
          message: error.message,
          body: error.body
        });
      }
    }
  });

  await Promise.allSettled(pushPromises);
  if (ownerWindow && delivery.attempted === 0) {
    await deferPush(payload);
    delivery.deferred++;
  }
  return delivery;
}

/**
 * Push notification küldése több felhasználónak
 */
export async function sendPushNotificationToMultiple(
  userIds: string[],
  payload: PushNotificationPayload
): Promise<PushDeliveryResult> {
  if (userIds.length === 0) return emptyPushDeliveryResult();

  const promises = Array.from(new Set(userIds), userId => sendPushNotification(userId, payload));
  const results = await Promise.allSettled(promises);
  return results.reduce<PushDeliveryResult>((total, result) => {
    if (result.status === 'fulfilled') {
      total.attempted += result.value.attempted;
      total.sent += result.value.sent;
      total.deferred += result.value.deferred;
      total.failed += result.value.failed;
      total.expired += result.value.expired;
      total.skipped += result.value.skipped;
    } else {
      total.failed++;
    }
    return total;
  }, emptyPushDeliveryResult());
}

/**
 * Push notification küldése email alapján (user lookup)
 */
export async function sendPushNotificationByEmail(
  email: string,
  payload: PushNotificationPayload
): Promise<void> {
  if (!vapidPublicKey || !vapidPrivateKey) {
    return;
  }

  const pool = getDbPool();
  
  // User ID lekérdezése email alapján
  const userResult = await pool.query(
    'SELECT id FROM users WHERE email = $1 AND active = true',
    [email]
  );

  if (userResult.rows.length === 0) {
    return; // User nem található
  }

  const userId = userResult.rows[0].id;
  await sendPushNotification(userId, payload);
}
