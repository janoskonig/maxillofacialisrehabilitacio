'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { TimeSlotsManager } from '@/components/TimeSlotsManager';
import { CapacityPoolConfigManager } from '@/components/CapacityPoolConfigManager';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';

export default function TimeSlotsPage() {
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
      title="Időpontok kezelése"
      backTo="/"
      maxWidth="xl"
      actions={<Link className="btn-secondary" href="/calendar">Naptár</Link>}
    >
      <div className="space-y-6">
          {/* Időablak-kezelő */}
          <section className="space-y-3">
            <h2 className="text-heading-4 text-gray-900 dark:text-gray-100">Foglalható időablakok</h2>
            <div className="card p-4 md:p-6">
              <TimeSlotsManager />
            </div>
          </section>

          {/* Kapacitás-pool — csak admin */}
          {currentUser.role === 'admin' && (
            <section className="space-y-3">
              <h2 className="text-heading-4 text-gray-900 dark:text-gray-100">Kapacitás-pool beállítás</h2>
              <CapacityPoolConfigManager />
            </section>
          )}
        </div>
    </AppShell>
  );
}

