import { chronological, object, timeline, type ChartRecords, type RecordData } from './export-source';
import { addCell, addField, code, columnLimit, workbook, type FlatRow } from './spreadsheet';

const hidden =
  /(?:^|_)(?:password|password_hash|secret|token|key_hash|request_key|request_hash|ip_address|file_path|signed_url|archive|expected|access_code|otp|session_id)(?:_|$)/;
const numeric =
  /^(daily|years|amount|dose|gy|fractions|pack_years|weight|height|age|duration|qty|quantity|smoking_years|dose_gy|dohanyzas_szam_ertek|radioterapia_dozis_gy)$/;
const serial = (n: number) => String(n + 1).padStart(2, '0');
const drinkCell = /_drinks\d+_(?:ml|abv|count)$/;

function flatten(row: FlatRow, header: string, value: unknown, key = '', put = addCell): void {
  if (Array.isArray(value)) {
    if (!value.length) put(row, header + '_db', 0);
    // Steps and scalar lists have a deliberate order. Only dated repeated facts are re-sorted.
    const dated = value.some((item) => timeline(object(item)));
    const items = dated ? value.slice().sort((a, b) => chronological(object(a), object(b))) : value;
    items.forEach((item, index) => flatten(row, header + serial(index), item, '', put));
  } else if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) put(row, header + '_db', 0);
    for (const [field, item] of entries) {
      const fieldCode = code(field);
      if (hidden.test(fieldCode)) continue;
      flatten(row, header ? header + '_' + fieldCode : fieldCode, item, fieldCode, put);
    }
  } else if (typeof value === 'string') {
    if (
      key === 'components' &&
      header.includes('_tnm') &&
      value.startsWith('{') &&
      typeof priorValue(value) === 'object'
    ) {
      flatten(row, header, priorValue(value), '', put);
    } else if (
      (key === 'alcohol_litres' || drinkCell.test(header)) &&
      /^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e-\d+)?$/.test(value.trim()) &&
      Number.isFinite(Number(value.replace(',', '.')))
    ) {
      put(row, header, Number(value.replace(',', '.')));
    } else if (key === 'comorbidities' && value.includes('; ')) {
      flatten(row, header, value.split('; '), '', put);
    } else if (
      (key === 'defects' || key === 'reconstruction' || key === 'region' || (key === 'type' && header.includes('_medication'))) &&
      value.includes(' · ')
    ) {
      flatten(row, header, value.split(' · '), '', put);
    } else if (numeric.test(key) && /^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/.test(value) && value.length < 16) {
      put(row, header, Number(value.replace(',', '.')));
    } else put(row, header, value);
  } else put(row, header, typeof value === 'number' || typeof value === 'boolean' ? value : null);
}

function priorValue(value: unknown) {
  // History can include JSON serialized by the old PUT handler.
  if (typeof value === 'string' && /^[\[{]/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      /* ordinary text */
    }
  }
  return value;
}

function fields(section: string, item: RecordData, patient: string): RecordData {
  const values = { ...item };
  delete values.patient_id;
  if (section === 'dokumentum') {
    values.hivatkozas = '/api/patients/' + patient + '/documents/' + item.id;
  }
  if (
    section === 'valtozas' &&
    /(?:fogak|implantatumok|raszter|terv_|terv[A-Z]|tipusok|rendellenessegek)/i.test(String(item.field_name))
  ) {
    values.old_value = priorValue(item.old_value);
    values.new_value = priorValue(item.new_value);
  }
  if (section === 'vizsgalat') {
    values.mentesi_allapot =
      item.current_review_id && item.current_review_id !== item.id ? 'Korábbi változat' : 'Végleges';
  }
  if (section === 'piszkozat' || section === 'piszkozat_verzio') {
    values.mentesi_allapot = item.final_review_id ? 'Véglegesített piszkozat' : 'Piszkozat';
  }
  const aliases: Record<string, string> = { id: 'azon' };
  if (section === 'p') aliases.delivery_date = 'atadas';
  if (section === 'v') aliases.occurred_on = 'datum';
  if (section === 'j') {
    aliases.prosthesis_id = 'potlas';
    if (item.repair_type || item.type) aliases[item.repair_type ? 'repair_type' : 'type'] = 'tipus';
    else aliases.reason = 'tipus';
  }
  return Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      Object.prototype.hasOwnProperty.call(aliases, field) ? aliases[field] : field,
      value,
    ]),
  );
}

/** One record per entity. Foreign keys remain original IDs even across repair episodes. */
function buildRow(chart: ChartRecords, compactHistory: boolean): FlatRow {
  const { id, nev, szuletesi_datum, nem, ...other } = chart.beteg[0];
  const episodes = (chart.epizod ?? []).slice().sort(chronological);
  const row: FlatRow = Object.create(null);
  addCell(row, 'beteg_azon', String(id));
  addCell(row, 'nev', String(nev ?? ''));
  addCell(row, 'szuletesi_datum', szuletesi_datum ? String(szuletesi_datum) : null);
  addCell(row, 'nem', nem === 'ferfi' ? 'Férfi' : nem === 'no' ? 'Nő' : nem ? String(nem) : null);
  addCell(row, 'epizod_db', episodes.length);
  addCell(row, 'potlas_db', chart.p?.length ?? 0);
  flatten(row, '', other);
  const groups = new Map<unknown, Array<[string, RecordData]>>();
  const keys = new Set(episodes.map((e) => e.id));
  for (const [section, items] of Object.entries(chart)) {
    if (section === 'beteg' || section === 'epizod') continue;
    for (const item of items.slice().sort(chronological)) {
      // Unassigned records are retained, without guessing an episode based on time.
      const owner = keys.has(item.episode_id) ? item.episode_id : null;
      if (!groups.has(owner)) groups.set(owner, []);
      groups.get(owner)!.push([section, item]);
    }
  }
  const writeGroup = (owner: unknown, prefix: string) => {
    const counts: Record<string, number> = {};
    for (const [section, item] of groups.get(owner) ?? []) {
      const n = counts[section] ?? 0;
      counts[section] = n + 1;
      const name = prefix + section + serial(n);
      const values = fields(section, item, String(id));
      if (compactHistory && section === 'valtozas') {
        // Keep the same filtered, typed fields. One event per column, one field
        // per line. Quoting each scalar distinguishes null, "null", 0 and false
        // and preserves embedded newlines. Oversize entries use continuation cells.
        const event: FlatRow = Object.create(null);
        flatten(event, '', values, '', addField);
        const lines = Object.entries(event).map(([field, value]) => field + '=' + JSON.stringify(value));
        addCell(row, name + '_naplo', lines.join('\n'));
      } else {
        flatten(row, name, values);
      }
    }
  };
  writeGroup(null, '');
  episodes.forEach((episode, index) => {
    const prefix = 'e' + serial(index);
    flatten(row, prefix, fields('epizod', episode, String(id)));
    writeGroup(episode.id, prefix + '_');
  });
  return row;
}

export function patientExportRow(chart: ChartRecords): FlatRow {
  const row = buildRow(chart, false);
  return chart.valtozas?.length && Object.keys(row).length > columnLimit ? buildRow(chart, true) : row;
}

export function patientWorkbook(chart: ChartRecords, origin: string) {
  return workbook([patientExportRow(chart)], 'Betegkarton', origin);
}
