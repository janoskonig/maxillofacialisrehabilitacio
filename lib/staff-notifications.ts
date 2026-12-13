import type { AuthPayload } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { getStaffPatientMessageScope } from '@/lib/messaging/patient-message-scope';

type InboxEntry = {
  id: string;
  kind: 'task' | 'patient' | 'doctor';
  title: string;
  createdAt: string;
  count: number;
  unread: boolean;
  dueAt: string | null;
  taskType?: string;
};

export type AppointmentNotification = Omit<InboxEntry, 'kind' | 'dueAt' | 'taskType'> & {
  kind: 'appointment';
  dueAt: null;
  appointmentId: string | null;
  eventType: 'booked' | 'changed' | 'cancelled';
  startTime: string;
  previousStartTime: string | null;
  seenAt: string | null;
  remindAt: string | null;
};

export type StaffNotification = InboxEntry | AppointmentNotification;

export type StaffNotifications = {
  items: StaffNotification[];
  more: Record<StaffNotification['kind'], boolean>;
};

type NotificationRow = {
  id: string;
  kind: StaffNotification['kind'];
  title: string | null;
  created_at: Date;
  count: number;
  unread: boolean;
  due_at: Date | null;
  task_type: string | null;
  appointment_id: string | null;
  event_type: AppointmentNotification['eventType'];
  start_time: Date;
  previous_start_time: Date | null;
  seen_at: Date | null;
  remind_at: Date | null;
};

const PER_KIND = 15;

type FeedOptions = { appointmentPage?: number; remindersOnly?: boolean };

function displayTitle(row: NotificationRow): string {
  const title = row.title?.trim();
  // Some older display names and automatically generated titles contain contact details.
  if (title && !/@|\d{3}[ .-]?\d{3}[ .-]?\d{3}/.test(title)) return title;
  if (row.kind === 'appointment') return 'Időpont';
  if (row.kind === 'task') return 'Feladat';
  if (row.kind === 'patient') return 'Beteg';
  return row.id.startsWith('group:') ? 'Csoportos beszélgetés' : 'Munkatárs';
}

