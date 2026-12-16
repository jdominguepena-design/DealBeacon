/**
 * Fixed CSV column schemas and row serializers for DealBeacon Stage 20b.3:
 *  1. Public Omaha Property Discovery Export (`/api/properties/export`)
 *  2. Authenticated Investor Saved Properties Export (`/api/saved/export`)
 *
 * Accuracy & Privacy Guardrails:
 * - Assessed value is explicitly labeled `assessed_value_usd_not_market` and never called market value.
 * - Unmatched and unavailable assessments emit blank cells (never fabricated as 0); statutory $0/exempt
 *   rolls emit 0 alongside `ZERO_ASSESSED_OR_EXEMPT`.
 * - Missing or sentinel ZIP codes ("00000", "68000") emit blank cells.
 * - Recorded transfer dates are emitted strictly when `transferDateStatus === 'VALID'`.
 * - Multi-parcel / deed consideration and raw owner mailing street addresses are intentionally excluded.
 * - Private investor note text is intentionally excluded; only per-user note counts are exported.
 * - Internal user IDs and internal ingestion metadata are strictly excluded.
 * - 10-digit Douglas County PINs are emitted as quoted plain text (never Excel formulas).
 */

import type { RealPropertySummaryDTO } from '@/lib/repositories/property-repository';
import type { SavedPropertyExportRow } from '@/lib/repositories/investor-research-repository';
import { sanitizeAuthoritativeZip } from '@/lib/properties/discovery-constants';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import { LEAD_STATUS_LABELS, PRIORITY_LEVEL_LABELS } from '@/lib/research/constants';
import { type CsvColumn, serializeToCsv } from '@/lib/export/csv';

export const PUBLIC_PROPERTY_CSV_PROVENANCE_NOTICE =
  'Public records: Douglas County Assessor/GIS, City of Omaha, NebraskaMAP. Assessed value is not market value; transfer date does not confirm current ownership duration.';

export const SAVED_PROPERTY_CSV_PROVENANCE_NOTICE =
  'Workspace status, priority, timestamps, and note count are private user records separate from Douglas County & NebraskaMAP public records. Assessed value is not market value.';

function deriveCodeEnforcementExportStatus(
  summary: RealPropertySummaryDTO['codeEnforcementSummary']
): 'LATEST_ACTIVE_FEED' | 'ABSENT_FROM_ACTIVE_FEED' | 'HISTORICAL_ONLY' | 'NONE' {
  if (summary.hasLatestActiveFeedCase) return 'LATEST_ACTIVE_FEED';
  if (summary.hasAbsentFromActiveFeedCase) return 'ABSENT_FROM_ACTIVE_FEED';
  if (summary.hasHistoricalOnlyCase) return 'HISTORICAL_ONLY';
  return 'NONE';
}

function resolvePublicAssessedValue(
  snap: RealPropertySummaryDTO['assessmentSummary']
): number | null {
  if (!snap) return null;
  if (snap.valuationState === 'ZERO_ASSESSED_OR_EXEMPT') return 0;
  if (snap.valuationState === 'UNAVAILABLE' || snap.totalAssessedValue === null) {
    return null;
  }
  return Number.isFinite(snap.totalAssessedValue)
    ? Math.round(snap.totalAssessedValue)
    : null;
}

function resolveSavedAssessedValue(
  assessment: SavedPropertyExportRow['property']['assessment']
): number | null {
  if (assessment.valuationState === 'UNMATCHED' || assessment.valuationState === 'UNAVAILABLE') {
    return null;
  }
  if (assessment.valuationState === 'ZERO_ASSESSED_OR_EXEMPT') {
    return 0;
  }
  return assessment.totalAssessedValue !== null && Number.isFinite(assessment.totalAssessedValue)
    ? Math.round(assessment.totalAssessedValue)
    : null;
}

