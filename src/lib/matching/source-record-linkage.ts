import { Prisma, PrismaClient } from '@prisma/client';

export interface SourceRecordLinkagePlanItem {
  sourceRecordId: string;
  sourceName: 'OMAHA_HOTLINE' | 'DOUGLAS_COUNTY_TAX_LIEN';
  externalRecordId: string;
  childTable: 'hotline_reports' | 'tax_lien_records';
  childId: string;
  targetPropertyId: string;
  targetMatchedStatus: string;
  isHistoricalSnapshot: boolean;
}

export interface SourceRecordLinkageConflict {
  sourceRecordId: string;
  sourceName: string;
  existingPropertyId: string | null;
  childPropertyId: string;
  reason: string;
}

export interface SourceRecordLinkageAuditReport {
  dryRun: boolean;
  hotlineConfirmedChecked: number;
  hotlineLatestNeedsRepair: number;
  hotlineHistoricalSnapshotsNeedsRepair: number;
  hotlineAlreadySynced: number;
  taxLienMatchedChecked: number;
  taxLienLatestNeedsRepair: number;
  taxLienAlreadySynced: number;
  conflictsDetected: number;
  appliedUpdates: number;
  plannedUpdates: SourceRecordLinkagePlanItem[];
  conflicts: SourceRecordLinkageConflict[];
}

/**
 * Deterministic, idempotent planner and optional repair utility for `source_records.propertyId`
 * linkage drift on confirmed Omaha Hotline and exact-PIN Douglas County Tax-Lien records.
 *
 * Strict Safety Invariants:
 * 1. ONLY propagates `propertyId` from already-confirmed canonical child rows:
 *    - `hotline_reports` where `matchStatus = 'CONFIRMED'` and `propertyId IS NOT NULL`
 *    - `tax_lien_records` where `matchStatus = 'MATCHED_TO_CANONICAL_PROPERTY'` and `propertyId IS NOT NULL`
 * 2. NEVER performs fuzzy or ambiguous matching and NEVER attaches unmatched/excluded/quarantined rows.
 * 3. Fails closed on any conflict where a `source_records` row already points to a different `propertyId`.
 * 4. Preserves all `Property.municipalJurisdiction` values and all existing child-to-parcel links.
 * 5. `dryRun: true` (default) performs strictly read-only queries with ZERO database mutations.
 */
