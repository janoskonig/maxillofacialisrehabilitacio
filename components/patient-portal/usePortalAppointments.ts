'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { useSocket } from '@/contexts/SocketContext';

export interface PortalAppointment {
  id: string;
  timeSlotId: string;
  offerId: string | null;
  startTime: string;
  previousStartTime?: string | null;
  cim: string | null;
  teremszam: string | null;
  dentistName: string | null;
  dentistEmail: string | null;
  appointmentStatus: string | null;
  approvalStatus: string | null;
  canCancel: boolean;
}

export function usePortalAppointments() {
  const { socket } = useSocket();
  const [appointments, setAppointments] = useState<PortalAppointment[]>([]);
  const latest = useRef(0);

  const loadAppointments = useCallback(async () => {
    const version = ++latest.current;
    const response = await fetch('/api/patient-portal/appointments', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = response.ok ? await response.json() : null;
    if (version === latest.current) {
      if (data) setAppointments(data.appointments || []);
      else if (response.status === 401) setAppointments([]);
    }
    return { ok: response.ok, status: response.status };
  }, []);

  const hasOpenOffer = appointments.some(a => a.approvalStatus === 'pending' &&
    !a.appointmentStatus && Date.parse(a.startTime) > Date.now());

  // A döntés e-mailből vagy egy másik megnyitott felületről is érkezhet.
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout>;
    const sync = () => {
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (!document.hidden) void loadAppointments().catch(() => { /* retry on next foreground refresh */ });
      }, 120);
    };
    // The first offer can arrive while there is nothing to poll yet.
    socket?.on('patient-interactions-changed', sync);
    socket?.on('connect', sync);
    const timer = hasOpenOffer ? window.setInterval(sync, 30_000) : undefined;
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      clearTimeout(pending);
      socket?.off('patient-interactions-changed', sync);
      socket?.off('connect', sync);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [hasOpenOffer, loadAppointments, socket]);

  return { appointments, loadAppointments };
}
