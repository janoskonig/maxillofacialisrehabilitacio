/**
 * Capture Back/Forward before Next's popstate handler unmounts the form. Popstate
 * itself isn't cancelable. Return to the original entry, then replay the same
 * traversal only after the user agrees. No duplicate entries or saved form data.
 */
type BrowserNavigation = EventTarget & { currentEntry?: { index: number } | null };
const navigation = () => (window as Window & { navigation?: BrowserNavigation }).navigation;
const positionKey = '__mrHistoryPosition';

function position(): number | undefined {
  const index = navigation()?.currentEntry?.index;
  if (index != null && index >= 0) return index;
  const legacyIndex = window.history.state?.[positionKey];
  return Number.isInteger(legacyIndex) ? legacyIndex : undefined;
}

// Older WebKit has no NavigationHistoryEntry.index. Keep a numeric position
// alongside the existing router state, preserving its tree and the entire stack.
// Record positions even on clean routes, so Forward from a dirty form is safe.
function trackLegacyPositions() {
  const h = window.history;
  const push = h.pushState.bind(h);
  const replace = h.replaceState.bind(h);
  const stamp = (state: unknown, index: number) =>
    state && typeof state === 'object' && !Array.isArray(state)
      ? { ...state, [positionKey]: index }
      : state;
  if (h.state && position() === undefined) replace(stamp(h.state, h.length - 1), '');
  h.pushState = (state, title, url) => push(stamp(state, (position() ?? h.length - 1) + 1), title, url);
  h.replaceState = (state, title, url) => replace(stamp(state, position() ?? h.length - 1), title, url);
}

// Register before Next's own window listener. Window-only events in WebKit
// and Chromium run in registration order even with capture enabled.
let armed: ((event: PopStateEvent) => void) | null = null;
if (typeof window !== 'undefined') {
  if (!navigation()?.currentEntry) trackLegacyPositions();
  window.addEventListener('popstate', event => armed?.(event), true);
}

export function guardDraftHistory(allow: () => Promise<boolean>) {
  const nav = navigation();
  let active = true;
  let source = position();
  let restoring: number | null = null;
  let replay: number | null = null;
  let asking = false;
  function changed(event: Event) {
    if ((event as Event & { navigationType?: string }).navigationType !== 'traverse') source = position();
  }
  function traverse(event: PopStateEvent) {
    const target = position();
    if (replay !== null && (target === replay || target == null)) {
      replay = null;
      source = target;
      return;
    }
    event.stopImmediatePropagation();
    if (restoring !== null && (target === source || source == null)) {
      const distance = restoring;
      restoring = null;
      if (asking) return;
      asking = true;
      const restoredUrl = window.location.href;
      const restoredIndex = source;
      void allow().then(ok => {
        asking = false;
        if (!ok || restoring !== null) return;
        // A successful flush can clear the last dirty form and unregister this
        // guard. Replay only on the same entry and never bypass a new guard.
        if (window.location.href !== restoredUrl || position() !== restoredIndex || (!active && armed)) return;
        replay = (source ?? 0) + distance;
        window.history.go(distance);
      });
      return;
    }
    // Unmarked entries can only precede the legacy position tracker.
    const delta = source == null || target == null ? -1 : target - source;
    if (!delta) return;
    restoring = delta;
    window.history.go(-delta);
  }
  nav?.addEventListener('currententrychange', changed);
  armed = traverse;
  return () => {
    active = false;
    nav?.removeEventListener('currententrychange', changed);
    if (armed === traverse) armed = null;
  };
}
