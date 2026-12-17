import { rememberStaffPage } from './staff-return';
// Auth utilities - szerver oldali cookie alapú hitelesítés

export type AuthUser = {
  restrictedView?: boolean;
  id?: string;
  email: string;
  role: 'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos';
  intezmeny?: string | null;
  name?: string | null;
};

let cachedUser: AuthUser | null = null;

// Felhasználó adatok lekérdezése szerverről
let checking: Promise<AuthUser | null> | null = null;
let sessionVersion = 0;

export function resetUserSession() {
  sessionVersion++;
  checking = null;
  cachedUser = null;
}

// Share simultaneous checks (page + socket) only until the response arrives.
export function getCurrentUser(): Promise<AuthUser | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!checking) {
    const version = sessionVersion;
    checking = fetchUser(version).finally(() => {
      if (version === sessionVersion) checking = null;
    });
  }
  return checking;
}

async function fetchUser(version: number): Promise<AuthUser | null> {
  try {
    const response = await fetch('/api/auth/me', {
      credentials: 'include',
    });

    if (version !== sessionVersion) return null;
    if (response.status === 429) {
      return cachedUser;
    }
    
    if (!response.ok) {
      if (response.status === 401) rememberStaffPage();
      cachedUser = null;
      return null;
    }
    
    const data = await response.json();
    if (version !== sessionVersion) return null;
    cachedUser = data.user;
    return data.user;
  } catch (error) {
    if (version !== sessionVersion) return null;
    console.error('Auth check error:', error);
    return cachedUser;
  }
}

// Kliens oldali cache használata (gyors ellenőrzéshez)
export const isAuthenticated = async (): Promise<boolean> => {
  const user = await getCurrentUser();
  return user !== null;
};

export const getUserEmail = async (): Promise<string | null> => {
  const user = await getCurrentUser();
  return user?.email || null;
};

export const getUserRole = async (): Promise<'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos' | null> => {
  const user = await getCurrentUser();
  return user?.role || null;
};

export const logout = async (): Promise<void> => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('chat-logout'));
  resetUserSession();
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
  } catch (error) {
    console.error('Logout error:', error);
  }
  resetUserSession();
  // SessionStorage törlése biztonsági okokból
  try {
    sessionStorage.clear();
  } catch (e) {
    // sessionStorage nem elérhető (pl. SSR környezetben)
  }
};

// Synchronous getter (kliens oldali cache-ből, ha van)
export const getCachedUser = (): AuthUser | null => {
  return cachedUser;
};
