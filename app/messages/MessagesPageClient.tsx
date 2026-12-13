'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { DoctorMessages } from '@/components/DoctorMessages';
import { PatientMessagesList } from '@/components/PatientMessagesList';
import { MessageCircle, Users } from 'lucide-react';
import { ChatCookieConsent } from '@/components/CookieConsent';
import { AppShell } from '@/components/layout/AppShell';
import { MessageSearchProvider } from '@/contexts/MessageSearchContext';
import { MessageSearchButton } from '@/components/messaging/MessageSearchButton';
import { useStaffSummaries } from '@/hooks/useStaffSummaries';

export default function MessagesPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [user, setUser] = useState<AuthUser | null>(null);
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

  useEffect(() => {
    if (user) return;
    const checkAuth = async () => {
      try {
        const user = await getCurrentUser();
        if (!user) {
          router.push('/login');
          return;
        }

        setUser(user);
      } catch (error) {
        console.error('Auth check error:', error);
        router.push('/login');
      } finally {
        setLoading(false);
      }
    };

    checkAuth();
  }, [router, user]);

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

  if (!user) {
    return null;
  }

  const channel = activeTab === 'doctor-doctor' ? 'doctor' : 'patient';
  return (
    <MessageSearchProvider preferredChannel={channel}>
      <AppShell
        title="Üzenetek"
        authenticatedUser={user}
        backTo="/"
        maxWidth="xl"
        chatViewport
        actions={<ChatCookieConsent />}
      >
        <MessageTabs activeTab={activeTab} switchTab={switchTab} />
        <div className="flex-1 min-w-0 min-h-0">
          {activeTab === 'doctor-doctor' && (
            <DoctorMessages key={linkedId} {...threadProps} />
          )}
          {activeTab === 'doctor-patient' && (
            <PatientMessagesList key={linkedId} {...threadProps} />
          )}
        </div>
      </AppShell>
    </MessageSearchProvider>
  );
}

type ChannelTab = 'doctor-doctor' | 'doctor-patient';

function MessageTabs({ activeTab, switchTab }: {
  activeTab: ChannelTab;
  switchTab: (tab: ChannelTab) => void;
}) {
  const { inbox: { summary } } = useStaffSummaries();
  const doctorDoctorUnreadCount = summary?.doctorUnread ?? 0;
  const doctorPatientUnreadCount = summary?.patientUnread ?? 0;
  return (
    <div className="chat-tabs shrink-0 flex items-center border-b border-gray-200 dark:border-gray-800">
      <nav className="flex flex-1 gap-1" aria-label="Üzenetek fülök">
        <button
          aria-pressed={activeTab === 'doctor-doctor'}
          onClick={() => switchTab('doctor-doctor')}
          className={`flex flex-1 sm:flex-none items-center justify-center gap-1 sm:gap-2 px-1 sm:px-4 min-h-11 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
            activeTab === 'doctor-doctor'
              ? 'text-medical-primary border-medical-primary'
              : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
          }`}
        >
          <Users className="hidden xs:block w-4 h-4" />
          Orvos-orvos
          {doctorDoctorUnreadCount > 0 && (
            <span className="px-1.5 py-0.5 text-xs font-semibold text-white bg-red-500 rounded-full">
              {doctorDoctorUnreadCount}
            </span>
          )}
        </button>
        <button
          aria-pressed={activeTab === 'doctor-patient'}
          onClick={() => switchTab('doctor-patient')}
          className={`flex flex-1 sm:flex-none items-center justify-center gap-1 sm:gap-2 px-1 sm:px-4 min-h-11 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
            activeTab === 'doctor-patient'
              ? 'text-medical-primary border-medical-primary'
              : 'text-gray-700 dark:text-gray-300 hover:text-medical-primary border-transparent hover:border-medical-primary'
          }`}
        >
          <MessageCircle className="hidden xs:block w-4 h-4" />
          Orvos-beteg
          {doctorPatientUnreadCount > 0 && (
            <span className="px-1.5 py-0.5 text-xs font-semibold text-white bg-red-500 rounded-full">
              {doctorPatientUnreadCount}
            </span>
          )}
        </button>
      </nav>
      <MessageSearchButton channel={activeTab === 'doctor-doctor' ? 'doctor' : 'patient'} />
    </div>
  );
}