export async function reconcileConfirmedSourceRecordLinkage(
  prisma: PrismaClient | Prisma.TransactionClient,
  options: { dryRun?: boolean; includeHistoricalHotlineSnapshots?: boolean } = {}
): Promise<SourceRecordLinkageAuditReport> {
  const dryRun = options.dryRun ?? true;
  const includeHistorical = options.includeHistoricalHotlineSnapshots ?? true;

  const report: SourceRecordLinkageAuditReport = {
    dryRun,
    hotlineConfirmedChecked: 0,
    hotlineLatestNeedsRepair: 0,
    hotlineHistoricalSnapshotsNeedsRepair: 0,
    hotlineAlreadySynced: 0,
    taxLienMatchedChecked: 0,
    taxLienLatestNeedsRepair: 0,
    taxLienAlreadySynced: 0,
    conflictsDetected: 0,
    appliedUpdates: 0,
    plannedUpdates: [],
    conflicts: [],
  };

  const plannedBySourceId = new Map<string, SourceRecordLinkagePlanItem>();

  // 1. Confirmed Omaha Hotline reports (exact 1:1 via latestSourceRecordId + optional prior globalId snapshots)
  const confirmedHotline = await prisma.hotlineReport.findMany({
    where: {
      matchStatus: 'CONFIRMED',
      propertyId: { not: null },
    },
    select: {
      id: true,
      sourceGlobalId: true,
      propertyId: true,
      latestSourceRecordId: true,
      latestSourceRecord: {
        select: {
          id: true,
          sourceRecordId: true,
          propertyId: true,
          matchedStatus: true,
        },
      },
    },
  });

  report.hotlineConfirmedChecked = confirmedHotline.length;
  const confirmedByGlobalId = new Map<string, { id: string; propertyId: string; latestSourceRecordId: string | null }>();

  for (const h of confirmedHotline) {
    if (!h.propertyId) continue;
    confirmedByGlobalId.set(h.sourceGlobalId, {
      id: h.id,
      propertyId: h.propertyId,
      latestSourceRecordId: h.latestSourceRecordId,
    });

    const sr = h.latestSourceRecord;
    if (!sr) continue;

    if (sr.propertyId === h.propertyId && sr.matchedStatus === 'CONFIRMED') {
      report.hotlineAlreadySynced++;
      continue;
    }

    if (sr.propertyId && sr.propertyId !== h.propertyId) {
      report.conflictsDetected++;
      report.conflicts.push({
        sourceRecordId: sr.id,
        sourceName: 'OMAHA_HOTLINE',
        existingPropertyId: sr.propertyId,
        childPropertyId: h.propertyId,
        reason: `HotlineReport ${h.id} points to ${h.propertyId} while latest SourceRecord ${sr.id} points to ${sr.propertyId}`,
      });
      continue;
    }

    report.hotlineLatestNeedsRepair++;
    plannedBySourceId.set(sr.id, {
      sourceRecordId: sr.id,
      sourceName: 'OMAHA_HOTLINE',
      externalRecordId: sr.sourceRecordId,
      childTable: 'hotline_reports',
      childId: h.id,
      targetPropertyId: h.propertyId,
      targetMatchedStatus: 'CONFIRMED',
      isHistoricalSnapshot: false,
    });
  }

  // Optional: propagate confirmed linkage to prior immutable snapshots of the same exact sourceGlobalId
  if (includeHistorical && confirmedByGlobalId.size > 0) {
    const hotlineSources = await prisma.sourceRecord.findMany({
      where: {
        sourceName: 'OMAHA_HOTLINE',
        propertyId: null,
      },
      select: {
        id: true,
        sourceRecordId: true,
        propertyId: true,
        matchedStatus: true,
      },
    });

    for (const sr of hotlineSources) {
      if (plannedBySourceId.has(sr.id)) continue;
      const globalIdPrefix = sr.sourceRecordId.split('@')[0];
      const confirmed = confirmedByGlobalId.get(globalIdPrefix);
      if (!confirmed) continue;

      report.hotlineHistoricalSnapshotsNeedsRepair++;
      plannedBySourceId.set(sr.id, {
        sourceRecordId: sr.id,
        sourceName: 'OMAHA_HOTLINE',
        externalRecordId: sr.sourceRecordId,
        childTable: 'hotline_reports',
        childId: confirmed.id,
        targetPropertyId: confirmed.propertyId,
        targetMatchedStatus: 'CONFIRMED',
        isHistoricalSnapshot: true,
      });
    }
  }

  // 2. Exact-PIN Matched Douglas County Tax-Lien records
  const matchedTaxLiens = await prisma.taxLienRecord.findMany({
    where: {
      matchStatus: 'MATCHED_TO_CANONICAL_PROPERTY',
      propertyId: { not: null },
    },
    select: {
      id: true,
      sourcePin: true,
      propertyId: true,
      latestSourceRecordId: true,
      latestSourceRecord: {
        select: {
          id: true,
          sourceRecordId: true,
          propertyId: true,
          matchedStatus: true,
        },
      },
    },
  });

  report.taxLienMatchedChecked = matchedTaxLiens.length;

  for (const t of matchedTaxLiens) {
    if (!t.propertyId) continue;
    const sr = t.latestSourceRecord;
    if (!sr) continue;

    if (sr.propertyId === t.propertyId && sr.matchedStatus === 'MATCHED') {
      report.taxLienAlreadySynced++;
      continue;
    }

    if (sr.propertyId && sr.propertyId !== t.propertyId) {
      report.conflictsDetected++;
      report.conflicts.push({
        sourceRecordId: sr.id,
        sourceName: 'DOUGLAS_COUNTY_TAX_LIEN',
        existingPropertyId: sr.propertyId,
        childPropertyId: t.propertyId,
        reason: `TaxLienRecord ${t.id} (PIN ${t.sourcePin}) points to ${t.propertyId} while latest SourceRecord ${sr.id} points to ${sr.propertyId}`,
      });
      continue;
    }

    report.taxLienLatestNeedsRepair++;
    plannedBySourceId.set(sr.id, {
      sourceRecordId: sr.id,
      sourceName: 'DOUGLAS_COUNTY_TAX_LIEN',
      externalRecordId: sr.sourceRecordId,
      childTable: 'tax_lien_records',
      childId: t.id,
      targetPropertyId: t.propertyId,
      targetMatchedStatus: 'MATCHED',
      isHistoricalSnapshot: false,
    });
  }

  report.plannedUpdates = Array.from(plannedBySourceId.values());

  // 3. Apply updates ONLY when explicitly authorized (`dryRun === false`) and zero conflicts detected
  if (!dryRun && report.conflictsDetected === 0) {
    for (const item of report.plannedUpdates) {
      const updated = await prisma.sourceRecord.updateMany({
        where: {
          id: item.sourceRecordId,
          OR: [{ propertyId: null }, { propertyId: item.targetPropertyId }],
        },
        data: {
          propertyId: item.targetPropertyId,
          matchedStatus: item.targetMatchedStatus,
        },
      });
      report.appliedUpdates += updated.count;
    }
  }

  return report;
}
