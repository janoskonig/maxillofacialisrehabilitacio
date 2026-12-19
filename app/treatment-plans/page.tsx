'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { TreatmentPlanGantt } from '@/components/TreatmentPlanGantt';
import { CapacityForecastChart } from '@/components/charts/CapacityForecastChart';
import { IntakeWaitingList } from '@/components/widgets/IntakeRecommendationBadge';
import { ObstacleWaitingList } from '@/components/ObstacleWaitingList';
import { TreatmentPlannerLauncher } from '@/components/TreatmentPlannerLauncher';
import { buildWorklistUrl } from '@/lib/build-worklist-url';
import { AppShell } from '@/components/layout/AppShell';
import { ArrowLeft, GanttChart, ClipboardList, PauseCircle, TrendingUp } from 'lucide-react';
import type { TimelineEpisode } from '@/components/TreatmentPlanGantt/types';
import { FlowNav } from '@/components/treatment-flow/FlowNav';
import { FlowLoader } from '@/components/visit-plan/planner/flow/FlowWorkspace';
import { loadClinicSnapshot } from '@/components/visit-plan/planner/flow/clinic';

const tabs = [
  { id: 'timeline', label: 'Idővonal', icon: GanttChart },
  { id: 'waiting', label: 'Várólista', icon: ClipboardList },
  { id: 'obstacles', label: 'Akadályok', icon: PauseCircle },
  { id: 'capacity', label: 'Kapacitás', icon: TrendingUp },
] as const;
type Tab = (typeof tabs)[number]['id'];

export default function TreatmentPlansPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [linkFailed, setLinkFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>('timeline');

  const [group, setGroup] = useState<TimelineEpisode[]>([]);
  const load = useCallback((signal: AbortSignal) => loadClinicSnapshot(group, signal), [group]);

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
        const query = new URLSearchParams(window.location.search);
        if (!Array.from(query.keys()).some(key => key.startsWith('tplan_')) &&
            (query.has('scope') || u.restrictedView || u.role === 'beutalo_orvos')) setActiveTab('waiting');
        setUser(u);
      })
      .finally(() => setLoading(false));
  }, [router]);

  // Older bookmarks have an episode ID only. Resolve its owner after authentication.
  useEffect(() => {
    if (!user) return;
    const query = new URLSearchParams(window.location.search);
    const id = query.get('episodeId');
    if (!id) return;
    const controller = new AbortController();
    fetch('/api/episodes/' + encodeURIComponent(id), { credentials: 'include', signal: controller.signal })
      .then(async res => res.ok ? (await res.json()).episode : null)
      .then(episode => {
        if (controller.signal.aborted) return;
        if (episode?.id !== id || !episode.patientId) { setLinkFailed(true); return; }
        router.replace(buildWorklistUrl(episode.patientId, id, query.get('stepCode') || '',
          query.get('pool') || 'work', query.get('workPhaseId')));
      })
      .catch(() => { if (!controller.signal.aborted) setLinkFailed(true); });
    return () => controller.abort();
  }, [router, user]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-medical-primary/20 border-t-medical-primary" />
      </div>
    );
  }

  if (!user) return null;
  const canSelectPatients = user.role !== 'beutalo_orvos' && !user.restrictedView;

  return (
    <AppShell authenticatedUser={user} title="Kezelési tervek" backTo="/" maxWidth="full">
      <FlowNav active="plans" canManageSlots={user.role !== 'beutalo_orvos'} />
      {linkFailed && <p role="alert">A hivatkozott kezelés nem elérhető. Válasszon kezelést a tervezőben.</p>}
      {group.length > 0 && <>
        <button type="button" className="tf-btn mb-2" onClick={() => setGroup([])}><ArrowLeft />Vissza az idővonalhoz</button>
        <FlowLoader load={load} canEditScope={canSelectPatients} targets={user.restrictedView ? undefined : group} />
      </>}
      <div hidden={group.length > 0}>
        {canSelectPatients && <TreatmentPlannerLauncher />}
        <nav className="tf-tabs" aria-label="Kezelési tervek nézetei">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-pressed={activeTab === id} onClick={() => setActiveTab(id)}>
              <Icon aria-hidden />{label}
            </button>
          ))}
        </nav>
        {activeTab === 'waiting' && <IntakeWaitingList readOnly={!canSelectPatients} />}
        {activeTab === 'obstacles' && <ObstacleWaitingList />}
        {activeTab === 'timeline' && <TreatmentPlanGantt onOpenPlans={canSelectPatients ? setGroup : undefined} />}
        {activeTab === 'capacity' && <CapacityForecastChart />}
      </div>
    </AppShell>
  );
}