export async function getStaffNotifications(
  viewer: Pick<AuthPayload, 'userId' | 'role'>,
  { appointmentPage = 0, remindersOnly = false }: FeedOptions = {},
): Promise<StaffNotifications> {
  // The shared patient scope uses $1 for the viewer. Admin scope applies only to
  // patient messages. Tasks, direct recipients and group reads are always personal.
  const scope = getStaffPatientMessageScope(viewer);
  const { rows } = await getDbPool().query<NotificationRow>(
    `WITH tasks AS (
       SELECT t.id::text, 'task' AS kind, t.title, t.created_at, 1 AS count,
              t.viewed_at IS NULL AS unread, t.due_at, t.task_type
         FROM user_tasks t
        WHERE t.assignee_kind = 'staff' AND t.assignee_user_id = $1::uuid AND t.status = 'open'
        ORDER BY unread DESC, t.created_at DESC, t.id
        LIMIT $2
     ), patient_threads AS (
       SELECT m.patient_id::text AS id, 'patient' AS kind, p.nev AS title,
              MAX(m.created_at) AS created_at, COUNT(*)::int AS count,
              TRUE AS unread, NULL::timestamptz AS due_at, NULL::text AS task_type
         FROM messages m
         JOIN patients p ON p.id = m.patient_id
        WHERE m.sender_type = 'patient' AND m.read_at IS NULL AND ${scope.where}
        GROUP BY m.patient_id, p.nev
        ORDER BY created_at DESC, m.patient_id
        LIMIT $2
     ), colleague_threads AS (
       SELECT dm.sender_id AS peer_id, NULL::uuid AS group_id,
              MAX(dm.created_at) AS created_at, COUNT(*)::int AS count
         FROM doctor_messages dm
        WHERE dm.group_id IS NULL AND dm.recipient_id = $1 AND dm.read_at IS NULL
        GROUP BY dm.sender_id
       UNION ALL
       SELECT NULL::uuid AS peer_id, dm.group_id,
              MAX(dm.created_at) AS created_at, COUNT(*)::int AS count
         FROM doctor_messages dm
        WHERE dm.group_id IS NOT NULL AND dm.sender_id <> $1
          AND EXISTS (
            SELECT 1 FROM doctor_message_group_participants gp
             WHERE gp.group_id = dm.group_id AND gp.user_id = $1
          )
          AND NOT EXISTS (
            SELECT 1 FROM doctor_message_reads r
             WHERE r.message_id = dm.id AND r.user_id = $1
          )
        GROUP BY dm.group_id
        ORDER BY created_at DESC, peer_id, group_id
        LIMIT $2
     ), inbox AS (
     SELECT * FROM tasks
     UNION ALL
     SELECT * FROM patient_threads
     UNION ALL
     SELECT COALESCE(c.peer_id::text, 'group:' || c.group_id::text), 'doctor',
            COALESCE(u.doktor_neve, g.name), c.created_at, c.count, TRUE, NULL, NULL
       FROM colleague_threads c
       LEFT JOIN users u ON u.id = c.peer_id
       LEFT JOIN doctor_message_groups g ON g.id = c.group_id
     ), calendar_entries AS (
       SELECT n.id::text, 'appointment' AS kind, p.nev AS title, n.created_at, 1 AS count,
              (n.seen_at IS NULL OR COALESCE(n.remind_at <= now(), false)) AS unread,
              NULL::timestamptz AS due_at, NULL::text AS task_type,
              a.id::text AS appointment_id, n.event_type, n.start_time,
              n.previous_start_time, n.seen_at, n.remind_at,
              CASE WHEN n.remind_at <= now() THEN n.remind_at ELSE n.created_at END AS activity
         FROM staff_appointment_notifications n
         LEFT JOIN patients p ON p.id = n.patient_id
         LEFT JOIN appointments a ON a.id = n.appointment_id AND a.patient_id = n.patient_id
           AND a.time_slot_id IN (SELECT id FROM available_time_slots WHERE start_time = n.start_time)
           AND a.appointment_status IS DISTINCT FROM 'cancelled_by_doctor'
           AND a.appointment_status IS DISTINCT FROM 'cancelled_by_patient'
        WHERE n.user_id = $1 AND (NOT $4::boolean OR n.remind_at > now())
        ORDER BY unread DESC, activity DESC, n.id
        LIMIT $2 OFFSET $3
     )
     SELECT i.*, NULL::text AS appointment_id, NULL::text AS event_type, NULL::timestamptz AS start_time,
            NULL::timestamptz AS previous_start_time, NULL::timestamptz AS seen_at,
            NULL::timestamptz AS remind_at, i.created_at AS activity
       FROM inbox i
     UNION ALL SELECT * FROM calendar_entries
     ORDER BY unread DESC, activity DESC, kind, id`,
    [viewer.userId, PER_KIND + 1, appointmentPage * PER_KIND, remindersOnly],
  );

  const items: StaffNotification[] = [];
  const more = { task: false, patient: false, doctor: false, appointment: false };
  const seen = { task: 0, patient: 0, doctor: 0, appointment: 0 };
  for (const row of rows) {
    if (++seen[row.kind] > PER_KIND) {
      more[row.kind] = true;
      continue;
    }
    const base = {
      id: row.id,
      title: displayTitle(row),
      createdAt: row.created_at.toISOString(),
      count: row.count,
      unread: row.unread,
    };
    if (row.kind === 'appointment') {
      items.push({
        ...base,
        kind: 'appointment',
        dueAt: null,
        appointmentId: row.event_type === 'cancelled' ? null : row.appointment_id,
        eventType: row.event_type,
        startTime: row.start_time.toISOString(),
        previousStartTime: row.previous_start_time?.toISOString() ?? null,
        seenAt: row.seen_at?.toISOString() ?? null,
        remindAt: row.remind_at?.toISOString() ?? null,
      });
      continue;
    }
    items.push({
      ...base,
      kind: row.kind,
      dueAt: row.due_at?.toISOString() ?? null,
      ...(row.kind === 'task' && row.task_type ? { taskType: row.task_type } : {}),
    });
  }
  return { items, more };
}
