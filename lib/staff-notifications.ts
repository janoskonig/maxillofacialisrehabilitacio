import type { AuthPayload } from '@/lib/auth-server';
import { getDbPool } from '@/lib/db';
import { getStaffPatientMessageScope } from '@/lib/messaging/patient-message-scope';

export type StaffNotification = {
  id: string;
  kind: 'task' | 'patient' | 'doctor';
  title: string;
  createdAt: string;
  count: number;
  unread: boolean;
  dueAt: string | null;
  taskType?: string;
};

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
};

const PER_KIND = 15;

function displayTitle(row: NotificationRow): string {
  const title = row.title?.trim();
  // Some older display names and automatically generated titles contain contact details.
  if (title && !/@|\d{3}[ .-]?\d{3}[ .-]?\d{3}/.test(title)) return title;
  if (row.kind === 'task') return 'Feladat';
  if (row.kind === 'patient') return 'Beteg';
  return row.id.startsWith('group:') ? 'Csoportos beszélgetés' : 'Munkatárs';
}

export async function getStaffNotifications(
  viewer: Pick<AuthPayload, 'userId' | 'role'>,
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
     )
     SELECT * FROM tasks
     UNION ALL
     SELECT * FROM patient_threads
     UNION ALL
     SELECT COALESCE(c.peer_id::text, 'group:' || c.group_id::text), 'doctor',
            COALESCE(u.doktor_neve, g.name), c.created_at, c.count, TRUE, NULL, NULL
       FROM colleague_threads c
       LEFT JOIN users u ON u.id = c.peer_id
       LEFT JOIN doctor_message_groups g ON g.id = c.group_id
     ORDER BY unread DESC, created_at DESC, kind, id`,
    [viewer.userId, PER_KIND + 1],
  );

  const items: StaffNotification[] = [];
  const more = { task: false, patient: false, doctor: false };
  const seen = { task: 0, patient: 0, doctor: 0 };
  for (const row of rows) {
    if (++seen[row.kind] > PER_KIND) {
      more[row.kind] = true;
      continue;
    }
    items.push({
      id: row.id,
      kind: row.kind,
      title: displayTitle(row),
      createdAt: row.created_at.toISOString(),
      count: row.count,
      unread: row.unread,
      dueAt: row.due_at?.toISOString() ?? null,
      ...(row.kind === 'task' && row.task_type ? { taskType: row.task_type } : {}),
    });
  }
  return { items, more };
}
