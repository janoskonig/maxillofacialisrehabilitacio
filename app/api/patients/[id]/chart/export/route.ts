import { NextResponse } from 'next/server';
import { roleHandler } from '@/lib/api/route-handler';
import { logActivityWithAuth } from '@/lib/activity';
import { getDbPool } from '@/lib/db';
import { isValidUUID } from '@/lib/validation';
import { readPatientRecords } from '@/lib/patient-chart/export-source';
import { patientWorkbook } from '@/lib/patient-chart/patient-export';
import { downloadHeaders, SpreadsheetLimitError } from '@/lib/patient-chart/spreadsheet';

export const dynamic = 'force-dynamic';
const failure = (status: number, error: string) =>
  NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });

// The same clinical role and restricted-view checks as document export.
// The only query scope is the chart ID. Never accept an episode, a client payload or a list of IDs.
export const GET = roleHandler(
  ['admin', 'fogpótlástanász', 'beutalo_orvos'],
  async (req, { params, auth }) => {
    if (auth.restrictedView) return failure(403, 'Korlátozott nézetből nem tölthető le a betegkarton.');
    if (!isValidUUID(params.id)) return failure(400, 'Érvénytelen betegazonosító.');
    const id = params.id.toLowerCase();
    const records = await readPatientRecords(getDbPool(), id);
    if (!records) return failure(404, 'A beteg nem található.');
    try {
      const bytes = patientWorkbook(records, process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin);
      const logged = await logActivityWithAuth(req, auth, 'patient_chart_exported', id, {
        skipAdminNotificationQueue: true,
      });
      if (!logged) return failure(503, 'A letöltés naplózása sikertelen. Próbáld újra később.');
      return new NextResponse(new Uint8Array(bytes), { headers: downloadHeaders('betegkarton') });
    } catch (error) {
      if (error instanceof SpreadsheetLimitError) return failure(422, error.message);
      throw error;
    }
  },
);
