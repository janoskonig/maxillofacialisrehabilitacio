'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { OpeningWorkspace } from '@/components/treatment-flow/OpeningWorkspace';
import { CapacityPoolConfigManager } from '@/components/CapacityPoolConfigManager';
import { FlowNav } from '@/components/treatment-flow/FlowNav';
import { AppShell } from '@/components/layout/AppShell';

export default function TimeSlotsPage({ searchParams }: { searchParams: { slotId?: string; day?: string } }) {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    const checkAuth = async () => {
      const user = await getCurrentUser();
      if (!user) {
        router.push('/login');
        return;
      }

      const role = user.role;

      // Only fogpótlástanász and admin can access this page
      if (role !== 'fogpótlástanász' && role !== 'admin') {
        router.push('/');
        return;
      }

      setCurrentUser(user);
    };
    checkAuth();
  }, [router]);

  if (!currentUser) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-800/60 flex items-center justify-center">
        <p className="text-gray-500 dark:text-gray-400">Betöltés...</p>
      </div>
    );
  }

  return (
    <AppShell authenticatedUser={currentUser}
      title="Időablakok"
      backTo="/"
      maxWidth="full"
    >
      <FlowNav active="slots" canManageSlots canPlan={!currentUser.restrictedView} />
      <OpeningWorkspace key={JSON.stringify([searchParams.day, searchParams.slotId])}
        user={currentUser} slotId={searchParams.slotId} day={searchParams.day} canPlan={!currentUser.restrictedView} />
      {currentUser.role === 'admin' && !currentUser.restrictedView && <details className="card mt-5">
        <summary className="cursor-pointer font-semibold">Kapacitás beállításai</summary>
        <CapacityPoolConfigManager />
      </details>}
    </AppShell>
  );
}

