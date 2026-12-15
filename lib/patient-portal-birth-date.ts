import { requiresGuardian } from './legal/legal-capacity';

/** PostgreSQL DATE values are calendar dates. Translate legacy timestamps only. */
export function portalBirthDate(value?: string | null): string {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' }) : '';
}

export function portalToday(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Budapest' });
}

export function validPortalBirthDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || value > portalToday()) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function portalRequiresGuardian(date: string): boolean {
  if (!validPortalBirthDate(date)) return false;
  // Compare calendar fields on both sides, including the day of the birthday.
  return requiresGuardian(date + 'T12:00:00', new Date(portalToday() + 'T12:00:00'));
}
