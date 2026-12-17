import { NextResponse } from 'next/server';
import { workbook, downloadHeaders, SpreadsheetLimitError, type FlatRow } from '@/lib/patient-chart/spreadsheet';
import { getDbPool } from '@/lib/db';
import { roleHandler } from '@/lib/api/route-handler';
import {
  createAnalysisExport,
  CURRENT_EXPORT_SCHEMA_VERSION,
} from '@/lib/research-registry/export-service';
import { getComplianceFeatureFlag } from '@/lib/research-registry/feature-flags';
import { chartUnits, researchObservations, sourceDateFields, type ChartUnit } from '@/lib/research-registry/chart-observations';
import {
  assertResearchExportModeAllowsCohortExport,
  ResearchExportBlockedError,
  filterPatientsEligibleForResearchExport,
} from '@/lib/research-registry/research-export-gate';

export const dynamic = 'force-dynamic';

/** GET — recent frozen analysis exports */
export const GET = roleHandler(['admin'], async (req) => {
  const enabled = await getComplianceFeatureFlag('research_export_pipeline');
  if (!enabled) {
    return NextResponse.json({ enabled: false, exports: [] });
  }

  const limit = Math.min(
    50,
    Math.max(1, parseInt(req.nextUrl.searchParams.get('limit') ?? '10', 10) || 10)
  );

  const pool = getDbPool();
  const r = await pool.query(
    `SELECT id, export_label, schema_version, row_count, content_hash, created_at, status,
            query_definition->>'observationUnit' AS "observationUnit", query_definition->>'sourceDateField' AS "sourceDateField"
     FROM analysis_exports
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit]
  );

  return NextResponse.json({ enabled: true, exports: r.rows });
});

/** POST — register frozen research export (de-identified patient cohort) */
export const POST = roleHandler(['admin', 'fogpótlástanász'], async (req, { auth }) => {
  const enabled = await getComplianceFeatureFlag('research_export_pipeline');
  if (!enabled) {
    return NextResponse.json(
      { error: 'research_export_pipeline flag is disabled' },
      { status: 403 }
    );
  }

  if (auth.restrictedView) return NextResponse.json({error:'Korlátozott nézetből nem indítható kutatási export.'},{status:403});
  const body = (await req.json().catch(() => ({}))) as {
    download?: boolean;
    exportLabel?: string;
    source?: 'patients' | 'custom';
    observationUnit?: ChartUnit;
    rows?: Record<string, unknown>[];
    keyColumns?: string[];
    queryDefinition?: Record<string, unknown>;
    filterPolicy?: Record<string, unknown>;
  };

  const pool = getDbPool();
  let rows: Record<string, unknown>[] = body.rows ?? [];
  let patientIds: string[] = [];

  const cohort = body.source === 'patients' || (!body.rows?.length && body.source !== 'custom');
  const unit = body.observationUnit ?? 'patient';
  if (!chartUnits.includes(unit)) return NextResponse.json({error:'Érvénytelen megfigyelési egység.'},{status:400});
  const clinical = unit==='wide' || unit==='long';
  if (clinical && (!cohort || body.rows || body.source!=='patients')) {
    return NextResponse.json({error:'A klinikai kutatási nézet csak ellenőrzött betegadatokból készülhet.'},{status:400});
  }
  if (cohort) {
    try {
      await assertResearchExportModeAllowsCohortExport(pool);
    } catch (e) {
      if (e instanceof ResearchExportBlockedError) {
        return NextResponse.json({ error: e.message }, { status: 403 });
      }
      throw e;
    }

    const patients = await pool.query(`
      SELECT p.id, p.nem, p.szuletesi_datum, p.iranyitoszam, p.domain_revision,
             (p.created_at AT TIME ZONE 'Europe/Budapest')::date::text AS source_day,
             p.legacy_compliance_status, a.kezelesre_erkezes_indoka,
             COALESCE(na.reason_map, '{}'::json) AS field_na_reasons
      FROM patients p
      LEFT JOIN patient_anamnesis a ON a.patient_id = p.id
      LEFT JOIN LATERAL (
        SELECT json_object_agg(field_key, reason_code) AS reason_map
        FROM patient_field_na
        WHERE patient_id = p.id
      ) na ON true
    `);
    const allIds = patients.rows.map((r) => String(r.id));
    const { eligible, excluded } = await filterPatientsEligibleForResearchExport(
      allIds,
      pool
    );
    if (eligible.length === 0) {
      return NextResponse.json(
        {
          error:
            'Nincs exportálható beteg (consent / compliance). Kutatási export jelenleg nem aktív.',
          excludedCount: excluded.length,
        },
        { status: 403 }
      );
    }
    const eligibleSet = new Set(eligible);
    const filtered = patients.rows.filter((r) => eligibleSet.has(String(r.id)));
    ({rows,patientIds} = await researchObservations(pool,filtered,unit));
  }

  let file: Uint8Array | undefined;
  if (clinical && body.download === true) {
    if (!rows.length) return NextResponse.json({error:'Nincs exportálható vizsgálat vagy epizód.'},{status:404});
    try {
      file = workbook(rows as FlatRow[], unit === 'wide' ? 'Epizódok' : 'Események');
    } catch (e) {
      if (e instanceof SpreadsheetLimitError) return NextResponse.json({error:e.message},{status:422});
      throw e;
    }
  }
  // A withdrawal while the workbook was being assembled invalidates the entire file.
  if (clinical) {
    const current = await filterPatientsEligibleForResearchExport(patientIds,pool);
    if (current.excluded.length || current.eligible.length !== patientIds.length) {
      return NextResponse.json({error:'A kutatási jogosultság megváltozott. Indítsd újra az exportot.'},{status:403});
    }
  }
  const keyColumns = clinical ? ['beteg','epizod','datum','forras','azon'] :
    cohort ? ['anonymizedSubjectKey','observationKey'] : body.keyColumns ?? ['anonymizedSubjectKey', 'ageBandStart', 'regionPrefix', 'nem'];

  const exportLabel =
    body.exportLabel?.trim() ||
    `research_cohort_${new Date().toISOString().slice(0, 10)}`;

  const result = await createAnalysisExport(
    {
      exportLabel,
      schemaVersion: clinical ? '1.4' : cohort ? '1.2' : CURRENT_EXPORT_SCHEMA_VERSION,
      queryDefinition: cohort
        ? {...body.queryDefinition,source:'patients',observationUnit:unit,sourceDateField:sourceDateFields[unit]}
        : body.queryDefinition ?? {source:'custom'},
      filterPolicy: body.filterPolicy ?? {},
      rows,
      keyColumns,
      createdBy: auth.email,
      patientIds,
    },
    pool
  );

  if (!result) {
    return NextResponse.json(
      { error: 'Export pipeline unavailable' },
      { status: 503 }
    );
  }

  if (file) return new NextResponse(new Uint8Array(file), {headers:{
    ...downloadHeaders('kutatas-' + unit),
    'X-Export-Id':result.id,
    'X-Row-Count':String(rows.length),
  }});
  return NextResponse.json(
    {
      exportId: result.id,
      contentHash: result.contentHash,
      rowCount: rows.length,
      ...(cohort ? {observationUnit:unit,sourceDateField:sourceDateFields[unit]} : {}),
    },
    { status: 201 }
  );
});
