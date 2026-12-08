/**
 * Configuration for Official NebraskaMAP Statewide Parcels Enrichment.
 *
 * Authoritative Source: Nebraska Office of the CIO / NebraskaMAP GIS Open Data Hub
 * Layer: StatewideParcelsExternal / FeatureServer / Layer 0
 *
 * Scope Safeguards:
 * - Strictly filtered to Douglas County (`County_ID = '055'`).
 * - Excludes broken 100-char truncated `Parcel_URL`, unpopulated `Ownership_Type`,
 *   and polygon geometry (never overwrites Douglas County GIS geometry or physical specs).
 */

export const NEBRASKAMAP_PARCEL_CONFIG = {
  sourceName: 'NEBRASKAMAP_STATEWIDE_PARCELS',
  datasetTitle: 'NebraskaMAP Statewide Parcels (Douglas County)',

  endpoint:
    'https://gis.ne.gov/Enterprise/rest/services/StatewideParcelsExternal/FeatureServer/0/query',

  metadataEndpoint:
    'https://gis.ne.gov/Enterprise/rest/services/StatewideParcelsExternal/FeatureServer/0',

  // Authoritative 3-digit FIPS county suffix for Douglas County, Nebraska
  douglasCountyId: '055',

  // Strict non-geometry allowlist requested from NebraskaMAP FeatureServer
  // Intentionally excludes Parcel_URL (truncated at 100 chars), Ownership_Type ("Unknown"),
  // State_PID (drops leading zeros), and raw polygon geometry.
  outFields: [
    'OBJECTID',
    'County_ID',
    'Parcel_ID',
    'Total_Assessed_Value',
    'Land_Value',
    'Improvements_Value',
    'Other_Impr_Value',
    'Ag_Land_Value',
    'RCN',
    'Sales_Date',
    'Sales_Value',
    'Sale_Useability',
    'Source_Document',
    'School_District',
    'School_District_Name',
    'TAXDIST',
    'Zoning',
    'Classification_Code',
    'Neighborhood',
    'CAMAUpdate',
    'ShapeUpdate',
  ] as const,

  // Pagination, rate limiting, and retry safeguards
  defaultPageSize: 2000,
  maxPageSize: 2000,
  minDelayBetweenPagesMs: 100,
  requestTimeoutMs: 25000,
  maxRetries: 4,
  baseRetryDelayMs: 1200,
  defaultBatchSize: 250,
  maxBatchSize: 500,

  // Fail-closed live execution confirmation token (DEV only)
  liveWriteConfirmationToken: 'CONFIRM_DEV_NEBRASKAMAP_WRITE',
  expectedNeonDevEndpointId: 'ep-restless-bonus-b4xv9ig1',

  // Verified, stable official county document lookup portals (Tier 1 reference only — no PDF scraping or embedding)
  officialDocumentPortals: {
    registerOfDeedsPortalUrl: 'https://landmarkweb.douglascounty-ne.gov/LandmarkWeb/',
    registerOfDeedsIndexBookUrl:
      'https://landmarkweb.douglascounty-ne.gov/LandmarkWeb/Home/IndexBookSearch',
    registerOfDeedsLabel: 'Douglas County Register of Deeds (LandmarkWeb)',
    registerOfDeedsIndexBookLabel: 'Douglas County LandmarkWeb Index Book Search (Pre-1989)',
    accessDisclosure:
      'Official Douglas County portal. Viewing or downloading recorded document images may require creating a county account or paying county copy fees.',
  },
} as const;

export type NebraskaMapOutField = (typeof NEBRASKAMAP_PARCEL_CONFIG.outFields)[number];
