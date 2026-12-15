import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const worker = readFileSync('public/sw.js', 'utf8');

function deliverPush(now: number, expiresAt?: number) {
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const self = {
    location: { hostname: 'localhost' },
    registration: { showNotification },
    addEventListener(type: string, handler: (event: unknown) => void) {
      if (type !== 'push') return;
      handler({
        data: { json: () => ({ title: 'Emlékeztető', expiresAt }) },
        waitUntil: vi.fn(),
      });
    },
  };
  runInNewContext(worker, { self, Date: { now: () => now } });
  return showNotification;
}

describe('web push megjelenítési határidő', () => {
  const end = Date.parse('2026-12-17T16:00:00+01:00');

  it('közvetlenül a határidő előtt még megjelenít', () => {
    expect(deliverPush(end - 1, end)).toHaveBeenCalledOnce();
  });

  it('a határidőtől kezdve a késve feldolgozott értesítést kihagyja', () => {
    expect(deliverPush(end, end)).not.toHaveBeenCalled();
    expect(deliverPush(Date.parse('2027-01-03T11:00:00+01:00'), end)).not.toHaveBeenCalled();
  });

  it('a lejárat nélküli értesítéseket nem korlátozza', () => {
    expect(deliverPush(end)).toHaveBeenCalledOnce();
  });
});
