import { HttpError } from '@/lib/auth-server';
import { validateUUID } from '@/lib/validation';

export interface HistoryPage {
  mode: 'latest' | 'before' | 'after' | 'around';
  cursor?: string;
  hasMore: boolean;
}

export function historyPage(req: Request): HistoryPage | undefined {
  if (process.env.CHAT_PAGING_DISABLED === 'true') return;
  const raw = req.headers.get('X-Chat-Page');
  if (!raw) return;
  if (raw === 'latest') return { mode: 'latest', hasMore: false };
  const [mode, id, ...extra] = raw.split('/');
  if ((mode === 'before' || mode === 'after' || mode === 'around') && id && !extra.length) {
    try { return { mode, cursor: validateUUID(id, 'Üzenet ID'), hasMore: false }; } catch { /* 400 */ }
  }
  throw new HttpError(400, 'Érvénytelen lapozási kulcs.');
}

// A kurzor is csak a jogosultság szerint látható szálban kereshető.
// Az időbélyeg a PostgreSQL-ben marad, így a mikroszekundum sem vész el.
export function pageSql(sql: string, values: unknown[], page: HistoryPage): string {
  const op = page.mode === 'around' ? '<=' : page.mode === 'after' ? '>' : '<';
  const order = page.mode === 'after' ? 'ASC' : 'DESC';
  const condition = page.cursor
    ? ' WHERE (created_at, id) ' + op + ' (SELECT created_at, id FROM visible WHERE id = $' + values.push(page.cursor) + ')'
    : '';
  return `WITH visible AS NOT MATERIALIZED (${sql}) SELECT * FROM visible${condition}
    ORDER BY created_at ${order}, id ${order} LIMIT 51`;
}

export function finishPage(rows: unknown[], page: HistoryPage | undefined, descending: boolean) {
  if (!page) return;
  page.hasMore = rows.length > 50;
  if (page.hasMore) rows.pop();
  const orderedAscending = page.mode === 'after';
  if ((descending && orderedAscending) || (!descending && !orderedAscending)) rows.reverse();
}
