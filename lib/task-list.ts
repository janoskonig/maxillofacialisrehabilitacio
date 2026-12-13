export interface PersonalTask {
  id: string;
  taskType: string;
  title: string;
  description?: string | null;
  patientId?: string | null;
  patientName?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  dueAt?: string | null;
  viewedAt?: string | null;
  completedAt?: string | null;
}

export const taskTypes: Record<string, string> = {
  manual: 'Kézi feladat',
  document_upload: 'Dokumentum',
  meeting_action: 'Konzílium és kezelés',
  staff_registration_review: 'Regisztráció',
  ohip14: 'OHIP-14',
  missing_data: 'Hiányzó adat',
};

export function taskSource(task: PersonalTask) {
  if (task.taskType === 'meeting_action') {
    if (task.metadata?.source === 'work_phase') return 'Munkafázis';
    if (task.metadata?.source === 'tooth_treatment') return 'Fogkezelés';
    return 'Konzílium';
  }
  return taskTypes[task.taskType] ?? 'Egyéb feladat';
}

export const taskGroups = {
  late: 'Lejárt',
  today: 'Ma esedékes',
  future: 'Később',
  undated: 'Határidő nélkül',
  done: 'Lezárt az elmúlt 30 napban',
};
export type TaskGroup = keyof typeof taskGroups;

const timeZone = 'Europe/Budapest';
const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone });
const clock = new Intl.DateTimeFormat('hu-HU', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const shortDate = new Intl.DateTimeFormat('hu-HU', { timeZone, month: 'short', day: 'numeric' });

export function taskTime(value: string, now: number) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '';
  const day = localDay.format(d);
  const today = localDay.format(now);
  if (day === today) return 'Ma ' + clock.format(d);
  const year = day.slice(0, 4);
  return (year === today.slice(0, 4) ? '' : year + '. ') + shortDate.format(d) + ' ' + clock.format(d);
}

export function taskGroup(task: PersonalTask, now: number): TaskGroup {
  if (task.completedAt) return 'done';
  const due = Date.parse(task.dueAt ?? '');
  if (!Number.isFinite(due)) return 'undated';
  if (due < now) return 'late';
  return localDay.format(due) === localDay.format(now) ? 'today' : 'future';
}

function normalize(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function groupTasks(tasks: PersonalTask[], search: string, type: string, now: number) {
  const buckets: Record<TaskGroup, PersonalTask[]> = { late: [], today: [], future: [], undated: [], done: [] };
  const terms = normalize(search.trim()).split(/\s+/).filter(Boolean);
  for (const task of tasks) {
    if (type && type !== task.taskType) continue;
    if (terms.length) {
      const match = normalize([task.title, task.patientName, task.description, taskSource(task)].join(' '));
      if (!terms.every(term => match.includes(term))) continue;
    }
    buckets[taskGroup(task, now)].push(task);
  }
  return (Object.keys(buckets) as TaskGroup[]).filter(key => buckets[key].length).map(key => {
    const rows = buckets[key];
    rows.sort((a, b) => {
      if (key === 'done') return Date.parse(b.completedAt!) - Date.parse(a.completedAt!);
      if (key !== 'undated') {
        const delta = Date.parse(a.dueAt!) - Date.parse(b.dueAt!);
        if (delta) return delta;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
    return { key, rows };
  });
}
