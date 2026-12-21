import { getDbPool } from '../db';

let queueSchemaReady: Promise<void> | null = null;

export async function ensureAdminNotificationQueueSchema(): Promise<void> {
  if (!queueSchemaReady) {
    queueSchemaReady = (async () => {
      const pool = getDbPool();
      // V2 installs its public queue and singleton in the owner migration.
      // Test schemas with their own search path retain the isolated setup below.
      const { rows } = await pool.query<{ managed: boolean }>(`
        SELECT current_database() ~ '^maxrehab_v2(_[a-z0-9]+_test)?$'
          AND current_schema() = 'public' AS managed
      `);
      if (rows[0]?.managed) {
        const ready = await pool.query(`
          SELECT s.last_sent_at, s.last_owner_sent_at
            FROM public.admin_notification_batch_state s
           WHERE s.id = 1
             AND EXISTS (
               SELECT 1 FROM pg_catalog.pg_index
                WHERE indexrelid='public.idx_admin_notif_pending_key'::regclass
                  AND indrelid='public.admin_notification_queue'::regclass
                  AND indisunique AND indisvalid AND indisready
             )
        `);
        if (ready.rowCount !== 1) throw new Error('V2 notification migration incomplete');
        return;
      }
      await pool.query(`
        CREATE TABLE IF NOT EXISTS admin_notification_queue (
          id SERIAL PRIMARY KEY,
          notification_type VARCHAR(50) NOT NULL,
          summary_text TEXT NOT NULL,
          detail_json JSONB NOT NULL DEFAULT '{}',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          processed BOOLEAN NOT NULL DEFAULT FALSE,
          processed_at TIMESTAMPTZ
        )
      `);
      await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_admin_notif_queue_unprocessed
          ON admin_notification_queue (processed, created_at)
          WHERE processed = FALSE
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS admin_notification_batch_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          last_sent_at TIMESTAMPTZ
        )
      `);
      // Existing installations initialise this queue lazily. Old pending rows
      // still address the whole admin list; direct notifications stay private.
      await pool.query(`
        ALTER TABLE admin_notification_queue
          ADD COLUMN IF NOT EXISTS pending_for text NOT NULL DEFAULT 'all',
          ADD COLUMN IF NOT EXISTS dedupe_key text
      `);
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_notif_pending_key
          ON admin_notification_queue (dedupe_key)
          WHERE processed = FALSE AND dedupe_key IS NOT NULL
      `);
      await pool.query(`
        ALTER TABLE admin_notification_batch_state
          ADD COLUMN IF NOT EXISTS last_owner_sent_at timestamptz
      `);
      await pool.query(`
        INSERT INTO admin_notification_batch_state (id, last_sent_at)
        VALUES (1, NULL)
        ON CONFLICT (id) DO NOTHING
      `);
    })().catch((error) => {
      // Allow retry on next call if initialization fails once.
      queueSchemaReady = null;
      throw error;
    });
  }

  await queueSchemaReady;
}
