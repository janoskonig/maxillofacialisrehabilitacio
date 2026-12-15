'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { getCurrentUser, type AuthUser } from '@/lib/auth';

// Pages that already checked access pass their identity to AppShell. Standalone
// components outside a shell can still load it, sharing the in-flight request.
export const StaffUserContext = createContext<AuthUser | null | undefined>(undefined);

export function useStaffUser() {
  const shared = useContext(StaffUserContext);
  const [standalone, setStandalone] = useState<AuthUser | null>(null);
  useEffect(() => {
    if (shared !== undefined) return;
    let active = true;
    getCurrentUser().then(user => { if (active) setStandalone(user); });
    return () => { active = false; };
  }, [shared]);
  return shared === undefined ? standalone : shared;
}
