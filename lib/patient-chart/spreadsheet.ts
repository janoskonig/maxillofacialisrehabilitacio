import * as XLSX from 'xlsx';

/** Typed values only. Text from records never enters a formula or a relationship. */
export type Cell = string | number | boolean | null;
export type FlatRow = Record<string, Cell>;
export const columnLimit = 16_384;
const textLimit = 32_767;

export class SpreadsheetLimitError extends Error {
  constructor() {
    super('Az összes adat nem fér el egy Excel-sorban (16 384 oszlop). Hiányos fájl nem készült.');
  }
}

export function code(key: string) {
  return (
    key
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'adat'
  );
}

export function addField(row: FlatRow, header: string, value: Cell) {
  let candidate = header;
  for (let n = 2; Object.prototype.hasOwnProperty.call(row, candidate); n++) candidate = header + '_' + n;
  row[candidate] = value;
}

/** Split by UTF-16 units without cutting surrogate pairs or losing whitespace. */
export function addCell(row: FlatRow, header: string, value: Cell) {
  if (typeof value !== 'string' || value.length <= textLimit) return addField(row, header, value);
  let offset = 0;
  let part = 1;
  while (offset < value.length) {
    let end = Math.min(offset + textLimit, value.length);
    if (end < value.length && /[\ud800-\udbff]/.test(value[end - 1])) end--;
    addField(row, part === 1 ? header : header + '_folytatas_' + part, value.slice(offset, end));
    offset = end;
    part++;
  }
}

// Do not coerce date-like free text, partial dates, IDs, postal codes or TAJ numbers.
function excelCell(header: string, value: Exclude<Cell, null>): XLSX.CellObject {
  if (typeof value === 'boolean') return { t: 'b', v: value };
  if (typeof value === 'number') return { t: 'n', v: value };
  if (
    /(?:^|_)(?:date|day|on|datum|datuma|idopont|ideje|atadas|kezdet|lezaras|start|end|from|until|diagnosed|onset|accident|last)$/.test(
      header,
    ) &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '1900-03-01'
  ) {
    const time = Date.parse(value + 'T00:00:00Z');
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value) {
      return { t: 'n', v: time / 86400000 + 25569, z: 'yyyy-mm-dd' };
    }
  }
  if (/(?:_at|_time)$/.test(header) && /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d/.test(value)) {
    const time = Date.parse(value);
    if (Number.isFinite(time))
      return { t: 'n', v: time / 86400000 + 25569, z: 'yyyy-mm-dd hh:mm:ss.000" UTC"' };
  }
  return { t: 's', v: value };
}

export function workbook(rows: FlatRow[], name: string, documentOrigin?: string): Uint8Array {
  const headers = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (key.length > textLimit || (headers.size === columnLimit && !headers.has(key)))
        throw new SpreadsheetLimitError();
      headers.add(key);
    }
  }
  if (!headers.size || rows.length > 1_048_575) throw new SpreadsheetLimitError();
  const sheet: XLSX.WorkSheet = {};
  const widths: XLSX.ColInfo[] = [];
  Array.from(headers).forEach((header, index) => {
    const column = XLSX.utils.encode_col(index);
    sheet[column + '1'] = { t: 's', v: header };
    let width = header.length;
    rows.forEach((row, i) => {
      const value = row[header];
      if (value == null) return;
      const cell = excelCell(header, value);
      if (
        documentOrigin &&
        /^dokumentum\d+_hivatkozas$/.test(header) &&
        typeof value === 'string' &&
        /^\/api\/patients\/[a-f0-9-]{36}\/documents\/[a-f0-9-]{36}$/i.test(value)
      ) {
        cell.l = { Target: new URL(value, documentOrigin).href };
      }
      sheet[column + (i + 2)] = cell;
      width = Math.max(width, String(value).length);
    });
    widths.push({ wch: Math.max(13, Math.min(54, width + 3)) });
  });
  sheet['!cols'] = widths;
  sheet['!ref'] = 'A1:' + XLSX.utils.encode_cell({ c: headers.size - 1, r: rows.length });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, name);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

export function downloadHeaders(name: string) {
  return {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': 'attachment; filename="' + name + '.xlsx"',
  };
}