export const PUBLIC_PROPERTY_CSV_COLUMNS: readonly CsvColumn<RealPropertySummaryDTO>[] = [
  { key: 'parcel_pin', value: (row) => row.parcelId },
  {
    key: 'property_address',
    value: (row) => (row.hasAuthoritativeAddress ? row.address : 'Address not assigned'),
  },
  { key: 'city', value: (row) => row.city },
  { key: 'state', value: (row) => row.state },
  { key: 'zip_code', value: (row) => sanitizeAuthoritativeZip(row.zip) ?? null },
  { key: 'property_type', value: (row) => formatDisplayPropertyType(row.propertyType) },
  { key: 'county_class', value: (row) => row.countyClass },
  { key: 'year_built', value: (row) => row.yearBuilt },
  { key: 'building_sqft', value: (row) => row.squareFeet },
  { key: 'lot_size_sqft', value: (row) => row.lotSizeSqFt },
  {
    key: 'assessment_year',
    value: (row) => row.assessmentSummary?.assessmentYear ?? null,
  },
  {
    key: 'assessed_value_usd_not_market',
    value: (row) => resolvePublicAssessedValue(row.assessmentSummary),
  },
  {
    key: 'assessment_status',
    value: (row) => row.assessmentSummary?.valuationState ?? 'UNMATCHED',
  },
  {
    key: 'school_district_code',
    value: (row) => row.assessmentSummary?.schoolDistrictCode ?? null,
  },
  {
    key: 'school_district_name',
    value: (row) => row.assessmentSummary?.schoolDistrictName ?? null,
  },
  {
    key: 'last_recorded_transfer_date',
    value: (row) =>
      row.assessmentSummary?.transferDateStatus === 'VALID'
        ? row.assessmentSummary.recordedTransferDate
        : null,
  },
  {
    key: 'transfer_date_status',
    value: (row) => row.assessmentSummary?.transferDateStatus ?? 'UNMATCHED',
  },
  { key: 'county_owner_name', value: (row) => row.owner?.ownerName ?? null },
  {
    key: 'owner_classification_est',
    value: (row) => row.owner?.ownerClassification ?? 'UNKNOWN',
  },
  {
    key: 'absentee_status_est',
    value: (row) => row.owner?.absenteeStatus ?? null,
  },
  {
    key: 'out_of_state_mailing_est',
    value: (row) => row.owner?.outOfStateStatus ?? 'UNKNOWN',
  },
  {
    key: 'code_enforcement_status',
    value: (row) => deriveCodeEnforcementExportStatus(row.codeEnforcementSummary),
  },
  { key: 'has_tax_sale_snapshot', value: (row) => row.hasTaxSaleRecord },
  {
    key: 'has_unverified_311_complaint',
    value: (row) => row.hasPropertyConditionComplaint,
  },
  { key: 'assessor_url', value: (row) => row.assessorUrl },
  { key: 'treasurer_url', value: (row) => row.treasurerUrl },
  {
    key: 'source_provenance_notice',
    value: () => PUBLIC_PROPERTY_CSV_PROVENANCE_NOTICE,
  },
] as const;

export const SAVED_PROPERTY_CSV_COLUMNS: readonly CsvColumn<SavedPropertyExportRow>[] = [
  { key: 'workspace_lead_status', value: (row) => LEAD_STATUS_LABELS[row.status] },
  { key: 'workspace_priority', value: (row) => PRIORITY_LEVEL_LABELS[row.priority] },
  { key: 'workspace_saved_at_utc', value: (row) => row.createdAt },
  { key: 'workspace_updated_at_utc', value: (row) => row.updatedAt },
  { key: 'workspace_private_note_count', value: (row) => row.noteCount },
  { key: 'parcel_pin', value: (row) => row.property.parcelId },
  {
    key: 'property_address',
    value: (row) =>
      row.property.hasAuthoritativeAddress
        ? row.property.address
        : 'Address not assigned',
  },
  { key: 'city', value: (row) => row.property.city },
  { key: 'state', value: (row) => row.property.state },
  { key: 'zip_code', value: (row) => sanitizeAuthoritativeZip(row.property.zip) ?? null },
  {
    key: 'property_type',
    value: (row) => formatDisplayPropertyType(row.property.propertyType),
  },
  { key: 'year_built', value: (row) => row.property.yearBuilt },
  { key: 'building_sqft', value: (row) => row.property.squareFeet },
  {
    key: 'assessment_year',
    value: (row) => row.property.assessment.assessmentYear,
  },
  {
    key: 'assessed_value_usd_not_market',
    value: (row) => resolveSavedAssessedValue(row.property.assessment),
  },
  {
    key: 'assessment_status',
    value: (row) => row.property.assessment.valuationState,
  },
  { key: 'county_owner_name', value: (row) => row.property.ownerName },
  { key: 'dealbeacon_property_path', value: (row) => `/properties/${row.property.id}` },
  {
    key: 'data_provenance_notice',
    value: () => SAVED_PROPERTY_CSV_PROVENANCE_NOTICE,
  },
] as const;

export function serializePublicPropertiesToCsv(
  rows: readonly RealPropertySummaryDTO[]
): string {
  return serializeToCsv(PUBLIC_PROPERTY_CSV_COLUMNS, rows, { includeBom: true });
}

export function serializeSavedPropertiesToCsv(
  rows: readonly SavedPropertyExportRow[]
): string {
  return serializeToCsv(SAVED_PROPERTY_CSV_COLUMNS, rows, { includeBom: true });
}
