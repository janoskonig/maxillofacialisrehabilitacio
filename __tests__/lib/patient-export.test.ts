import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { patientWorkbook, patientExportRow } from '@/lib/patient-chart/patient-export';
import { workbook, SpreadsheetLimitError } from '@/lib/patient-chart/spreadsheet';
import type { ChartRecords } from '@/lib/patient-chart/export-source';

function data(): ChartRecords {
  return {
    beteg: [
      { id: 'B052', nev: 'Minta Dénes', nem: 'ferfi', taj: '001234567', szuletesi_datum: '1968-11-06' },
    ],
    epizod: ['E03', 'E02', 'E01'].map((id, i) => ({
      id,
      status: 'closed',
      opened_at: ['2030-09-03', '2028-04-10', '2026-01-15'][i],
    })),
    p: ['P03', 'P02', 'P01'].map((id, i) => ({
      id,
      episode_id: 'E01',
      delivery_date: ['2026-07-02', '2026-06-18', '2026-02-12'][i],
    })),
    j: [
      { id: 'J01', episode_id: 'E02', prosthesis_id: 'P02', reason: 'Törésjavítás' },
      { id: 'J02', episode_id: 'E03', prosthesis_id: 'P02', reason: 'Alábélelés' },
    ],
    v: ['2028-04-17', '2028-04-10', '2030-09-03', '2030-09-10'].map((day, i) => ({
      id: 'V' + i,
      episode_id: i < 2 ? 'E02' : 'E03',
      occurred_on: day,
    })),
  };
}

describe('one-click patient workbook', () => {
  it('preserves the B052 device through three closed episodes, two repairs and four visits', () => {
    const row = patientExportRow(data());
    expect(row).toMatchObject({
      beteg_azon: 'B052',
      epizod_db: 3,
      potlas_db: 3,
      e01_azon: 'E01',
      e01_p02_azon: 'P02',
      e01_p02_atadas: '2026-06-18',
      e02_j01_potlas: 'P02',
      e02_j01_tipus: 'Törésjavítás',
      e03_j01_potlas: 'P02',
      e03_j01_tipus: 'Alábélelés',
      e02_v01_datum: '2028-04-10',
      e02_v02_datum: '2028-04-17',
      e03_v01_datum: '2030-09-03',
      e03_v02_datum: '2030-09-10',
    });
    const book = XLSX.read(patientWorkbook(data(), 'https://test.local'), {
      type: 'buffer',
      cellDates: true,
    });
    expect(book.SheetNames).toEqual(['Betegkarton']);
    const sheet = book.Sheets.Betegkarton;
    const values = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 });
    expect(values).toHaveLength(2);
    expect(values[0].slice(0, 6)).toEqual([
      'beteg_azon',
      'nev',
      'szuletesi_datum',
      'nem',
      'epizod_db',
      'potlas_db',
    ]);
    expect(sheet.C2.t).toBe('d');
    expect(sheet.E2.t).toBe('n');
    expect(values[1]).toContain('001234567');
    expect(values[0].every((key) => /^[a-z0-9_]+$/.test(String(key)))).toBe(true);
    expect(new Set(values[0]).size).toBe(values[0].length);
  });
  it('keeps exact strings, splits a surrogate pair safely and never writes formulas or secrets', () => {
    const chart = data();
    const text = '=' + 'a'.repeat(32765) + '😀' + 'b'.repeat(100);
    chart.piszkozat = [
      {
        id: 'D',
        episode_id: 'E01',
        payload: { note: text, foo: '2026-01-01', token: 'secret', items: ['Alpha', 'Beta'] },
      },
    ];
    const xlsx = XLSX.read(patientWorkbook(chart, 'https://test.local'), { type: 'buffer' });
    const sheet = xlsx.Sheets.Betegkarton;
    const [row] = XLSX.utils.sheet_to_json<Record<string, string>>(sheet);
    const field = 'e01_piszkozat01_payload_note';
    expect(row[field] + row[field + '_folytatas_2']).toBe(text);
    expect(row.e01_piszkozat01_payload_foo).toBe('2026-01-01');
    expect(Object.values(row)).not.toContain('secret');
    expect(Object.values(row)).toContain('Beta');
    expect(Object.values(sheet).some((v) => v.f)).toBe(false);
  });
  it('packs only the audit trail if needed and keeps each change recoverable in the one-row workbook', () => {
    const chart = data();
    const change = {
      id: 'A',
      field_name: 'note',
      old_value: null,
      new_value: '=1+2\nsecond=line',
      changed_at: '2026-01-01',
      changed_by: 'tester',
      request_hash: 'internal-hash',
    };
    chart.valtozas = [change];
    expect(patientExportRow(chart).valtozas01_new_value).toBe(change.new_value);
    chart.valtozas = Array.from({ length: 2800 }, (_, i) => ({ ...change, id: String(i).padStart(4, '0') }));
    chart.valtozas[0].new_value = 'a'.repeat(32768);
    const book = XLSX.read(patientWorkbook(chart, 'https://test.local'), { type: 'buffer' });
    const sheet = book.Sheets.Betegkarton;
    const [row] = XLSX.utils.sheet_to_json<Record<string, string>>(sheet);
    expect(book.SheetNames).toEqual(['Betegkarton']);
    expect(XLSX.utils.decode_range(sheet['!ref']!).e.r).toBe(1);
    expect(row.e02_j01_potlas).toBe('P02');
    expect(Object.keys(row).filter((key) => /^valtozas\d+_naplo$/.test(key))).toHaveLength(2800);
    expect(row.valtozas01_naplo + row.valtozas01_naplo_folytatas_2).toContain('a'.repeat(32768));
    const last = Object.fromEntries(
      row.valtozas2800_naplo.split('\n').map((line) => {
        const split = line.indexOf('=');
        return [line.slice(0, split), JSON.parse(line.slice(split + 1))];
      }),
    );
    expect(last).toEqual({
      azon: '2799',
      field_name: 'note',
      old_value: null,
      new_value: change.new_value,
      changed_at: change.changed_at,
      changed_by: 'tester',
    });
    expect(Object.values(sheet).some((cell) => cell.f)).toBe(false);
  });
  it('does not silently truncate or spill onto another sheet', () => {
    const row = Object.fromEntries(Array.from({ length: 16385 }, (_, i) => ['a' + i, i]));
    expect(() => workbook([row], 'Test')).toThrow(SpreadsheetLimitError);
  });
});
