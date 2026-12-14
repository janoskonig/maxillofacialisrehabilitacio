/** A clinical day can be known without knowing the time. Never invent clock times for these entries. */
export interface ToothEvent {
  id: string;
  teeth: number[];
  day: string;
  at?: string;
  recordedAt?: string;
  title: string;
  kind: 'status' | 'treatment' | 'visit' | 'plan' | 'device';
  detail?: string;
  note?: string;
  source?: string;
  before?: string;
  after?: string;
  replaced?: boolean;
}

const stamp = (value?: string) => value ? Date.parse(value) || 0 : 0;
export function newestFirst(a: ToothEvent, b: ToothEvent) {
  return b.day.localeCompare(a.day) || stamp(b.at) - stamp(a.at)
    || stamp(b.recordedAt) - stamp(a.recordedAt) || b.id.localeCompare(a.id);
}
