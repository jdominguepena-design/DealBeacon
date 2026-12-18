import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getEligiblePropertyById } from '@/lib/repositories/property-repository';
import {
  ArrowLeft,
  Building,
  ExternalLink,
  Layers,
  MapPin,
  ChevronRight,
} from 'lucide-react';
import { HotlineReportsCard } from '@/components/detail/HotlineReportsCard';
import { TaxLiensCard } from '@/components/detail/TaxLiensCard';
import { AssessmentTransferCard } from '@/components/detail/AssessmentTransferCard';
import { CodeViolationsCard } from '@/components/detail/CodeViolationsCard';
import { CopyPinButton } from '@/components/detail/CopyPinButton';
import { OpportunityScoreCard } from '@/components/detail/OpportunityScoreCard';
import { PropertyTimelineRail } from '@/components/detail/PropertyTimelineRail';
import { InvestorResearchPanel } from '@/components/research/InvestorResearchPanel';
import { SignalScorePill } from '@/components/scoring/SignalScorePill';
import { PropertyImageFrame } from '@/components/imagery/PropertyImageFrame';
import { getOptionalSessionUser } from '@/lib/auth';
import {
  getSavedPropertyForUser,
  listPropertyNotesForUser,
  type PrivatePropertyNoteRecord,
  type PrivateSavedPropertyRecord,
} from '@/lib/repositories/investor-research-repository';
import { SectionCard, SectionCardHeader } from '@/components/ui/SectionCard';
import {
  AbsenteeStatusBadge,
  CodeEnforcementProvenanceBadge,
  OmahaJurisdictionBadge,
  OwnerClassificationBadge,
  TaxSaleSnapshotBadge,
  UnverifiedHotlineBadge,
} from '@/components/ui/ProvenanceBadge';
import { formatDisplayPropertyType } from '@/lib/ui-helpers';
import { buildPublicRecordTimeline } from '@/lib/timeline/public-record-timeline';
import { getRenderableProfileSections } from '@/lib/property-profile/sections';

export const dynamic = 'force-dynamic';

interface PropertyDetailPageProps {
  params: Promise<{ id: string }>;
}

