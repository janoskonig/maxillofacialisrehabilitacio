'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react';
import { incrementParentReplyCount } from '@/components/messaging/reply-count-socket';

type Row = {
  id: string;
  senderId?: string;
  clientMessageId?: string | null;
  pending?: boolean;
  deliveryStatus?: string;
  replyToMessageId?: string | null;
  replyCount?: number;
  readAt?: unknown;
  readBy?: Array<{ userId: string }>;
  retry?: { saved?: unknown };
  createdAt?: Date | string;
};

function local(row: Row) {
  return row.pending || row.deliveryStatus === 'failed' || row.deliveryStatus === 'pending';
}

function identity(row: Row) {
  const id = row.clientMessageId ?? (local(row) ? row.id : null);
  return id && row.senderId ? row.senderId + '/' + id : undefined;
}

const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3 };

/** A késői POST nem ronthatja vissza a közben kézbesített üzenet állapotát. */
export function reconcileRows<T extends Row>(current: T[], incoming: T[], tempId?: string): T[] {
  const next = current.slice();
  const byId = new Map<string, number>();
  const byClient = new Map<string, number>();
  const index = (row: T, i: number) => {
    byId.set(row.id, i);
    const key = identity(row);
    if (key) byClient.set(key, i);
  };
  next.forEach(index);
  for (const row of incoming) {
    const key = identity(row);
    const i = byId.get(row.id) ?? (key ? byClient.get(key) : undefined) ?? (tempId ? byId.get(tempId) : undefined);
    if (i == null) {
      index(row, next.push(row) - 1);
      continue;
    }
    const prev = next[i];
    // A buborék már létezik a szerveren, de a külön kérésben küldött
    // hivatkozás még hiányzik. Ezt csak a csatolás újrapróbálása oldja fel.
    const linkFailure = prev.retry?.saved ? prev : row.retry?.saved ? row : null;
    if (linkFailure) {
      next[i] = { ...prev, ...row, ...linkFailure, readAt: row.readAt ?? prev.readAt };
      continue;
    }
    if (local(row) && !local(prev)) continue;
    // A mentés után a helyi újrapróbálási állapotot (beleértve a képfájlt)
    // nem őrizzük a már kézbesített sorban.
    const merged = local(prev) && !local(row) ? { ...row, pending: false } : { ...prev, ...row, pending: !!row.pending };
    if (prev.readBy && row.readBy) {
      const byUser = new Map([...prev.readBy, ...row.readBy].map(r => [r.userId, r]));
      merged.readBy = Array.from(byUser.values());
    }
    if ((rank[prev.deliveryStatus ?? ''] || 0) > (rank[row.deliveryStatus ?? ''] || 0)) merged.deliveryStatus = prev.deliveryStatus;
    if (prev.readAt && !row.readAt) merged.readAt = prev.readAt;
    if ((prev.replyCount ?? 0) > (row.replyCount ?? 0)) merged.replyCount = prev.replyCount;
    next[i] = merged;
    index(merged, i);
  }
  return next;
}

class Memory {
  failedDoctorLinks = new Map<string, import('@/components/messaging/ContextLinkAttachPicker').PendingContextLink[]>();
  drafts = new Map<string, string>();
  rows = new Map<string, Row[]>();
  listeners = new Map<string, Set<() => void>>();
  subscribe(key: string, fn: () => void) {
    const list = this.listeners.get(key) ?? new Set();
    list.add(fn);
    this.listeners.set(key, list);
    return () => {
      list.delete(fn);
      if (list.size) return;
      this.listeners.delete(key);
      if (key.startsWith('rows/')) {
        const thread = key.slice(5);
        const pending = this.rows.get(thread)?.filter(local);
        if (pending?.length) this.rows.set(thread, pending);
        else this.rows.delete(thread);
      }
    };
  }
  publish(key: string) { this.listeners.get(key)?.forEach(fn => fn()); }
}

export const ChatMemory = createContext<Memory | null>(null);
export const createChatMemory = () => new Memory();
export function useChatMemory() {
  const shared = useContext(ChatMemory);
  const [fallback] = useState(createChatMemory);
  return shared ?? fallback;
}

