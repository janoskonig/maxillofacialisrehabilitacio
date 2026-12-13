import { rememberStaffPage } from './staff-return';
// Auth utilities - szerver oldali cookie alapú hitelesítés

export type AuthUser = {
  id?: string;
  email: string;
  role: 'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos';
  intezmeny?: string | null;
  name?: string | null;
};

let cachedUser: AuthUser | null = null;

// Felhasználó adatok lekérdezése szerverről
export async function getCurrentUser(): Promise<AuthUser | null> {
  try {
    const response = await fetch('/api/auth/me', {
      credentials: 'include',
    });

    if (response.status === 429) {
      return cachedUser;
    }
    
    if (!response.ok) {
      if (response.status === 401) rememberStaffPage();
      cachedUser = null;
      return null;
    }
    
    const data = await response.json();
    cachedUser = data.user;
    return data.user;
  } catch (error) {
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
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
  } catch (error) {
    console.error('Logout error:', error);
  }
  cachedUser = null;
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
