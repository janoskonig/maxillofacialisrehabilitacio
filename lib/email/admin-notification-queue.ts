import addressparser from 'nodemailer/lib/addressparser';
import { isNotificationOwner, NOTIFICATION_OWNER_EMAIL, notificationWindow } from '../notification-window';
import { ensureAdminNotificationQueueSchema } from './notification-queue-schema';
import { getDbPool } from '../db';
import { clinicalWritePaused } from '../clinical-write-stop';
import { sendEmail } from './config';
import { formatDateForEmail, formatDateForEmailShort, getBaseUrlForEmail } from './templates';
import {
  buildAdminDigestText,
  notificationTypeLabel,
  renderAdminDigestHtml,
  type DigestNotification,
} from './admin-digest-render';

function escapeHtmlForEmail(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Aktív admin + opcionális SMTP_REPLY_TO — értesítésekhez (digest, BCC). */
export async function getAdminNotificationRecipients(): Promise<string[]> {
  const pool = getDbPool();
  const { rows: admins } = await pool.query<{ email: string }>(
    "SELECT email FROM users WHERE role = 'admin' AND active = true"
  );
  const raw = [...admins.map(admin => admin.email), process.env.SMTP_REPLY_TO ?? ''];
  const recipients = raw.flatMap(value => addressparser(value, { flatten: true }))
    .map(item => item.address.trim().toLowerCase()).filter(Boolean);
  return Array.from(new Set(recipients));
}

function renderSingleAdminNotificationHtml(
  notificationType: string,
  summaryText: string,
  createdAt: Date
): string {
  const label = notificationTypeLabel(notificationType);
  const time = formatDateForEmailShort(createdAt);
  const safeSummary = escapeHtmlForEmail(summaryText);
  return `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb; margin-bottom: 4px;">${escapeHtmlForEmail(label)}</h2>
      <p style="color: #6b7280; font-size: 14px; margin-top: 0;">${time}</p>
      <p>Kedves adminisztrátor,</p>
      <p style="color: #374151; font-size: 15px;">${safeSummary}</p>
      <p style="margin-top: 24px; color: #6b7280; font-size: 13px;">
        Ez egy automatikus értesítés. A részletekért kérjük, jelentkezzen be a rendszerbe.
      </p>
    </div>
  `;
}

function adminNotificationImmediateEnabled(): boolean {
  const v = process.env.ADMIN_NOTIFICATION_IMMEDIATE?.trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

/** Minimális idő két összegyűjtő admin email között (óra). 0 = nincs szünet. */
function adminNotificationBatchIntervalHours(): number {
  const raw = process.env.ADMIN_NOTIFICATION_BATCH_INTERVAL_HOURS?.trim();
  if (raw === '' || raw === undefined) return 3;
  const n = Number.parseFloat(raw);
  if (Number.isNaN(n) || n < 0) return 3;
  return n;
}

/**
 * Alapértelmezés: minden típus csak az összegyűjtő batch emailben megy ki (min. 3 óra, lásd ADMIN_NOTIFICATION_BATCH_INTERVAL_HOURS).
 * Azonnali per-típus küldés: ADMIN_NOTIFICATION_IMMEDIATE=true (minden) vagy ADMIN_NOTIFICATION_IMMEDIATE_EXTRA (vesszővel típusok).
 */
const DEFAULT_IMMEDIATE_NOTIFICATION_TYPES = new Set<string>();

function adminNotificationTypeSendsImmediately(notificationType: string): boolean {
  if (adminNotificationImmediateEnabled()) {
    return true;
  }
  const typeNorm = notificationType.trim().toLowerCase();
  if (DEFAULT_IMMEDIATE_NOTIFICATION_TYPES.has(typeNorm)) {
    return true;
  }
  const extra = process.env.ADMIN_NOTIFICATION_IMMEDIATE_EXTRA?.trim();
  if (!extra) {
    return false;
  }
  const extraSet = new Set(
    extra
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  return extraSet.has(typeNorm);
}

/**
 * Sorba írja az eseményt. Alapból csak batch (/api/admin/daily-summary, min. 3 óra); azonnali:
 * ADMIN_NOTIFICATION_IMMEDIATE vagy ADMIN_NOTIFICATION_IMMEDIATE_EXTRA.
 * Sikertelen azonnali küldésnél a sor marad feldolgozatlanul a batch számára.
 */
export async function queueAdminNotification(
  notificationType: string,
  summaryText: string,
  detailJson: Record<string, any> = {}
): Promise<void> {
  try {
    if (await clinicalWritePaused()) return;
    await ensureAdminNotificationQueueSchema();
    const pool = getDbPool();
    const { rows } = await pool.query<{ id: number; created_at: Date }>(
      `INSERT INTO admin_notification_queue (notification_type, summary_text, detail_json)
       VALUES ($1, $2, $3)
       RETURNING id, created_at`,
      [notificationType, summaryText, JSON.stringify(detailJson)]
    );
    const row = rows[0];
    if (!row) {
      return;
    }

    if (!adminNotificationTypeSendsImmediately(notificationType)) {
      return;
    }

    await deliverNotifications({ immediateId: row.id });
  } catch (error) {
    console.error('[AdminNotifQueue] Queue or immediate delivery failed:', error);
  }
}

export type AdminDailySummaryResult = {
  sent: boolean;
  count: number;
  reason: 'queue_empty' | 'no_recipients' | 'sent' | 'throttled' | 'quiet_hours' | 'dry_run' | 'busy' | 'read_only';
};

type DeliveryOptions = { immediateId?: number; bypassMinInterval?: boolean };
type Audience = 'owner' | 'others';
type BatchState = { last_sent_at: Date | null; last_owner_sent_at: Date | null };

function digestContent(rows: DigestNotification[]) {
  const oldest = new Date(rows[0].created_at);
  const newest = new Date(rows[rows.length - 1].created_at);
  const periodText = `${formatDateForEmail(oldest)} – ${formatDateForEmail(newest)}`;
  return {
    subject: `Aktivitás — ${rows.length} értesítés · Maxillofaciális Rehabilitáció`,
    html: renderAdminDigestHtml(rows, { periodText, appUrl: getBaseUrlForEmail() }),
    text: buildAdminDigestText(rows, { periodText }),
  };
}

/**
 * Each audience commits independently. A row starts as 'all', becomes 'owner'
 * or 'others' after a partial delivery, and is processed only after the last
 * successful delivery. 'personal' rows never go to the shared admin list.
 */
async function deliverAudience(
  audience: Audience,
  admins: string[],
  options: DeliveryOptions,
): Promise<AdminDailySummaryResult> {
  const owner = audience === 'owner';
  const ownerIsAdmin = admins.some(isNotificationOwner);
  const others = admins.filter(email => !isNotificationOwner(email));
  const recipients = owner ? [NOTIFICATION_OWNER_EMAIL] : others;
  if (!recipients.length) return { sent: false, count: 0, reason: 'no_recipients' };
  const window = notificationWindow();
  if (owner && !window) return { sent: false, count: 0, reason: 'quiet_hours' };

  const scopes = !owner ? ['all', 'others'] : ownerIsAdmin ? ['all', 'owner', 'personal'] : ['personal'];
  const remaining = owner ? (others.length ? 'others' : null) : (ownerIsAdmin ? 'owner' : null);
  const client = await getDbPool().connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    // Immediate sends lock only their own row. Concurrent cron invocations skip
    // an active batch rather than waiting with a second SMTP submission ready.
    const state = options.immediateId ? null : (await client.query<BatchState>(
      'SELECT last_sent_at, last_owner_sent_at FROM admin_notification_batch_state WHERE id = 1 FOR UPDATE SKIP LOCKED'
    )).rows[0];
    if (!options.immediateId && !state) return { sent: false, count: 0, reason: 'busy' };

    const { rows } = await client.query<DigestNotification>(
      `SELECT id, notification_type, summary_text, created_at, detail_json,
              pending_for = 'personal' AS personal
         FROM admin_notification_queue
        WHERE processed = FALSE AND pending_for = ANY($1::text[])
          AND ($2::int IS NULL OR id = $2)
        ORDER BY created_at, id
        FOR UPDATE SKIP LOCKED`,
      [scopes, options.immediateId ?? null],
    );
    const count = rows.length;
    if (!count) return { sent: false, count, reason: 'queue_empty' };

    // The first run after a break drains all pending items, even if a long
    // normal batching interval is configured or the 08:00 run was missed.
    const lastSent = owner ? state?.last_owner_sent_at : state?.last_sent_at;
    const beforeOpening = owner && window && new Date(rows[0].created_at).getTime() < window.startsAt;
    if (options.immediateId && beforeOpening) return { sent: false, count, reason: 'quiet_hours' };
    if (!options.bypassMinInterval && !beforeOpening && lastSent &&
        Date.now() - new Date(lastSent).getTime() < adminNotificationBatchIntervalHours() * 3_600_000) {
      return { sent: false, count, reason: 'throttled' };
    }

    const first = rows[0];
    const content = options.immediateId ? {
      subject: `${notificationTypeLabel(first.notification_type)} — Maxillofaciális Rehabilitáció`,
      html: renderSingleAdminNotificationHtml(first.notification_type, first.summary_text, new Date(first.created_at)),
    } : digestContent(rows);
    let skipped: 'dry_run' | 'quiet_hours' | undefined;
    await sendEmail({
      ...content,
      to: recipients,
      emailType: 'admin_notification_queue',
      onSkipped: reason => { skipped = reason === 'dry_run' ? 'dry_run' : 'quiet_hours'; },
    });
    if (skipped) return { sent: false, count, reason: skipped };

    await client.query(
      `UPDATE admin_notification_queue
          SET processed = pending_for <> 'all' OR $2::text IS NULL,
              processed_at = CASE WHEN pending_for <> 'all' OR $2::text IS NULL THEN NOW() END,
              pending_for = CASE WHEN pending_for = 'all' THEN COALESCE($2, pending_for) ELSE pending_for END
        WHERE id = ANY($1::int[])`,
      [rows.map(row => row.id), remaining],
    );
    if (!options.immediateId) {
      await client.query(owner
        ? 'UPDATE admin_notification_batch_state SET last_owner_sent_at = NOW() WHERE id = 1'
        : 'UPDATE admin_notification_batch_state SET last_sent_at = NOW() WHERE id = 1');
    }
    await client.query('COMMIT');
    committed = true;
    return { sent: true, count, reason: 'sent' };
  } finally {
    // Includes no-op returns, a window closing during rendering, and SMTP failure.
    if (!committed) await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

async function deliverNotifications(options: DeliveryOptions): Promise<AdminDailySummaryResult> {
  const admins = await getAdminNotificationRecipients();
  const results: AdminDailySummaryResult[] = [];
  let failure: unknown;
  for (const audience of ['owner', 'others'] as const) {
    try {
      results.push(await deliverAudience(audience, admins, options));
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  return results.find(result => result.sent) ??
    results.find(result => result.reason !== 'queue_empty' && result.reason !== 'no_recipients') ??
    results.find(result => result.reason === 'queue_empty') ?? results[0];
}

export async function sendAdminDailySummary(
  options: { bypassMinInterval?: boolean } = {},
): Promise<AdminDailySummaryResult> {
  if (await clinicalWritePaused()) return { sent: false, count: 0, reason: 'read_only' };
  await ensureAdminNotificationQueueSchema();
  return deliverNotifications(options);
}
