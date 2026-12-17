import { NextResponse } from 'next/server';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import { confirmOhipAnchor } from '@/lib/ohip14-anchor';
import { logActivity } from '@/lib/activity';

export const dynamic = 'force-dynamic';

export const POST = roleHandler(
  ['admin', 'fogpótlástanász', 'beutalo_orvos'],
  async (req, { params, auth }) => {
    const input = await req.json().catch(() => null);
    const anchor = await confirmOhipAnchor(getDbPool(), params.id, auth, input);
    await logActivity(
      req,
      auth.email,
      'ohip14_anchor_confirmed',
      JSON.stringify({ patientId: params.id, episodeId: anchor.episodeId }),
    );
    return NextResponse.json({ anchor }, { status: 201 });
  },
);
