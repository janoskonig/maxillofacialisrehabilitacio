/** Minimal, in-memory scheduling data. One step is one indivisible planner visit. */
export interface FlowPatient {
  id: string;
  name: string;
  type: string;
  doctor: string;
  priority: number;
}

export type FlowScope = {
  teeth: string[];
  // Missing means unreviewed. An explicit empty list represents a shared step.
  prosthesisIds?: string[];
  jaw?: 'felso' | 'also' | 'mindketto' | null;
  readOnly?: boolean;
};

export interface FlowStep {
  scope?: FlowScope;
  id: string;
  patient: string;
  name: string;
  minutes: number;
  deps: string[];
  gap: number;
  completed: boolean;
  completedAt?: string;
  /** Mixed clinical history is immutable. A group can move as a unit only. */
  planLocked?: boolean;
  keepGroup?: boolean;
  /** A blocked visit may not receive even a manually added trial slot. */
  blocked?: boolean;
  /** Omit for unrestricted openings. Empty means there is no suitable slot. */
  eligibleSlots?: string[];
}

export interface FlowAppointment {
  /** Exact server timestamp for a real opening. Trial slots never have this. */
  startTime?: string;
  id: string;
  doctor: string;
  day: string;
  time: string;
  minutes: number;
  /** The source opening had no duration, so the calendar's default length was used. */
  durationInferred?: boolean;
  patient: string | null;
  locked: boolean;
}

export type Assignment = { step: string; appointment: string };
export interface FlowSnapshot {
  doctors: { id: string; name: string }[];
  patients: FlowPatient[];
  steps: FlowStep[];
  appointments: FlowAppointment[];
  assignments: Assignment[];
}

/** Treatment span, access, priority-weighted wait, chair utilization. */
export type Weights = [number, number, number, number];
export interface FlowMetrics {
  complete: number;
  total: number;
  avgSpan: number;
  avgWait: number;
  avgPriority: number;
  efficiency: number;
  losses: number[];
}

export type Schedule = { as: Assignment[]; m: FlowMetrics; key: string };
export interface FlowResult {
  frontier: Schedule[];
  recommended: Schedule | null;
  baseline: Schedule;
  maxCoverage: number;
}

export type RankedOpening = {
  s: FlowStep;
  p: FlowPatient;
  score: number;
  estimate: { finish: string | null; span: number | null };
};