export default async function PropertyDetailPage({
  params,
}: PropertyDetailPageProps) {
  const { id } = await params;

  let property = null;
  try {
    property = await getEligiblePropertyById(id);
  } catch (err) {
    console.error('Error fetching property by ID from repository:', err);
    property = null;
  }

  // Strict fail-closed: return Next.js notFound (404) if property does not exist or is not INSIDE_OMAHA
  if (!property) {
    notFound();
  }

  // Load private investor workspace strictly for verified authenticated sessions (0 DB queries for guests)
  const sessionUser = await getOptionalSessionUser();
  let initialSaved: PrivateSavedPropertyRecord | null = null;
  let initialNotes: PrivatePropertyNoteRecord[] = [];
  if (sessionUser) {
    try {
      [initialSaved, initialNotes] = await Promise.all([
        getSavedPropertyForUser(sessionUser.id, property.id),
        listPropertyNotesForUser(sessionUser.id, property.id),
      ]);
    } catch (err) {
      console.error('Error loading private investor research for property:', err);
    }
  }

  const owner = property.ownerDetail;
  const provenance = property.provenanceDetail;
  const gis = property.gisAttributes ?? null;
  const hasAuthoritativeAddress = property.hasAuthoritativeAddress;

  const timeline = buildPublicRecordTimeline({
    codeViolations: property.codeViolations,
    hotlineReports: property.hotlineReports,
    taxLiens: property.taxLiens,
    publisherContext: property.codeEnforcementPublisherContext,
  });

  const portalLinks = Array.from(
    new Map(
      (property.codeViolations || [])
        .filter((v): v is typeof v & { accelaUrl: string } => Boolean(v.accelaUrl))
        .map((v) => [v.caseNumber, { caseNumber: v.caseNumber, url: v.accelaUrl }])
    ).values()
  );

  // Only render anchor jumps for sections backed by live ingested datasets (no empty future sections shown publicly)
  const availableSections = getRenderableProfileSections();

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Section Quick-Jump Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <Link
          href="/properties"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-brand-navy transition rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 self-start"
        >
          <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Back to Omaha Property Directory</span>
        </Link>

        <nav
          aria-label="Property Profile Sections"
          className="flex flex-wrap items-center gap-1.5"
        >
          <a
            href="#opportunity-score"
            className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-brand-navy hover:text-blue-800 border border-slate-200 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            Signal Score
          </a>
          {availableSections.map((sec) => (
            <a
              key={sec.id}
              href={`#${sec.anchorId}`}
              className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-slate-700 hover:text-brand-navy border border-slate-200 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            >
              {sec.shortLabel}
            </a>
          ))}
        </nav>
      </div>

      {/* Executive Property Overview Header Card */}
      <section
        aria-label="Property Summary Header"
        className="bg-white border border-slate-200 border-t-[3px] border-t-brand-navy rounded-xl p-5 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
          <div className="lg:col-span-7 space-y-4 min-w-0">
            {/* Top Identifier & Signal Pills */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
                {formatDisplayPropertyType(property.propertyType)}
              </span>
              <CopyPinButton parcelId={property.parcelId} />
              <OmahaJurisdictionBadge />
              <a
                href="#opportunity-score"
                className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1"
                aria-label="Jump to Opportunity Signal Score breakdown"
              >
                <SignalScorePill summary={property.opportunityScoreSummary} />
              </a>
              {property.codeEnforcementSummary?.primaryBadge && (
                <CodeEnforcementProvenanceBadge
                  badge={property.codeEnforcementSummary.primaryBadge}
                />
              )}
              {property.hasTaxSaleRecord && (
                <TaxSaleSnapshotBadge taxYears={property.taxSaleYears} />
              )}
              {property.hasPropertyConditionComplaint && <UnverifiedHotlineBadge />}
            </div>

            {/* Address Title */}
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight break-words">
                {hasAuthoritativeAddress ? (
                  property.address
                ) : (
                  <span className="italic text-slate-500">Address not assigned</span>
                )}
              </h1>
              <p className="text-xs sm:text-sm text-slate-600 mt-1">
                {property.city}, {property.state} {property.zip || ''} · Douglas County
              </p>
            </div>

            {/* Authoritative County Action Links & Map Explorer Jump */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {property.assessorUrl && (
                <a
                  href={property.assessorUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-brand-navy hover:bg-brand-navy-hover text-white font-semibold text-xs transition shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  <span>County Assessor Beacon</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </a>
              )}
              {property.treasurerUrl && (
                <a
                  href={property.treasurerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-semibold text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
                >
                  <span>Treasurer Tax Info</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </a>
              )}
              <Link
                href={
                  property.latitude !== null && property.longitude !== null
                    ? `/map?selected=${encodeURIComponent(property.id)}&zoom=17&bbox=${(
                        property.longitude - 0.0025
                      ).toFixed(6)},${(property.latitude - 0.0018).toFixed(6)},${(
                        property.longitude + 0.0025
                      ).toFixed(6)},${(property.latitude + 0.0018).toFixed(6)}`
                    : `/map?selected=${encodeURIComponent(property.id)}`
                }
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-800 border border-slate-200 font-semibold text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                <MapPin className="w-3.5 h-3.5 text-brand-navy shrink-0" aria-hidden="true" />
                <span>View on Map</span>
              </Link>
            </div>
          </div>

          {/* Verified Parcel-Centered DOGIS Aerial View */}
          <div className="lg:col-span-5 min-w-0">
            <PropertyImageFrame
              imagery={property.imagery}
              address={hasAuthoritativeAddress ? property.address : `PIN ${property.parcelId}`}
              variant="detail"
              lazy={false}
            />
          </div>
        </div>
      </section>

      {/* Equal-Height 2-Column Core Fact Grid: Parcel Specs & Ownership Record */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Section 1: Parcel & Building Information */}
        <SectionCard id="overview" className="flex flex-col">
          <SectionCardHeader
            title="Parcel & Building Information"
            subtitle="Authoritative Douglas County Assessor and GIS layer attributes."
            icon={<Building className="w-4 h-4" aria-hidden="true" />}
            headingAs="h2"
          />

          <div className="p-4 sm:p-5 space-y-4 flex-1 flex flex-col justify-between">
            <div className="space-y-4">
              {/* 3 Core Metric Tiles */}
              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-0.5">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 tracking-wider block">
                    Building Area
                  </span>
                  <div className="text-base font-bold text-slate-900 tabular-nums">
                    {property.squareFeet
                      ? `${property.squareFeet.toLocaleString()} sq ft`
                      : 'No building'}
                  </div>
                  <span className="text-[11px] text-slate-500 block">
                    {property.squareFeet ? 'Assessor record' : 'Unimproved / unlisted'}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-0.5">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 tracking-wider block">
                    Year Built
                  </span>
                  <div className="text-base font-bold text-slate-900 tabular-nums">
                    {property.yearBuilt ? property.yearBuilt : 'Unlisted'}
                  </div>
                  <span className="text-[11px] text-slate-500 block">
                    Structure vintage
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-0.5 min-[360px]:col-span-2 sm:col-span-1">
                  <span className="text-[10px] uppercase font-semibold text-slate-500 tracking-wider block">
                    Lot Area
                  </span>
                  <div className="text-base font-bold text-slate-900 tabular-nums">
                    {property.lotSizeSqFt
                      ? `${property.lotSizeSqFt.toLocaleString()} sq ft`
                      : 'Unlisted'}
                  </div>
                  <span className="text-[11px] text-slate-500 block">
                    {gis?.acres !== null && gis?.acres !== undefined
                      ? `${Number(gis.acres.toFixed(2)).toLocaleString()} acres · GIS lot area`
                      : 'GIS polygon area'}
                  </span>
                </div>
              </div>

              {/* Authoritative County Attributes Grid */}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-2 border-t border-slate-200/80 text-xs">
                <div>
                  <dt className="text-slate-500 text-[11px] font-medium">County Class</dt>
                  <dd className="font-semibold text-slate-900 mt-0.5">
                    {property.countyClass || 'Unassigned'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 text-[11px] font-medium">
                    DCA Account Type
                  </dt>
                  <dd className="font-semibold text-slate-900 mt-0.5">
                    {property.dcaAccountType || 'Unassigned'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 text-[11px] font-medium">
                    Assessor Condition
                  </dt>
                  <dd className="font-semibold text-slate-900 mt-0.5">
                    {property.condition || 'Unlisted'}
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-500 text-[11px] font-medium">
                    Assessor Quality
                  </dt>
                  <dd className="font-semibold text-slate-900 mt-0.5">
                    {property.quality || 'Unlisted'}
                  </dd>
                </div>
                {gis?.buildingDescription && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Building Description
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5">
                      {gis.buildingDescription}
                    </dd>
                  </div>
                )}
                {gis && gis.storiesState === 'POPULATED' && gis.stories !== null && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Stories
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {gis.stories}
                    </dd>
                  </div>
                )}
                {gis && gis.buildingCountState !== 'MISSING' && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Buildings on Parcel
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {gis.buildingCountState === 'POPULATED' && gis.buildingCount !== null
                        ? gis.buildingCount
                        : '0 (None assessed)'}
                    </dd>
                  </div>
                )}
                {gis?.additionName && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Subdivision / Addition
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 break-words">
                      {gis.additionName}
                    </dd>
                  </div>
                )}
                {gis?.taxDistrict && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Tax District
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 font-mono tabular-nums">
                      {gis.taxDistrict}
                    </dd>
                  </div>
                )}
                {gis?.sectionTownshipRange && (
                  <div>
                    <dt className="text-slate-500 text-[11px] font-medium">
                      Section-Township-Range
                    </dt>
                    <dd className="font-semibold text-slate-900 mt-0.5 font-mono tabular-nums">
                      {gis.sectionTownshipRange}
                    </dd>
                  </div>
                )}
              </dl>
            </div>

            {/* Collapsible Legal Description */}
            {property.legalDescription && (
              <details className="pt-3 border-t border-slate-200/80 group">
                <summary className="cursor-pointer list-none flex items-center gap-1.5 text-xs font-semibold text-brand-navy hover:text-blue-700 select-none rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                  <ChevronRight
                    className="w-3.5 h-3.5 text-slate-500 transition-transform group-open:rotate-90 shrink-0"
                    aria-hidden="true"
                  />
                  <span>Legal Description (Douglas County GIS Source)</span>
                </summary>
                <div className="mt-2 space-y-1">
                  <p className="font-mono text-[11px] text-slate-800 bg-slate-50 p-2.5 rounded-lg border border-slate-200 break-words leading-relaxed">
                    {property.legalDescription}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Extracted from Douglas County GIS parcel attribute layer; not an independently verified abstract or deed title search.
                  </p>
                </div>
              </details>
            )}
          </div>
        </SectionCard>

        {/* Section 2: Ownership & Ownership Indicators */}
        <SectionCard id="ownership" className="flex flex-col">
          <SectionCardHeader
            title="Ownership & Ownership Indicators"
            subtitle="Recorded Douglas County deed grantee and estimated mailing indicators."
            icon={<Layers className="w-4 h-4" aria-hidden="true" />}
            headingAs="h2"
          />

          <div className="p-4 sm:p-5 space-y-4 flex-1 flex flex-col justify-between">
            <div className="space-y-4">
              {/* Recorded County Owner Box */}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-2">
                <span className="text-[10px] uppercase font-semibold text-slate-500 tracking-wider block">
                  County Record Owner
                </span>
                <div className="text-base font-bold text-slate-900 break-words">
                  {owner?.ownerName || 'Public Record Unspecified'}
                </div>
                <OwnerClassificationBadge
                  classification={owner?.ownerClassification}
                />
              </div>

              {/* Sourced Mailing Address */}
              <div className="space-y-3 text-xs">
                <div>
                  <span className="text-slate-500 font-medium block text-[11px]">
                    Sourced Mailing Address
                  </span>
                  {owner?.mailingAddress ? (
                    <div className="text-slate-900 mt-0.5 space-y-0.5">
                      <p className="font-medium break-words">
                        {owner.mailingAddress}
                      </p>
                      <p className="text-slate-600 text-[11px]">
                        {[owner.mailingCity, owner.mailingState, owner.mailingZip]
                          .filter(Boolean)
                          .join(', ')}
                      </p>
                    </div>
                  ) : (
                    <p className="text-slate-500 italic mt-0.5">
                      Mailing address not recorded in county layer
                    </p>
                  )}
                </div>

                {/* Absentee & Out-of-State Indicators */}
                <dl className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-3 pt-3 border-t border-slate-200/80">
                  <div className="space-y-1">
                    <dt className="text-slate-500 font-medium text-[11px]">
                      Absentee Indicator
                    </dt>
                    <dd>
                      <AbsenteeStatusBadge
                        absenteeStatus={owner?.absenteeStatus}
                        outOfStateStatus={owner?.outOfStateStatus}
                      />
                    </dd>
                  </div>

                  <div className="space-y-1">
                    <dt className="text-slate-500 font-medium text-[11px]">
                      Owner Mailing State
                    </dt>
                    <dd className="text-slate-800 font-medium">
                      {owner?.outOfStateStatus === 'OUT_OF_STATE' ? (
                        <span>
                          Out of State ({owner.mailingState || 'Outside NE'})
                        </span>
                      ) : owner?.outOfStateStatus === 'IN_STATE' ? (
                        <span>In State (Nebraska)</span>
                      ) : (
                        <span className="text-slate-500 italic">Unconfirmed</span>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>

            <p className="pt-3 border-t border-slate-200/80 text-[11px] text-slate-500 leading-relaxed">
              Entity categories and absentee indicators are conservative algorithmic estimates based on county deed grantee strings and tax mailing addresses — not certified title or occupancy determinations.
            </p>
          </div>
        </SectionCard>
      </div>

      {/* Asymmetric 12-Column Public Records & Chronological History Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Primary Public Records Column (8 cols) */}
        <div className="lg:col-span-8 space-y-6 min-w-0">
          <OpportunityScoreCard summary={property.opportunityScoreSummary} />
          <AssessmentTransferCard
            assessmentTransfer={property.assessmentTransfer}
            availability={property.assessmentSnapshotStatus}
            countyClass={property.countyClass}
            assessorUrl={property.assessorUrl}
            treasurerUrl={property.treasurerUrl}
          />
          <CodeViolationsCard
            violations={property.codeViolations}
            publisherContext={property.codeEnforcementPublisherContext}
          />
          <HotlineReportsCard hotlineReports={property.hotlineReports} />
          <TaxLiensCard
            taxLiens={property.taxLiens}
            treasurerUrl={property.treasurerUrl}
            assessorUrl={property.assessorUrl}
          />
        </div>

        {/* Private Investor Research & Chronological Source Provenance Side Rail (4 cols) */}
        <aside
          aria-label="Private Investor Research and Chronological History"
          className="lg:col-span-4 min-w-0 space-y-6"
        >
          <InvestorResearchPanel
            propertyId={property.id}
            isAuthenticated={Boolean(sessionUser)}
            emailVerified={sessionUser?.emailVerified ?? true}
            initialSaved={initialSaved}
            initialNotes={initialNotes}
          />
          <PropertyTimelineRail
            timeline={timeline}
            provenance={provenance}
            parcelId={property.parcelId}
            assessorUrl={property.assessorUrl}
            treasurerUrl={property.treasurerUrl}
            portalLinks={portalLinks}
          />
        </aside>
      </div>
    </div>
  );
}
