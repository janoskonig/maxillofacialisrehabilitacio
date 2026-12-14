'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { TreatmentPlanGantt } from '@/components/TreatmentPlanGantt';
import { CapacityForecastChart } from '@/components/charts/CapacityForecastChart';
import { IntakeWaitingList } from '@/components/widgets/IntakeRecommendationBadge';
import { ObstacleWaitingList } from '@/components/ObstacleWaitingList';
import { TreatmentPlannerLauncher } from '@/components/TreatmentPlannerLauncher';
import { AppShell } from '@/components/layout/AppShell';
import { BarChart3, ClipboardList, PauseCircle, TrendingUp } from 'lucide-react';

const tabs = [
  { id: 'waiting', label: 'Várólista', icon: ClipboardList },
  { id: 'obstacles', label: 'Akadályok', icon: PauseCircle },
  { id: 'timeline', label: 'Idővonal', icon: BarChart3 },
  { id: 'capacity', label: 'Kapacitás', icon: TrendingUp },
] as const;
type Tab = (typeof tabs)[number]['id'];

export default function TreatmentPlansPage() {
  const router = useRouter();
  const [user, setUser] = useState<(AuthUser & { restrictedView?: boolean }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>('waiting');

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (Array.from(query.keys()).some((key) => key.startsWith('tplan_'))) setActiveTab('timeline');
  }, []);

  useEffect(() => {
    getCurrentUser()
      .then((u) => {
        if (!u) {
          router.push('/login');
          return;
        }
        if (!['admin', 'beutalo_orvos', 'fogpótlástanász'].includes(u.role)) {
          router.push('/');
          return;
        }
        setUser(u);
      })
      .finally(() => setLoading(false));
  }, [router]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-medical-primary/20 border-t-medical-primary" />
      </div>
    );
  }

  if (!user) return null;

  return (
    <AppShell title="Kezelési tervek" backTo="/" maxWidth="xl">
      <div className="space-y-4">
        {user.role !== 'beutalo_orvos' && !user.restrictedView && <TreatmentPlannerLauncher />}
        <nav className="grid grid-cols-4 border-b border-gray-200 dark:border-gray-800 sm:flex" aria-label="Kezelési tervek nézetei">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={activeTab === id} onClick={() => setActiveTab(id)}
              className={`flex min-h-11 flex-col items-center justify-center gap-1 border-b-2 py-2 text-xs font-medium sm:flex-row sm:gap-2 sm:px-4 sm:py-3 sm:text-sm ${
                activeTab === id
                  ? 'border-medical-primary text-medical-primary dark:border-teal-300 dark:text-teal-300'
                  : 'border-transparent text-gray-700 hover:border-gray-300 dark:text-gray-300'
              }`}>
              <Icon className="h-4 w-4" aria-hidden />
              {label}
            </button>
          ))}
        </nav>
        {activeTab === 'waiting' && <IntakeWaitingList />}
        {activeTab === 'obstacles' && <ObstacleWaitingList />}
        {activeTab === 'timeline' && <TreatmentPlanGantt />}
        {activeTab === 'capacity' && <CapacityForecastChart />}
      </div>
    </AppShell>
  );
}
