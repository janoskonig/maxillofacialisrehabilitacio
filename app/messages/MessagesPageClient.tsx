'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { DoctorMessages } from '@/components/DoctorMessages';
import { PatientMessagesList } from '@/components/PatientMessagesList';
import { MessageCircle, Users } from 'lucide-react';
import { AppShell } from '@/components/layout/AppShell';
import { MessageSearchProvider } from '@/contexts/MessageSearchContext';
import { MessageSearchButton } from '@/components/messaging/MessageSearchButton';
import { useStaffInboxSummary } from '@/hooks/useStaffInboxSummary';

export default function MessagesPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [authorized, setAuthorized] = useState(false);
  const [loading, setLoading] = useState(true);
  const tabs = searchParams.getAll('tab');
  const tab = tabs[0];
  const patientId = searchParams.get('patientId');
  const doctorId = searchParams.get('doctorId');
  const groupId = searchParams.get('groupId');
  const activeTab = tab === 'doctor-patient' || (!tab && patientId) ? 'doctor-patient' : 'doctor-doctor';
  // Több, egymásnak ellentmondó cél esetén maradjunk a listán.
  let linkedId: string | null = null;
  const targets = ['patientId', 'doctorId', 'groupId'].flatMap(key => searchParams.getAll(key));
  if (targets.length === 1 && tabs.length <= 1 && (!tab || tab === activeTab)) {
    if (activeTab === 'doctor-patient') linkedId = patientId;
    else if (doctorId) linkedId = `doc:${doctorId}`;
    else if (groupId) linkedId = `group:${groupId}`;
  }
  const { summary } = useStaffInboxSummary(authorized);
  const doctorDoctorUnreadCount = summary?.doctorUnread ?? 0;
  const doctorPatientUnreadCount = summary?.patientUnread ?? 0;

  useEffect(() => {
    const checkAuth = async () => {
      try {
        const user = await getCurrentUser();
        if (!user) {
          router.push('/login');
          return;
        }

        setAuthorized(true);
      } catch (error) {
        console.error('Auth check error:', error);
        router.push('/login');
      } finally {
        setLoading(false);
      }
    };

    checkAuth();
  }, [router]);

  const switchTab = (next: 'doctor-doctor' | 'doctor-patient') => {
    router.replace(`/messages?tab=${next}`, { scroll: false });
  };

  const threadProps = {
    initialConversationId: linkedId,
    onLeaveLinkedThread: linkedId ? () => switchTab(activeTab) : undefined,
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <div className="animate-pulse text-gray-500 dark:text-gray-400">Betöltés...</div>
      </div>
    );
  }

  if (!authorized) {
    return null;
  }

  return (
    <AppShell
      title="Üzenetek"
      backTo="/"
      maxWidth="xl"
      actions={<MessageSearchButton channel={activeTab === 'doctor-doctor' ? 'doctor' : 'patient'} />}
    >
      <MessageSearchProvider
        preferredChannel={activeTab === 'doctor-doctor' ? 'doctor' : 'patient'}
      >
        <div className="mb-4 border-b border-gray-200 dark:border-gray-800 overflow-x-auto scrollbar-hide">
          <nav className="flex gap-1 min-w-max" aria-label="Üzenetek fülök">
            <button
              onClick={() => switchTab('doctor-doctor')}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                activeTab === 'doctor-doctor'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <Users className="w-4 h-4" />
              Orvos-orvos
              {doctorDoctorUnreadCount > 0 && (
                <span className="px-2 py-0.5 text-xs font-semibold text-white bg-red-500 rounded-full">
                  {doctorDoctorUnreadCount}
                </span>
              )}
            </button>
            <button
              onClick={() => switchTab('doctor-patient')}
              className={`flex items-center gap-2 px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                activeTab === 'doctor-patient'
                  ? 'text-medical-primary border-medical-primary'
                  : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
              }`}
            >
              <MessageCircle className="w-4 h-4" />
              Orvos-beteg
              {doctorPatientUnreadCount > 0 && (
                <span className="px-2 py-0.5 text-xs font-semibold text-white bg-red-500 rounded-full">
                  {doctorPatientUnreadCount}
                </span>
              )}
            </button>
          </nav>
        </div>

        <div>
          {activeTab === 'doctor-doctor' && (
            <DoctorMessages key={linkedId} {...threadProps} />
          )}
          {activeTab === 'doctor-patient' && (
            <PatientMessagesList key={linkedId} {...threadProps} />
          )}
        </div>
      </MessageSearchProvider>
    </AppShell>
  );
}
