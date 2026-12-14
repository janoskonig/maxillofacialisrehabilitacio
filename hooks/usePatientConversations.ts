'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePatientInteractionRefresh } from '@/hooks/usePatientInteractionRefresh';
import { useSocket } from '@/contexts/SocketContext';
import { useToast } from '@/contexts/ToastContext';
import type { PatientThreadMessage } from './usePatientThread';

interface Preview {
  id?: string;
  senderType: 'doctor' | 'patient';
  message: string;
  createdAt: string | Date;
}

interface Conversation {
  id: string;
  name: string;
  lastMessage: Preview | null;
  unreadCount: number;
}

interface Options {
  portal?: boolean;
  viewerId: string | null;
  isAdmin?: boolean;
}

export function usePatientConversations({ portal = false, viewerId, isAdmin }: Options) {
  const { socket } = useSocket();
  const { showToast } = useToast();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController>();
  const known = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (!viewerId) return;
    request.current?.abort();
    const ctrl = request.current = new AbortController();
    try {
      const res = await fetch(portal ? '/api/patient-portal/conversations' : '/api/messages/conversations', {
        credentials: 'include', signal: ctrl.signal,
      });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (ctrl.signal.aborted) return;
      const list: Conversation[] = (data.conversations ?? []).map((row: {
        patientId: string; patientName: string; doctorId: string; doctorName: string;
        lastMessage?: Preview; unreadCount?: number;
      }) => ({
        id: portal ? row.doctorId : row.patientId,
        name: portal ? row.doctorName : row.patientName,
        lastMessage: row.lastMessage ?? null,
        unreadCount: row.unreadCount ?? 0,
      }));
      known.current = new Set(list.map(item => item.id));
      setConversations(list);
    } catch {
      if (!ctrl.signal.aborted) showToast('Hiba a beszélgetések betöltésekor', 'error');
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }, [portal, viewerId, showToast]);

  useEffect(() => {
    void refresh();
    return () => request.current?.abort();
  }, [refresh]);
  usePatientInteractionRefresh(refresh);

  const updatePreview = useCallback((message: PatientThreadMessage, name?: string | null) => {
    const incoming = message.senderType === (portal ? 'doctor' : 'patient');
    const id = portal ? (incoming ? message.senderId : message.recipientDoctorId) : message.patientId;
    if (!id) return;
    if (!known.current.has(id) && !name) {
      void refresh();
      return;
    }
    known.current.add(id);
    // A GET that pre-dates a local update must not restore the old badge.
    request.current?.abort();
    setConversations(prev => {
      const item = prev.find(c => c.id === id);
      const last = item?.lastMessage;
      if (last && (last.id === message.id || +new Date(last.createdAt) > +new Date(message.createdAt))) return prev;
      return [{
        id, name: item?.name ?? name ?? '', lastMessage: message,
        unreadCount: (item?.unreadCount ?? 0) + (incoming && !message.readAt ? 1 : 0),
      }, ...prev.filter(c => c.id !== id)];
    });
  }, [portal, refresh]);

  const reduceUnread = useCallback((id: string, count: number) => {
    request.current?.abort();
    setConversations(prev => prev.map(item => item.id === id
      ? { ...item, unreadCount: Math.max(0, item.unreadCount - count) } : item));
  }, []);

  useEffect(() => {
    if (!socket || !viewerId || loading) return;
    const incoming = ({ patientId, message }: { patientId: string; message: PatientThreadMessage }) => {
      if (!message?.id || message.patientId !== patientId) return;
      if (portal && (patientId !== viewerId || (message.senderType === 'patient' && message.senderId !== viewerId))) return;
      if (!portal && !isAdmin && (message.senderType === 'patient'
        ? message.recipientDoctorId && message.recipientDoctorId !== viewerId
        : message.senderId !== viewerId)) return;
      updatePreview(message);
    };
    socket.on('new-message', incoming);
    return () => { socket.off('new-message', incoming); };
  }, [socket, viewerId, portal, isAdmin, loading, updatePreview]);

  return { conversations, loading, updatePreview, reduceUnread, refresh };
}
