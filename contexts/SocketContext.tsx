'use client';

import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import { usePathname } from 'next/navigation';
import { useMemo } from 'react';
import { ChatMemory, createChatMemory } from '@/hooks/useChatState';

interface SocketContextType {
  socket: Socket | null;
  isConnected: boolean;
  joinRoom: (patientId: string) => void;
  leaveRoom: (patientId: string) => void;
}

const SocketContext = createContext<SocketContextType>({
  socket: null,
  isConnected: false,
  joinRoom: () => {},
  leaveRoom: () => {},
});

const PUBLIC_PATHS = ['/login', '/register', '/forgot-password', '/reset-password', '/privacy', '/privacy-hu', '/terms', '/terms-hu'];

export function SocketProvider({ children }: { children: ReactNode }) {
  const path = usePathname() ?? '';
  const isPublic = !path || PUBLIC_PATHS.some(p => path === p || path.startsWith(p + '/')) ||
    path === '/patient-portal' || path.startsWith('/patient-portal/auth');
  const mode = isPublic ? null : path.startsWith('/patient-portal/') ? 'patient' : 'doctor';
  const [logoutVersion, setLogoutVersion] = useState(0);
  const memory = useMemo(() => createChatMemory(), [mode, logoutVersion]);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  useEffect(() => {
    setSocket(null);
    setIsConnected(false);
    if (!mode) return;
    let cancelled = false;
    let client: Socket | undefined;
    let retry: ReturnType<typeof setTimeout>;
    let refresh: ReturnType<typeof setTimeout>;
    const clearRefresh = () => clearTimeout(refresh);
    const scheduleRefresh = () => {
      clearRefresh();
      refresh = setTimeout(() => {
        if (!document.hidden) window.dispatchEvent(new Event('staff-inbox-changed'));
      }, 800);
    };
    const close = () => {
      cancelled = true;
      clearTimeout(retry);
      clearRefresh();
      client?.io.off('reconnect', scheduleRefresh);
      client?.removeAllListeners();
      client?.disconnect();
      setSocket(null);
      setIsConnected(false);
    };
    const logout = () => { close(); setLogoutVersion(v => v + 1); };
    window.addEventListener('chat-logout', logout);
    window.addEventListener('staff-inbox-changed', clearRefresh);
    // A hitelesítést a szerver végzi a kiválasztott felület sütijével.
    // Az útvonal csak a szerepkört választja ki, felhasználóazonosítót nem ad.
    void import('socket.io-client').then(({ io }) => {
      if (cancelled) return;
      client = io(process.env.NEXT_PUBLIC_BASE_URL || window.location.origin, {
        path: '/socket.io', transports: ['websocket', 'polling'],
        withCredentials: true, auth: { mode },
      });
      setSocket(client);
      if (mode === 'doctor') {
        // A rögtön elolvasott üzenet nyugtája kiváltja a külön frissítést.
        client.on('new-message', scheduleRefresh);
        client.on('patient-interactions-changed', scheduleRefresh);
        client.on('new-doctor-message', scheduleRefresh);
        client.io.on('reconnect', scheduleRefresh);
      }
      client.on('connect', () => setIsConnected(true));
      client.on('disconnect', () => setIsConnected(false));
      client.on('connect_error', () => {
        setIsConnected(false);
        if (!client?.active && !cancelled) {
          clearTimeout(retry);
          retry = setTimeout(() => client?.connect(), 15000);
        }
      });
    }).catch(() => { if (!cancelled) setIsConnected(false); });
    return () => {
      window.removeEventListener('chat-logout', logout);
      window.removeEventListener('staff-inbox-changed', clearRefresh);
      close();
    };
  }, [mode]);

  const joinRoom = useCallback((patientId: string) => {
    if (socket && isConnected) {
      socket.emit('join-room', { patientId });
    }
  }, [socket, isConnected]);

  const leaveRoom = useCallback((patientId: string) => {
    if (socket && isConnected) {
      socket.emit('leave-room', { patientId });
    }
  }, [socket, isConnected]);

  return (
    <SocketContext.Provider value={{ socket, isConnected, joinRoom, leaveRoom }}>
      <ChatMemory.Provider value={memory}>{children}</ChatMemory.Provider>
    </SocketContext.Provider>
  );
}

export function useSocket() {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error('useSocket must be used within SocketProvider');
  }
  return context;
}
