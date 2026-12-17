import type { Pool } from 'pg';
import { databaseWritePaused } from './clinical-write-state';

export const WRITE_STOP_PG_CODE = 'PCL01';
export const WRITE_STOP_MESSAGE = 'A rendszer átmenetileg csak olvasható. A módosításokat nem mentettük.';

// These POSTs only start or end sessions. Registration creates patient records.
const sessionPosts = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/patient-portal/auth/check-patient',
  '/api/patient-portal/auth/request-link',
  '/api/patient-portal/auth/verify',
  '/api/patient-portal/auth/verify-email',
  '/api/patient-portal/auth/logout',
]);

// Legacy GETs (including Next's implicit HEAD) which write or cause external
// effects. Pure downloads remain available. Issuing a NEAK package persists it.
const sideEffectingReads = new Set([
  '/api/admin/daily-summary',
  '/api/admin/research-registry/quality-worker',
  '/api/analytics/calibrate-pathways',
  '/api/appointments/approve',
  '/api/appointments/reject',
  '/api/capacity/rebalance',
  '/api/feedback/triage/worker',
  '/api/google-calendar/callback',
  '/api/ohip14/reminders',
  '/api/patients/completeness-snapshot/record',
  '/api/patients/consent-reminders',
  '/api/patients/missing-data-reminders',
  '/api/patients/self-fill-reminders',
  '/api/push/reminders',
  '/api/scheduling/event-retention',
  '/api/scheduling/events-worker',
  '/api/scheduling/google-reconcile',
  '/api/scheduling/hold-expiry',
  '/api/scheduling/intent-expiry',
  '/api/scheduling/stuck-slot-reaper',
]);

export function requiresWriteAccess(method: string, pathname: string): boolean {
  let path: string;
  try {
    path = decodeURIComponent(pathname).replace(/\/{2,}/g, '/').replace(/\/$/, '');
  } catch {
    return true;
  }
  switch (method.toUpperCase()) {
    case 'OPTIONS':
      return false;
    case 'GET':
    case 'HEAD':
      return path.endsWith('/cron') || sideEffectingReads.has(path) ||
        /^\/api\/patients\/[^/]+\/(export-neak|generate-equity-request-pdf|generate-allergy-referral-docx)$/.test(path);
    case 'POST':
      return !sessionPosts.has(path);
    default:
      return true;
  }
}

export async function clinicalWritePaused(db?: Pick<Pool, 'query'>): Promise<boolean> {
  return process.env.PATIENT_CHART_READ_ONLY === 'true' || databaseWritePaused(db);
}
