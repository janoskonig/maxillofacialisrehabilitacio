import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatCookieConsent, CookieConsent, getCookieConsent, hasSentryConsent } from '@/components/CookieConsent';

const route = vi.hoisted(() => ({ pathname: '/messages' }));
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it.each(['/messages', '/patient-portal/messages'])('keeps preferences undecided until a choice on %s', pathname => {
  route.pathname = pathname;
  const { container } = render(<><CookieConsent /><ChatCookieConsent /></>);
  expect(container.querySelector('.fixed')).toBeNull();
  const dialog = container.querySelector('dialog')!;
  expect(dialog.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Sütik és adatvédelem' }));
  expect(dialog.open).toBe(true);
  expect(getCookieConsent()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Csak szükségesek' }));
  expect(getCookieConsent()).toMatchObject({ essential: true, errorTracking: false });
  expect(hasSentryConsent()).toBe(false);
  expect(container.querySelector('dialog')).toBeNull();
});

it('retains the regular consent banner on the patient chart', () => {
  route.pathname = '/patients/abc/view';
  const { container } = render(<CookieConsent />);
  expect(screen.getByRole('region', { name: 'Sütik és adatvédelem' })).toBeVisible();
  expect(container.querySelector('.fixed')).toBeNull();
  expect(container.querySelector('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Testreszabás' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Hibakövetés/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Beállítások mentése' }));
  expect(getCookieConsent()).toMatchObject({ essential: true, errorTracking: true });
  expect(hasSentryConsent()).toBe(true);
});
