'use client';

import { createContext, useContext } from 'react';
import { useStaffTaskSummary } from './useStaffTaskSummary';
import { useStaffInboxSummary } from './useStaffInboxSummary';

type Summaries = {
  tasks: ReturnType<typeof useStaffTaskSummary>;
  inbox: ReturnType<typeof useStaffInboxSummary>;
};

export const StaffSummaries = createContext<Summaries | null>(null);

// The dashboard can also be rendered outside the staff shell.
export function useStaffSummaries() {
  const shared = useContext(StaffSummaries);
  const tasks = useStaffTaskSummary(!shared);
  const inbox = useStaffInboxSummary(!shared);
  return shared ?? { tasks, inbox };
}