export function useChatDraft(key: string | null) {
  const store = useChatMemory();
  const value = useSyncExternalStore(
    useCallback(fn => store.subscribe('draft/' + key, fn), [store, key]),
    () => key ? store.drafts.get(key) ?? '' : '', () => '',
  );
  const set = useCallback((update: SetStateAction<string>) => {
    if (!key) return;
    const next = typeof update === 'function' ? update(store.drafts.get(key) ?? '') : update;
    if (next) store.drafts.set(key, next);
    else store.drafts.delete(key);
    store.publish('draft/' + key);
  }, [store, key]);
  return [value, set] as const;
}

const empty: never[] = [];
type Options = { url: string | null; portal?: boolean; descending?: boolean };
type Page = { hasMore: boolean; gapAfter?: string; loading?: boolean };
const useCommit = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function useChatRows<T extends Row>(key: string | null, options?: Options) {
  const store = useChatMemory();
  const scope = useMemo(() => ({ key, alive: true, controller: null as AbortController | null,
    older: null as AbortController | null, initialized: false }), [key, store]);
  const snapshot = useCallback(() => (key ? store.rows.get(key) ?? empty : empty) as T[], [key, store]);
  const messages = useSyncExternalStore(
    useCallback(fn => store.subscribe('rows/' + key, fn), [store, key]), snapshot, () => empty,
  );
  const [pages, setPages] = useState<{ scope: typeof scope; page: Page }>();
  const page = pages?.scope === scope ? pages.page : { hasMore: false };
  const pageRef = useRef(page);
  const updatePage = useCallback((next: Page) => {
    if (!scope.alive) return;
    pageRef.current = next;
    setPages({ scope, page: next });
  }, [scope]);
  useCommit(() => {
    scope.alive = true;
    pageRef.current = { hasMore: false };
    return () => {
      scope.alive = false;
      scope.controller?.abort();
      scope.older?.abort();
    };
  }, [scope]);

  const setMessages = useCallback((update: SetStateAction<T[]>) => {
    if (!key) return;
    const prev = snapshot();
    let next = typeof update === 'function' ? update(prev) : update;
    if (prev === next) return;
    if (!scope.alive && !store.listeners.has('rows/' + key)) next = next.filter(local);
    if (next.length) store.rows.set(key, next);
    else store.rows.delete(key);
    store.publish('rows/' + key);
  }, [key, store, snapshot, scope]);
  const startLoad = useCallback(() => {
    scope.controller?.abort();
    const controller = scope.controller = new AbortController();
    return { signal: controller.signal, isCurrent: () => scope.alive && !controller.signal.aborted };
  }, [scope]);
  const isActive = useCallback(() => scope.alive, [scope]);
  const replaceLoaded = useCallback((rows: T[], hasMore = false) => {
    if (!scope.alive) return;
    const prev = snapshot();
    const first = !scope.initialized;
    scope.initialized = true;
    const saved = prev.filter(m => !local(m));
    if (first || !saved.length) updatePage({ hasMore });
    else if (hasMore && rows.length && !rows.some(r => saved.some(s => s.id === r.id))) {
      updatePage({ ...pageRef.current, gapAfter: saved[saved.length - 1].id });
    }
    // Az első kérés alatt beérkező eseményeket és a függő küldéseket is megtartjuk.
    const next = first ? reconcileRows(rows, prev) : reconcileRows(prev, rows);
    setMessages(next.sort((a,b) => Number(new Date(a.createdAt ?? 0)) - Number(new Date(b.createdAt ?? 0))));
  }, [scope, setMessages, snapshot, updatePage]);
  const acceptSaved = useCallback((tempId: string, row: T) => {
    setMessages(prev => {
      const wasSaved = prev.some(m => m.id === row.id);
      const next = reconcileRows(prev, [{ ...row, pending: false }], tempId);
      const deduped = tempId && row.id !== tempId ? next.filter(m => m.id !== tempId) : next;
      return wasSaved ? deduped : incrementParentReplyCount(deduped, row.replyToMessageId);
    });
  }, [setMessages]);
  const receive = useCallback((row: T) => acceptSaved('', row), [acceptSaved]);

  const url = options?.url;
  const portal = options?.portal;
  const descending = options?.descending;
  const loadPage = useCallback(async (mode: 'before' | 'around' | 'after', id: string) => {
    if (!url || !scope.alive || !id) return;
    if (scope.older && mode !== 'around') return;
    scope.older?.abort();
    const controller = scope.older = new AbortController();
    updatePage({ ...pageRef.current, loading: true });
    try {
      const response = await fetch(url, { credentials: 'include', signal: controller.signal,
        headers: { 'X-Chat-Page': mode + '/' + id, 'X-Chat-Portal': portal ? '1' : '0' } });
      if (!response.ok || controller.signal.aborted) return;
      const data = await response.json();
      if (!scope.alive || controller.signal.aborted) return;
      const rows: T[] = (descending ? data.messages.reverse() : data.messages).map((row: T) => ({
        ...row,
        createdAt: row.createdAt ? new Date(row.createdAt) : row.createdAt,
        readAt: typeof row.readAt === 'string' ? new Date(row.readAt) : row.readAt,
      }));
      const prev = snapshot();
      const p = pageRef.current;
      if (mode === 'around' && !rows.some(m => m.id === id)) return;
      if (mode === 'after' || mode === 'around') {
        const last = rows[rows.length - 1];
        const overlap = rows.some(r => prev.some(m => m.id === r.id));
        const gapAfter = !overlap && last && (mode === 'around' || data.hasMore) ? last.id : undefined;
        if (mode === 'around') {
          const latest = p.gapAfter ? prev.slice(prev.findIndex(m => m.id === p.gapAfter) + 1) : prev;
          setMessages(reconcileRows(rows, latest));
          updatePage({ hasMore: data.hasMore, gapAfter });
        } else {
          const pos = prev.findIndex(m => m.id === id) + 1;
          setMessages(reconcileRows(reconcileRows(prev.slice(0, pos), rows), prev.slice(pos)));
          updatePage({ ...p, gapAfter });
        }
      } else {
        setMessages(reconcileRows(rows, prev));
        updatePage({ ...p, hasMore: data.hasMore });
      }
    } catch (error) {
      if (!controller.signal.aborted) console.warn('Nem sikerült betölteni az előzményeket.');
    } finally {
      if (scope.older === controller) {
        scope.older = null;
        updatePage({ ...pageRef.current, loading: false });
      }
    }
  }, [scope, url, portal, descending, snapshot, setMessages, updatePage]);
  const loadTarget = useCallback(async (id: string) => {
    if (!snapshot().some(m => m.id === id)) await loadPage('around', id);
  }, [snapshot, loadPage]);
  const history = {
    hasMore: page.hasMore, loadingOlder: page.loading,
    onLoadOlder: () => void loadPage('before', snapshot().find(m => !local(m))?.id ?? ''),
    gapAfter: page.gapAfter, onFillGap: () => void loadPage('after', page.gapAfter ?? ''),
  };
  return { messages, setMessages, acceptSaved, receive, startLoad, isActive, replaceLoaded, history, loadTarget };
}

