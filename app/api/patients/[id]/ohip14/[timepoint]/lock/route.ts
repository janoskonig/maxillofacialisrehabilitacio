import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { HttpError } from '@/lib/auth-server';
import { withOhipEpisode } from '@/lib/ohip14-stage';
import { isOhip14Timepoint } from '@/lib/types';
import { logActivity } from '@/lib/activity';
import { writeAuditEvent } from '@/lib/research-registry/audit-events';
import { bumpDomainRevision, RevisionConflictError } from '@/lib/research-registry/entity-revision';
import { invalidateFromSource } from '@/lib/research-registry/invalidation';

export const dynamic = 'force-dynamic';

export const POST = roleHandler(['admin', 'beutalo_orvos', 'fogpótlástanász'], async (req, { auth, params }) => {
  if (auth.restrictedView) throw new HttpError(403, 'Nincs jogosultság.');
  const { id: patientId, timepoint } = params;
  if (!isOhip14Timepoint(timepoint)) throw new HttpError(400, 'Érvénytelen időpont.');
  const body = await req.json().catch(() => null);
  const episodeId = body?.episodeId ?? req.nextUrl.searchParams.get('episodeId');
  try {
    const lockedAt = await withOhipEpisode(getDbPool(), patientId, episodeId, async (db) => {
      const result = await db.query(
        `UPDATE ohip14_responses SET locked_at=now(), updated_by=$1
          WHERE patient_id=$2 AND episode_id=$3 AND timepoint=$4 AND locked_at IS NULL
          RETURNING id, locked_at`, [auth.email, patientId, episodeId, timepoint],
      );
      const row = result.rows[0];
      if (!row) throw new HttpError(409, 'A kérdőív nem található vagy már le van zárva.');
      const patientRevision = await bumpDomainRevision(db, 'patient', patientId, body?.expectedRevision);
      await writeAuditEvent(db, {
        entityType: 'ohip14_response', entityId: row.id, action: 'ohip14_locked',
        actorEmail: auth.email, actorId: auth.userId,
        reason: typeof body?.auditReason === 'string' ? body.auditReason : 'OHIP-14 clinical lock',
        oldState: { lockedAt: null, timepoint, episodeId }, newState: { lockedAt: row.locked_at, patientRevision },
      });
      await invalidateFromSource(db, 'patient', patientId, { includeMaterialized: true });
      return row.locked_at;
    });
    await logActivity(req, auth.email, 'ohip14_locked', JSON.stringify({ patientId, timepoint, episodeId }));
    return NextResponse.json({ message: 'Kérdőív sikeresen lezárva', lockedAt });
  } catch (e) {
    if (e instanceof RevisionConflictError) return NextResponse.json({
      error: 'A beteg adatai közben módosultak. Frissítse az oldalt és próbálja újra.',
      code: e.code, expectedRevision: e.expected, actualRevision: e.actual,
    }, { status: 409 });
    throw e;
  }
});
