'use client';

import { useEffect } from 'react';
import { useSocket } from '@/contexts/SocketContext';
import { useChatRefresh } from '@/hooks/useChatState';

/** A single transaction may close one offer, add a receipt and open another.
 * Read the resulting thread through the authenticated API once per burst.
 * A connected socket can outlive a database listener, so retain a slow poll. */
export function usePatientInteractionRefresh(refresh: () => void) {
  const { socket, isConnected } = useSocket();
  useChatRefresh(isConnected, refresh);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const sync = () => { if (!document.hidden) refresh(); };
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, 120);
    };
    socket?.on('patient-interactions-changed', changed);
    const poll = isConnected ? window.setInterval(sync, 60_000) : undefined;
    return () => {
      socket?.off('patient-interactions-changed', changed);
      clearTimeout(timer);
      window.clearInterval(poll);
    };
  }, [socket, isConnected, refresh]);
}
