import { format, parseISO } from 'date-fns';
import type { Patient } from '@/lib/types';

export function civilDay(date: Date | null): string {
  return date ? format(date, 'yyyy-MM-dd') : '';
}

/** parseISO keeps date-only strings at local midnight, including west of UTC. */
export function calendarDate(day?: string | null): Date | null {
  return day ? parseISO(day) : null;
}

export function hasReferral(patient?: Partial<Patient> | null): boolean {
  return !!(patient?.beutaloOrvos || patient?.beutaloIntezmeny || patient?.beutaloIndokolas);
}

export function formatPatientPhone(value: string): string {
  const clean = value.trim().replace(/[\s()-]/g, '');
  if (!clean || ['+', '0', '00', '003', '+3'].includes(clean)) return clean;
  if (clean.startsWith('+')) return clean;
  if (clean.startsWith('0036')) return '+' + clean.slice(2);
  if (clean.startsWith('06')) return '+36' + clean.slice(2);
  if (/^36\d{8,9}$/.test(clean)) return '+' + clean;
  return '+36' + clean;
}
