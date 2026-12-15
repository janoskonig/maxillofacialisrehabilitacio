'use client';

import { useState } from 'react';
import { PortalRegister } from './PortalRegister';
import { Mail, CreditCard, Loader2, AlertTriangle } from 'lucide-react';
import { useToast } from '@/contexts/ToastContext';
import { tajHasChecksumError } from '@/lib/taj-validation';

export function PortalLogin() {
  const [step, setStep] = useState<'check' | 'register' | 'sent' | 'registered'>('check');
  const [email, setEmail] = useState('');
  const [taj, setTaj] = useState('');
  const [checking, setChecking] = useState(false);
  const { showToast } = useToast();

  // Format TAJ number: xxx-xxx-xxx (max 9 digits)
  const formatTaj = (value: string): string => {
    // Remove all non-digit characters
    const digits = value.replace(/\D/g, '');
    
    // Limit to 9 digits
    const limitedDigits = digits.slice(0, 9);
    
    // Format: xxx-xxx-xxx
    if (limitedDigits.length <= 3) {
      return limitedDigits;
    } else if (limitedDigits.length <= 6) {
      return `${limitedDigits.slice(0, 3)}-${limitedDigits.slice(3)}`;
    } else {
      return `${limitedDigits.slice(0, 3)}-${limitedDigits.slice(3, 6)}-${limitedDigits.slice(6)}`;
    }
  };

  const handleTajChange = (value: string) => {
    const formatted = formatTaj(value);
    setTaj(formatted);
  };

  const handleCheckPatient = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!email.trim() || !taj.trim()) {
      showToast('Kérjük, töltse ki mindkét mezőt', 'error');
      return;
    }

    setChecking(true);

    try {
      // Check if patient exists
      // Remove dashes from TAJ before sending
      const tajClean = taj.replace(/-/g, '');
      const response = await fetch('/api/patient-portal/auth/check-patient', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email: email.trim(), taj: tajClean }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Hiba történt');
      }

      if (!data.exists) {
        setStep('register');
        return;
      }

      const sent = await fetch('/api/patient-portal/auth/request-link', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), taj: tajClean }),
      });
      if (!sent.ok) throw new Error((await sent.json()).error || 'A link küldése nem sikerült.');
      setStep('sent');
    } catch (error) {
      console.error('Error checking patient:', error);
      showToast(
        error instanceof Error ? error.message : 'Hiba történt',
        'error'
      );
    } finally {
      setChecking(false);
    }
  };

  if (step === 'register') {
    return <PortalRegister email={email} taj={taj}
      onBack={() => setStep('check')} onSuccess={() => setStep('registered')} />;
  }

  if (step === 'sent' || step === 'registered') {
    return (
      <div className="card p-4 sm:p-6">
        <h2 className="text-lg font-semibold">Ellenőrizze a postafiókját</h2>
        <p role="status" className="mt-3 text-sm">
          {step === 'registered'
            ? 'A regisztráció sikerült. A megerősítéshez nyissa meg az e-mailben kapott linket.'
            : 'Ha az adatok egyeznek, a belépési linket a nyilvántartott e-mail-címére küldtük.'}
        </p>
        <p className="mt-3 text-sm">
          Ha nem érkezik levél, ellenőrizze a levélszemét mappát és a megadott adatokat.
          Ha változott az e-mail-címe, kérje a rendelőtől az azonosítás utáni módosítást.
        </p>
        <button type="button" className="btn-secondary mt-4" onClick={() => setStep('check')}>Vissza a bejelentkezéshez</button>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 shadow-sm p-4 sm:p-6">
      <h2 className="text-lg sm:text-xl font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:mb-4">
        Bejelentkezés
      </h2>
      <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-4 sm:mb-6">
        Adja meg az e-mail-címét és a TAJ-számát. A belépési linket a nyilvántartott e-mail-címére küldjük. Ha még nincs fiókja, a következő lépésben regisztrálhat.
      </p>

      <form onSubmit={handleCheckPatient} className="space-y-3 sm:space-y-4">
        <div>
          <label htmlFor="email-check" className="form-label flex items-center gap-2">
            <Mail className="w-4 h-4" />
            Email cím
          </label>
          <input
            id="email-check"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="form-input"
            placeholder="pelda@email.hu"
            required
            disabled={checking}
          />
        </div>

        <div>
          <label htmlFor="taj-check" className="form-label flex items-center gap-2">
            <CreditCard className="w-4 h-4" />
            TAJ szám
          </label>
          <input
            id="taj-check"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{3}-[0-9]{3}-[0-9]{3}"
            value={taj}
            onChange={(e) => handleTajChange(e.target.value)}
            className={`form-input ${tajHasChecksumError(taj) ? 'border-amber-400' : ''}`}
            placeholder="123-456-789"
            required
            disabled={checking}
            maxLength={11}
          />
          {tajHasChecksumError(taj) ? (
            <p className="text-amber-600 dark:text-amber-300 text-xs mt-1 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 flex-shrink-0" />
              Az ellenőrző számjegy nem megfelelő. Kérjük, ellenőrizze a TAJ számot.
            </p>
          ) : (
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
              Formátum: XXX-XXX-XXX (9 számjegy)
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={checking}
          className="btn-primary w-full flex items-center justify-center gap-2 py-2 sm:py-2.5 text-sm sm:text-base mobile-touch-target"
        >
          {checking ? (
            <>
              <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 animate-spin" />
              Ellenőrzés...
            </>
          ) : (
            <>
              <Mail className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Folytatás
            </>
          )}
        </button>
      </form>
    </div>
  );
}
