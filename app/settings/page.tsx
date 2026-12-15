'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { getCurrentUser, type AuthUser } from '@/lib/auth';
import { Lock, Eye, EyeOff, User, Bell, BellOff } from 'lucide-react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { GoogleCalendarSettings } from '@/components/GoogleCalendarSettings';
import { usePushNotificationManager } from '@/components/PushNotificationManager';

export default function SettingsPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [pushLoading, setPushLoading] = useState(false);
  
  const pushManager = usePushNotificationManager();

  useEffect(() => {
    const checkAuth = async () => {
      const currentUser = await getCurrentUser();
      if (!currentUser) {
        router.push('/login');
        return;
      }
      setUser(currentUser);
      setLoading(false);
    };
    checkAuth();
  }, [router]);

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');
    setSuccess('');

    // Kliens oldali validáció
    if (newPassword !== confirmPassword) {
      setError('Az új jelszavak nem egyeznek meg');
      setIsLoading(false);
      return;
    }

    if (newPassword.length < 6) {
      setError('A jelszónak legalább 6 karakter hosszúnak kell lennie');
      setIsLoading(false);
      return;
    }

    try {
      const response = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        setError(data.error || 'Jelszó változtatási hiba történt');
        setIsLoading(false);
        return;
      }

      // Sikeres jelszó változtatás
      setSuccess('Jelszó sikeresen megváltoztatva!');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      
      // 3 másodperc után eltüntetjük a siker üzenetet
      setTimeout(() => {
        setSuccess('');
      }, 3000);
    } catch (err) {
      console.error('Password change error:', err);
      setError('Jelszó változtatási hiba történt');
    } finally {
      setIsLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-center justify-center">
        <p className="text-gray-600 dark:text-gray-400">Betöltés...</p>
      </div>
    );
  }

  return (
    <AppShell authenticatedUser={user ?? undefined}
      title="Beállítások"
      backTo="/"
      maxWidth="lg"
    >
      {user && (
        <div className="flex flex-wrap items-center gap-2 text-sm mb-4 text-gray-600 dark:text-gray-300">
          <User className="w-4 h-4" />
          <span className="break-all">{user.email}</span>
          <span>{{ admin: 'Adminisztrátor', fogpótlástanász: 'Fogpótlástanász', technikus: 'Technikus', beutalo_orvos: 'Beutaló orvos' }[user.role]}</span>
        </div>
      )}
      <div>
        <div className="card">
          <h2 className="text-xl font-semibold mb-6">Jelszó változtatása</h2>

          <form onSubmit={handlePasswordChange} className="space-y-6">
            <div>
              <label htmlFor="currentPassword" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Jelenlegi jelszó
              </label>
              <div className="relative">
                <input
                  id="currentPassword"
                  name="currentPassword"
                  type={showCurrentPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="form-input pl-10 pr-10"
                  placeholder="••••••••"
                />
                <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 w-4 h-4" />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
                  onClick={() => setShowCurrentPassword(!showCurrentPassword)}
                  aria-pressed={showCurrentPassword}
                  aria-label={showCurrentPassword ? 'Jelenlegi jelszó elrejtése' : 'Jelenlegi jelszó megjelenítése'}
                >
                  {showCurrentPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="newPassword" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Új jelszó
              </label>
              <div className="relative">
                <input
                  id="newPassword"
                  name="newPassword"
                  type={showNewPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="form-input pl-10 pr-10"
                  placeholder="••••••••"
                />
                <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 w-4 h-4" />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
                  onClick={() => setShowNewPassword(!showNewPassword)}
                  aria-pressed={showNewPassword}
                  aria-label={showNewPassword ? 'Új jelszó elrejtése' : 'Új jelszó megjelenítése'}
                >
                  {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Legalább 6 karakter</p>
            </div>

            <div>
              <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Új jelszó megerősítése
              </label>
              <div className="relative">
                <input
                  id="confirmPassword"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="form-input pl-10 pr-10"
                  placeholder="••••••••"
                />
                <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 w-4 h-4" />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 transform -translate-y-1/2 text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  aria-pressed={showConfirmPassword}
                  aria-label={showConfirmPassword ? 'Jelszó megerősítése elrejtése' : 'Jelszó megerősítése megjelenítése'}
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-600 dark:text-red-300 px-4 py-3 rounded-md text-sm">
                {error}
              </div>
            )}

            {success && (
              <div className="bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 text-green-600 dark:text-green-300 px-4 py-3 rounded-md text-sm">
                {success}
              </div>
            )}

            <div className="flex gap-3">
              <button
                type="submit"
                disabled={isLoading}
                className="btn-primary flex items-center justify-center"
              >
                {isLoading ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                    Módosítás...
                  </>
                ) : (
                  'Jelszó módosítása'
                )}
              </button>
              <Link href="/" className="btn-secondary">
                Mégse
              </Link>
            </div>
          </form>
        </div>

        <div className="mt-8">
          <GoogleCalendarSettings />
        </div>

        <div className="mt-8 card">
          <h2 className="text-xl font-semibold mb-6 flex items-center gap-2">
            <Bell className="w-5 h-5" />
            Push értesítések
          </h2>

          {!pushManager.isSupported ? (
            <div className="bg-yellow-50 dark:bg-yellow-950/40 border border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300 px-4 py-3 rounded-md text-sm">
              A böngésző nem támogatja a push értesítéseket.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Push értesítések állapota
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {pushManager.permission === 'granted'
                      ? pushManager.isSubscribed
                        ? 'Engedélyezve és aktív'
                        : 'Engedélyezve, de nincs aktív feliratkozás'
                      : pushManager.permission === 'denied'
                      ? 'Letiltva a böngészőben'
                      : 'Nincs engedélyezve'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {pushManager.isSubscribed ? (
                    <Bell className="w-5 h-5 text-green-600 dark:text-green-300" />
                  ) : (
                    <BellOff className="w-5 h-5 text-gray-400 dark:text-gray-500" />
                  )}
                </div>
              </div>

              {pushManager.permission === 'denied' && (
                <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 px-4 py-3 rounded-md text-sm">
                  Az értesítések le vannak tiltva. Kérjük, engedélyezze a böngésző beállításaiban.
                </div>
              )}

              {pushManager.publicKeyError && (
                <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 px-4 py-3 rounded-md text-sm">
                  {pushManager.publicKeyError}
                </div>
              )}

              {!pushManager.publicKey && !pushManager.publicKeyError && (
                <div className="bg-yellow-50 dark:bg-yellow-950/40 border border-yellow-200 dark:border-yellow-800 text-yellow-800 dark:text-yellow-300 px-4 py-3 rounded-md text-sm">
                  VAPID kulcs betöltése...
                </div>
              )}

              <div className="flex gap-3">
                {!pushManager.isSubscribed ? (
                  <button
                    type="button"
                    onClick={async () => {
                      setPushLoading(true);
                      try {
                        const success = await pushManager.subscribe();
                        if (success) {
                          // Kicsit várunk, hogy a state frissüljön
                          setTimeout(() => {
                            setPushLoading(false);
                          }, 500);
                        } else {
                          setPushLoading(false);
                        }
                      } catch (error) {
                        console.error('Error subscribing to push:', error);
                        setPushLoading(false);
                      }
                    }}
                    disabled={pushLoading || pushManager.permission === 'denied' || !pushManager.isSupported || !pushManager.publicKey || !!pushManager.publicKeyError}
                    className="btn-primary flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {pushLoading ? (
                      <>
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                        Feliratkozás...
                      </>
                    ) : (
                      <>
                        <Bell className="w-4 h-4 mr-2" />
                        Push értesítések engedélyezése
                      </>
                    )}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      setPushLoading(true);
                      try {
                        const success = await pushManager.unsubscribe();
                        if (success) {
                          // Kicsit várunk, hogy a state frissüljön
                          setTimeout(() => {
                            setPushLoading(false);
                          }, 500);
                        } else {
                          setPushLoading(false);
                        }
                      } catch (error) {
                        console.error('Error unsubscribing from push:', error);
                        setPushLoading(false);
                      }
                    }}
                    disabled={pushLoading}
                    className="btn-secondary flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {pushLoading ? (
                      <>
                        <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-gray-600 mr-2"></div>
                        Leiratkozás...
                      </>
                    ) : (
                      <>
                        <BellOff className="w-4 h-4 mr-2" />
                        Push értesítések letiltása
                      </>
                    )}
                  </button>
                )}
              </div>

              <p className="text-xs text-gray-500 dark:text-gray-400">
                Push értesítéseket kaphat időpont foglalásokról, üzenetekről és emlékeztetőkről.
              </p>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

