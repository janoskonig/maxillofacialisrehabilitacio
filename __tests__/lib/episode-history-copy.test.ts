import { describe, expect, it } from 'vitest';
import { annualLitres, normalizeHistory } from '@/lib/episode-clinical/history';
import { newGuide } from '@/lib/episode-clinical/guide';
import { copyItem, copyEqual, decide, normalizeGuide } from '@/lib/episode-clinical/guide-data';

describe('structured history', () => {
  const beer = { id: crypto.randomUUID(), kind: 'beer', ml: '500', abv: '5', count: '2', period: 'week' };
  const wine = { ...beer, id: crypto.randomUUID(), kind: 'wine', ml: '150', abv: '12,5', count: '1', period: 'month' };
  it('sums drinks before rounding and distinguishes missing from a measured zero', () => {
    expect(annualLitres([beer, wine])).toBe(2.825);
    expect(annualLitres([{ ...beer, count: '0' }])).toBe(0);
    for (const change of [{ count: '' }, { count: '-2' }, { abv: '103' }, { ml: '0' }, { period: 'n/a' }]) {
      expect(annualLitres([wine, { ...beer, ...change }])).toBeNull();
    }
    const g = newGuide();
    g.fields.alcoholLitres = '9';
    expect(normalizeGuide(g).fields.alcoholLitres).toBeUndefined();
  });

  it('reviews, compares and discards all details with their source observations', () => {
    const src = newGuide();
    src.fields = { alcohol: 'Hetente', anticoagulant: 'Igen', comorbidities: 'Hypertonia; Egyéb', comorbidityOther: 'Más' };
    src.rows.drinks = [beer, wine];
    src.rows.bloodThinners = [{ id: crypto.randomUUID(), name: 'X', route: 'Per os' }];
    src.rows.allergies = [
      { id: crypto.randomUUID(), name: 'A', status: 'Gyanú', reaction: 'Reakció' },
      { id: crypto.randomUUID(), name: 'B', status: 'Igazolt', reaction: '' },
    ];
    const source = normalizeHistory(src);
    const id = crypto.randomUUID();
    let dst = newGuide();
    const keys = ['anticoagulant', 'drug', 'allergy', 'alcohol', 'comorbidities'];
    for (const k of keys) {
      dst = copyItem(dst, source, id, k);
      expect(dst.copies[k].decision).toBe('pending');
      expect(copyEqual(dst, source, k)).toBe(true);
    }
    expect(dst.fields).toMatchObject({ allergy: 'Igazolt', alcoholLitres: '2.825', drug: 'X (Per os)' });
    dst.rows.bloodThinners[0].route = 'Subcutan';
    dst.rows.allergies[0].reaction = 'Másik';
    dst.rows.drinks[0].ml = '400';
    dst.fields.comorbidityOther = 'Kiegészítés';
    for (const k of keys.slice(1)) {
      expect(copyEqual(dst, source, k)).toBe(false);
      dst = decide(dst, k, 'skipped');
    }
    expect(dst.rows).toEqual({});
    expect(dst.fields).toEqual({ anticoagulant: 'Igen' });
    expect(source.rows.bloodThinners[0].route).toBe('Per os');
  });
});