type ReadScope = { patientId?: string; doctorId?: string; recipientId?: string; groupId?: string; portal?: boolean };
export async function markChatRead(channel: 'patient' | 'doctor', ids: string[], {portal, ...scope}: ReadScope): Promise<string[]> {
  if (!ids.length) return [];
  if (ids.length > 100) {
    const marked: string[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      marked.push(...await markChatRead(channel, ids.slice(i, i + 100), { ...scope, portal }));
    }
    return marked;
  }
  const base = channel === 'patient' ? '/api/messages' : '/api/doctor-messages';
  const single = ids.length === 1;
  const response = await fetch(base + (single ? '/' + encodeURIComponent(ids[0]) : '') + '/read', {
    method: 'PUT', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Chat-Portal': portal ? '1' : '0' },
    body: JSON.stringify({ ...scope, ids }),
  });
  if (!response.ok) throw new Error('Az olvasásjelölés sikertelen.');
  const result = await response.json();
  if (Array.isArray(result?.ids)) return result.ids;
  // A régi egyedi végpont csak sikeres HTTP-állapotot adott.
  return single ? ids : [];
}

export function useChatRefresh(connected: boolean, refresh: () => void) {
  const latest = useRef(refresh);
  useCommit(() => { latest.current = refresh; });
  const previous = useRef(connected);
  const last = useRef(0);
  useEffect(() => {
    const sync = () => {
      if (document.hidden || Date.now() - last.current < 750) return;
      last.current = Date.now();
      latest.current();
    };
    if (connected && !previous.current) sync();
    previous.current = connected;
    const timer = !connected ? setInterval(sync, 15000) : undefined;
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('online', sync);
    window.addEventListener('focus', sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('online', sync);
      window.removeEventListener('focus', sync);
    };
  }, [connected]);
}
