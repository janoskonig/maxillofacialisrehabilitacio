import { visibleFooter, visibleGroups, type Role } from './navigation';

const KEY = 'maxrehab.return';

export function rememberStaffPage() {
  try {
    const { pathname, search, hash } = window.location;
    if (pathname === '/login' || pathname.startsWith('/patient-portal')) return;
    const incoming = new URLSearchParams(search);
    const params = new URLSearchParams();
    for (const key of ['tab', 'episodeId', 'appointmentId', 'clinicalReviewId', 'date', 'view']) {
      const value = incoming.get(key);
      if (value && /^[\w-]+$/.test(value)) params.set(key, value);
    }
    const href = pathname + (params.size ? '?' + params : '') + (/^#[\w-]+$/.test(hash) ? hash : '');
    sessionStorage.setItem(KEY, JSON.stringify({ href, at: Date.now() }));
  } catch { /* Private browsing may disable storage. */ }
}

export function resumeStaffPage(role?: Role): string {
  try {
    const saved = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (saved && role) {
      const { href, at } = JSON.parse(saved);
      const url = new URL(href, window.location.origin);
      const allowed = [...visibleGroups(role).flatMap(group => group.items), ...visibleFooter(role)];
      if (url.origin === window.location.origin && /^\/[\w/-]+$/.test(url.pathname) && !url.pathname.includes('//')
        && Date.now() - at < 900000 && allowed.some(item => item.match(url.pathname))
        && !(role === 'technikus' && /\/(new|episodes|stages|anamnesis|prostheses)(\/|$)/.test(url.pathname))) {
        return url.pathname + url.search + url.hash;
      }
    }
  } catch { /* Expired or malformed state. */ }
  return '/today';
}
