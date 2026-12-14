import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { canConsumeSlot } from '@/lib/scheduling-service';

export const dynamic = 'force-dynamic';

const slotCursor = z.object({
  afterStart: z.string().datetime({ offset: true }),
  afterId: z.string().uuid(),
});

export const GET = roleHandler(['admin', 'beutalo_orvos', 'fogpótlástanász'], async (req) => {
  const searchParams = req.nextUrl.searchParams;
  const pool = searchParams.get('pool') || 'work';
  const durationMinutes = parseInt(searchParams.get('durationMinutes') || '30', 10);
  const windowStart = searchParams.get('windowStart');
  const windowEnd = searchParams.get('windowEnd');
  const providerId = searchParams.get('providerId');
  /** When set, list earliest free slots from max(now, windowStart) with no upper window bound (manual / one-by-one booking). */
  const nearestFree = searchParams.get('nearestFree') === '1';
  const limit = Math.min(50, parseInt(searchParams.get('limit') || '20', 10));
  const afterStart = searchParams.get('afterStart');
  const afterId = searchParams.get('afterId');
  const cursor = afterStart === null && afterId === null ? null : slotCursor.safeParse({ afterStart, afterId });
  if (cursor && !cursor.success) {
    return NextResponse.json({ error: 'Érvénytelen lapozási adatok.' }, { status: 400 });
  }

  const validPools = ['consult', 'work', 'control'];
  if (!validPools.includes(pool)) {
    return NextResponse.json(
      { error: 'pool érvényes értékek: consult, work, control' },
      { status: 400 }
    );
  }

  const db = getDbPool();

  let whereClause = `WHERE ats.state = 'free' AND ats.start_time > CURRENT_TIMESTAMP`;
  const params: unknown[] = [];
  let paramIndex = 1;

  if (pool) {
    whereClause += ` AND (ats.slot_purpose = $${paramIndex} OR ats.slot_purpose IS NULL OR ats.slot_purpose = 'flexible')`;
    params.push(pool);
    paramIndex++;
  }

  if (durationMinutes > 0) {
    whereClause += ` AND (ats.duration_minutes >= $${paramIndex} OR ats.duration_minutes IS NULL)`;
    params.push(durationMinutes);
    paramIndex++;
  }

  if (nearestFree) {
    if (windowStart) {
      whereClause += ` AND ats.start_time >= GREATEST(CURRENT_TIMESTAMP, $${paramIndex}::timestamptz)`;
      params.push(windowStart);
      paramIndex++;
    }
  } else {
    if (windowStart) {
      whereClause += ` AND ats.start_time >= $${paramIndex}`;
      params.push(windowStart);
      paramIndex++;
    }

    if (windowEnd) {
      whereClause += ` AND ats.start_time <= $${paramIndex}`;
      params.push(windowEnd);
      paramIndex++;
    }
  }

  if (providerId) {
    whereClause += ` AND ats.user_id = $${paramIndex}`;
    params.push(providerId);
    paramIndex++;
  }

  // The last slot may already have been booked or removed. Continue from its
  // original key, including other clinicians' slots at exactly the same time.
  if (cursor) {
    whereClause += ` AND (ats.start_time, ats.id) > ($${paramIndex}::timestamptz, $${paramIndex + 1}::uuid)`;
    params.push(cursor.data.afterStart, cursor.data.afterId);
    paramIndex += 2;
  }

  params.push(limit);
  // Preserve PostgreSQL microseconds across pages. A pg Date loses them.
  const startTime = searchParams.get('paged') === '1' ? 'to_json(ats.start_time)' : 'ats.start_time';
  const result = await db.query(
    `SELECT ats.id, ${startTime} as "startTime", ats.duration_minutes as "durationMinutes",
            ats.slot_purpose as "slotPurpose", ats.state,
            u.email as "dentistEmail", u.doktor_neve as "dentistName", u.id as "dentistUserId"
     FROM available_time_slots ats
     JOIN users u ON ats.user_id = u.id
     ${whereClause}
     ORDER BY ats.start_time ASC, ats.id ASC
     LIMIT $${paramIndex}`,
    params
  );

  const slots = result.rows.filter((s: { state: string }) => canConsumeSlot(s.state));

  const queryEcho = {
    pool,
    duration: durationMinutes,
    windowStartISO: windowStart ?? null,
    windowEndISO: nearestFree ? null : windowEnd ?? null,
    nearestFree,
    provider: providerId ?? 'all',
  };

  return NextResponse.json({
    slots,
    filters: { pool, durationMinutes, windowStart, windowEnd, providerId, nearestFree },
    queryEcho,
  });
});
