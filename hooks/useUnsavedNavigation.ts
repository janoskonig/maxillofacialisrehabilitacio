'use client';

import { useEffect, useRef } from 'react';
import { guardDraftHistory } from './guardDraftHistory';
import { useToast } from '@/contexts/ToastContext';

type Guard = {
  dirty: boolean;
  beforeLeave?: () => Promise<boolean>;
  saving?: boolean;
  message?: string;
  /** SPA navigation after confirmation. Defaults to a full same-origin navigation. */
  navigate?: (href: string) => void;
};

type Entry = Guard & ReturnType<typeof useToast>;
const mounted = new Set<{ current: Entry }>();
let pending: Promise<boolean> | null = null;
let leaving = false;
let unguardHistory: (() => void) | null = null;

function states() {
  return Array.from(mounted, ref=>ref.current);
}

/** Also use this for imperative route changes, such as a command palette selection. */
let checking = false;

export async function canNavigateAway(): Promise<boolean> {
  if (checking) return false;
  checking = true;
  try {
    for (const guard of states()) {
      if (guard.beforeLeave && (guard.dirty || guard.saving) && !await guard.beforeLeave()) return false;
    }
    return await checkRemainingForms();
  } finally {
    checking = false;
  }
}

async function checkRemainingForms(): Promise<boolean> {
  const active = states().filter(g => !g.beforeLeave);
  const busy = active.find(g=>g.saving);
  if (busy) {
    busy.showToast('A mentés még folyamatban van. Várd meg a befejezését.', 'info');
    return false;
  }
  const dirty = active.find(g=>g.dirty);
  if (!dirty) return true;
  // A second click must not open another dialog or start a competing navigation.
  if (pending) return false;
  pending = dirty.confirm(dirty.message ?? 'Elveted a nem mentett módosításokat és továbblépsz?', {
    title: 'Nem mentett módosítások', type: 'warning', confirmText: 'Elvetés és továbblépés', cancelText: 'Maradok',
  });
  try {
    return await pending && !states().some(g=>g.saving && !g.beforeLeave);
  } finally {
    pending = null;
  }
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (leaving || !states().some(g=>g.dirty||g.saving)) return;
  event.preventDefault();
  event.returnValue = '';
}

function intercept(event: MouseEvent) {
  if (event.defaultPrevented || event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute('download') ||
      (anchor.target && anchor.target!=='_self')) return;
  const url = new URL(anchor.href,window.location.href);
  if (url.origin!==window.location.origin || url.pathname.startsWith('/api/')) return;
  if (url.pathname===window.location.pathname && url.search===window.location.search) return;
  const guard = states().find(g=>g.saving||g.dirty);
  if (!guard) return;

  // Capture before Next Link or a local tab callback can discard the draft.
  event.preventDefault();
  event.stopImmediatePropagation();
  const from = window.location.href;
  void canNavigateAway().then(ok=>{
    if (!ok || window.location.href!==from) return;
    if (guard.navigate) {
      guard.navigate(url.pathname+url.search+url.hash);
      return;
    }
    leaving = true;
    try {
      window.location.assign(url.href);
    } finally {
      window.setTimeout(()=>{leaving=false;},0);
    }
  });
}

/** One shared prompt even when a page contains several independently saved forms. */
export function useUnsavedNavigation(options: Guard) {
  const toast = useToast();
  const current = useRef<Entry>({...options,...toast});
  current.current = {...options,...toast};
  const active = options.dirty || !!options.saving;
  useEffect(()=>{
    if (!active) return;
    if (!mounted.size) unguardHistory = guardDraftHistory(canNavigateAway);
    mounted.add(current);
    document.addEventListener('click',intercept,true);
    window.addEventListener('beforeunload',beforeUnload);
    return ()=>{
      mounted.delete(current);
      if (mounted.size===0) {
        unguardHistory?.();
        unguardHistory = null;
        document.removeEventListener('click',intercept,true);
        window.removeEventListener('beforeunload',beforeUnload);
      }
    };
  },[active]);
}
