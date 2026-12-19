import { manageTimeSlot } from '@/lib/time-slot-management';
import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { authedHandler, roleHandler } from '@/lib/api/route-handler';

export const dynamic = 'force-dynamic';

export const GET = authedHandler(async (req, { auth }) => {
  const pool = getDbPool();

  const searchParams = req.nextUrl.searchParams;
  const page = parseInt(searchParams.get('page') || '1', 10);
  // Hardcap a limitre, hogy a kliens ne tudjon véletlen 100k sort lekérni
  // (a `useAppointmentBooking` hook history-ja: 100 oldal × 100 = 10k slot
  // szekvenciálisan).
  const rawLimit = parseInt(searchParams.get('limit') || '50', 10);
  const limit = Math.max(1, Math.min(rawLimit, 500));
  const offset = (page - 1) * limit;

  const onlyAvailable = searchParams.get('onlyAvailable') === 'true';
  const slotPurpose = searchParams.get('slotPurpose');
  /**
   * `from` paraméter — ha megadott ISO dátum, csak az ettől kezdődő slotokat
   * adjuk vissza. A `useAppointmentBooking` korábban kliens-oldalon szűrt
   * `now() - 4 óra`-ra, de így minden slot (akár évek óta múltbeli) átment
   * a wire-on. A backend-szintű szűréssel a 10k+ múltbeli sor kikerül.
   */
  const fromRaw = searchParams.get('from');
  const fromDate = fromRaw ? new Date(fromRaw) : null;
  const hasFrom = fromDate !== null && !Number.isNaN(fromDate.getTime());

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (onlyAvailable) {
    whereParts.push(`ats.status = 'available'`);
  }
  if (hasFrom) {
    params.push(fromDate!.toISOString());
    whereParts.push(`ats.start_time >= $${params.length}`);
  }
  if (slotPurpose && ['consult', 'work', 'control'].includes(slotPurpose)) {
    params.push(slotPurpose);
    whereParts.push(`COALESCE(ats.slot_purpose, 'flexible') IN ($${params.length}, 'flexible')`);
  }
  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  const countQuery = `
    SELECT COUNT(*) as total
    FROM available_time_slots ats
    JOIN users u ON ats.user_id = u.id
    ${whereClause}
  `;
  const countResult = await pool.query(countQuery, params);

  const dataParams = [...params, limit.toString(), offset.toString()];
  const query = `
    SELECT 
      ats.id,
      ats.start_time as "startTime",
      ats.status,
      ats.cim,
      ats.teremszam,
      ats.created_at as "createdAt",
      ats.updated_at as "updatedAt",
      u.email as "userEmail",
      u.doktor_neve as "dentistName",
      ats.slot_purpose as "slotPurpose",
      ats.source,
      ats.state,
      ats.duration_minutes as "durationMinutes"
    FROM available_time_slots ats
    JOIN users u ON ats.user_id = u.id
    ${whereClause}
    ORDER BY ats.start_time ASC, ats.id ASC
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;

  const result = await pool.query(query, dataParams);

  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const timeSlots = result.rows.map((row: { cim?: string | null; [key: string]: unknown }) => ({
    ...row,
    cim: row.cim || DEFAULT_CIM,
  }));

  const total = parseInt(countResult.rows[0].total, 10);
  const totalPages = Math.ceil(total / limit);

  return NextResponse.json({
    timeSlots,
    pagination: {
      page,
      limit,
      total,
      totalPages,
    }
  });
});

export const POST = roleHandler(['fogpótlástanász', 'admin'], async (req, { auth }) => {
  const result = await manageTimeSlot(auth, { kind: 'create', body: await req.json().catch(() => null) });
  return NextResponse.json(result, { status: 201 });
});
