/**
 * Extensible Information Architecture manifest for the comprehensive Omaha Property Profile.
 *
 * Defines canonical sections for current and future public-record domains while strictly
 * preventing unsupported integrations from rendering placeholder or fabricated records.
 */

export type PropertyProfileSectionId =
  | 'parcel_building'
  | 'ownership_history'
  | 'recorded_deeds'
  | 'tax_assessments'
  | 'code_and_hotline'
  | 'permits_inspections'
  | 'liens_foreclosure'
  | 'gis_zoning'
  | 'timeline_sources';

export type PropertyProfileSectionAvailability =
  | 'AVAILABLE'
  | 'PLANNED_UNSUPPORTED';

export interface PropertyProfileSectionSpec {
  id: PropertyProfileSectionId;
  anchorId: string;
  title: string;
  shortLabel: string;
  availability: PropertyProfileSectionAvailability;
  description: string;
  authoritativeSources: string[];
  placement: 'summary_grid' | 'primary_column' | 'side_rail';
  /** Reserves embedded official document / PDF viewer capability for future verified county integrations */
  supportsEmbeddedDocuments?: boolean;
}

export const PROPERTY_PROFILE_SECTIONS: readonly PropertyProfileSectionSpec[] = [
  {
    id: 'parcel_building',
    anchorId: 'overview',
    title: 'Parcel & Building Information',
    shortLabel: 'Overview',
    availability: 'AVAILABLE',
    description:
      'Authoritative Douglas County Assessor physical specs, dimensions, class, and GIS legal description.',
    authoritativeSources: ['DOUGLAS_COUNTY_ASSESSOR', 'DOUGLAS_COUNTY_GIS'],
    placement: 'summary_grid',
  },
  {
    id: 'ownership_history',
    anchorId: 'ownership',
    title: 'Current & Historical Ownership',
    shortLabel: 'Ownership',
    availability: 'AVAILABLE',
    description:
      'Recorded deed grantee, mailing address, and clearly labeled estimated ownership/absentee classifications (extensible to full chain of title).',
    authoritativeSources: ['DOUGLAS_COUNTY_ASSESSOR'],
    placement: 'summary_grid',
  },
  {
    id: 'recorded_deeds',
    anchorId: 'recorded-deeds',
    title: 'Recorded Deed Documents & Official PDFs',
    shortLabel: 'Deeds & PDFs',
    availability: 'PLANNED_UNSUPPORTED',
    description:
      'Recorded deed instruments, transfer filings, and embedded official PDF viewing, subject to verified Douglas County Register of Deeds access.',
    authoritativeSources: ['DOUGLAS_COUNTY_REGISTER_OF_DEEDS'],
    placement: 'primary_column',
    supportsEmbeddedDocuments: true,
  },
  {
    id: 'tax_assessments',
    anchorId: 'tax-records',
    title: 'Assessments & Tax-Sale Snapshots',
    shortLabel: 'Tax Records',
    availability: 'AVAILABLE',
    description:
      'Observed Douglas County Treasurer annual delinquent tax-sale snapshot listings and direct county assessment/tax portals (extensible to full assessment & payment ledgers).',
    authoritativeSources: ['DOUGLAS_COUNTY_TAX_SALE', 'DOUGLAS_COUNTY_TREASURER'],
    placement: 'primary_column',
  },
  {
    id: 'code_and_hotline',
    anchorId: 'code-enforcement',
    title: 'Official Code Enforcement & 311 Reports',
    shortLabel: 'Code & 311',
    availability: 'AVAILABLE',
    description:
      'City of Omaha Accela housing inspection cases with active-feed freshness context, strictly separated from unverified 311 citizen Hotline requests.',
    authoritativeSources: [
      'OMAHA_CODE_VIOLATIONS_ACTIVE',
      'OMAHA_ACCELA_CODE_ENFORCEMENT',
      'OMAHA_MAYORS_HOTLINE_311',
    ],
    placement: 'primary_column',
  },
  {
    id: 'permits_inspections',
    anchorId: 'permits-inspections',
    title: 'Building Permits & Inspections',
    shortLabel: 'Permits',
    availability: 'PLANNED_UNSUPPORTED',
    description:
      'Municipal building, mechanical, electrical, and demolition permit history once verified ingestion is enabled.',
    authoritativeSources: ['OMAHA_PERMITS_ACCELA'],
    placement: 'primary_column',
  },
  {
    id: 'liens_foreclosure',
    anchorId: 'liens-foreclosure',
    title: 'Liens, Foreclosure & Sheriff-Sale Records',
    shortLabel: 'Liens & Foreclosure',
    availability: 'PLANNED_UNSUPPORTED',
    description:
      'Verified court foreclosure filings, municipal liens, and Douglas County Sheriff sale notices.',
    authoritativeSources: ['DOUGLAS_COUNTY_DISTRICT_COURT', 'DOUGLAS_COUNTY_SHERIFF'],
    placement: 'primary_column',
  },
  {
    id: 'gis_zoning',
    anchorId: 'gis-zoning',
    title: 'GIS Parcel Geometry & Zoning Layers',
    shortLabel: 'GIS & Zoning',
    availability: 'PLANNED_UNSUPPORTED',
    description:
      'Interactive Omaha parcel boundary overlays, zoning districts, and neighborhood context layers.',
    authoritativeSources: ['DOUGLAS_COUNTY_GIS', 'CITY_OF_OMAHA_PLANNING'],
    placement: 'primary_column',
  },
  {
    id: 'timeline_sources',
    anchorId: 'timeline-provenance',
    title: 'Chronological History & Source Provenance',
    shortLabel: 'Timeline & Sources',
    availability: 'AVAILABLE',
    description:
      'Authoritative-date chronological event history, ingestion provenance metadata, and direct official county/city links.',
    authoritativeSources: [
      'DOUGLAS_COUNTY_ASSESSOR',
      'OMAHA_CODE_VIOLATIONS_ACTIVE',
      'OMAHA_MAYORS_HOTLINE_311',
      'DOUGLAS_COUNTY_TAX_SALE',
    ],
    placement: 'side_rail',
  },
] as const;

/**
 * Returns only sections backed by real, currently ingested public-record datasets.
 * Unsupported sections are excluded so the UI never displays fake or placeholder records.
 */
export function getRenderableProfileSections(): PropertyProfileSectionSpec[] {
  return PROPERTY_PROFILE_SECTIONS.filter(
    (section) => section.availability === 'AVAILABLE'
  );
}
