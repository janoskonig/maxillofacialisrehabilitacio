/**
 * Forecast API types — shared between batch API, aggregate, and intake.
 */

export interface EpisodeForecastItem {
  status: 'ready' | 'blocked';
  assumptions: string[];
  remainingVisitsP50?: number;
  remainingVisitsP80?: number;
  completionWindowStart?: string;
  completionWindowEnd?: string;
  stepCode?: string;
  nextStepWindow?: { start: string; end: string };
}

export interface EpisodeForecastBatchResponse {
  forecasts: Record<string, EpisodeForecastItem>;
  meta: {
    serverNow: string;
    fetchedAt: string;
    timezone: 'Europe/Budapest';
    dateDomain: 'TIMESTAMPTZ_INCLUSIVE';
    episodeCountRequested: number;
    episodeCountReturned: number;
    limit: 100;
    limitApplied: boolean;
  };
}

export interface DoctorWipForecast {
  providerId: string | null;
  providerName: string | null;
  providerEmail: string | null;
  wipCount: number;
  wipCompletionP50Max: string | null;
  wipCompletionP80Max: string | null;
  wipVisitsRemainingP50Sum: number;
  wipVisitsRemainingP80Sum: number;
  /** Ha nincs hozzárendelt orvos: a kapcsolódó betegek nevei (egyedi, ABC). */
  unassignedPatientNames?: string[];
}

export interface ForecastAggregateResponse {
  wipCount: number;
  wipCompletionP50Max: string | null;
  wipCompletionP80Max: string | null;
  wipVisitsRemainingP50Sum: number;
  wipVisitsRemainingP80Sum: number;
  byDoctor: DoctorWipForecast[];
  meta: {
    serverNow: string;
    fetchedAt: string;
    timezone: 'Europe/Budapest';
    dateDomain: 'TIMESTAMPTZ_INCLUSIVE';
    queryEcho: { horizonDays: number };
    episodeCountIncluded: number;
  };
}

/** Both dates are Budapest calendar dates, not appointment timestamps. */
export interface IntakeEstimate {
  minDays: number;
  maxDays: number;
  earliest: string;
  latest: string;
}

export interface IntakeEntry {
  patientId: string;
  version: string;
}

export interface IntakeListPatient extends IntakeEntry {
  patientName: string;
  waitingSince: string | null;
  providerName: string | null;
}

export interface IntakeQueueRow extends IntakeListPatient {
  rank: number;
  estimate: IntakeEstimate | null;
}

export interface IntakeCompletedRow extends IntakeListPatient {
  markedAt: string;
}

export const MAX_INTAKE_SELECTION = 100;

export type IntakeViewMode = 'PERSONAL' | 'TEAM';

export interface IntakeRecommendationResponse {
  /** The scope of the hypothetical new patient. The queue is shared. */
  viewMode: IntakeViewMode;
  canUsePersonal: boolean;
  today: string;
  doctorCount: number;
  parallelPerDoctor: number;
  minWeeks: number;
  maxWeeks: number;
  activeCount: number;
  overdueCount: number;
  bookedCount: number;
  blockedCount: number;
  waitingCount: number;
  estimate: IntakeEstimate | null;
  /** Present only on an explicit, authorized detail request. */
  rows?: IntakeQueueRow[];
  completedRows?: IntakeCompletedRow[];
}
