import assert from 'node:assert/strict';
import {
  CodeEnforcementPublisherContext,
  CodeViolationDTO,
} from '@/types';
import {
  assessCodeViolation,
  summarizePropertyCodeEnforcement,
  isCodeViolationOfficiallyClosed,
  resolveActiveFeedPublisherDates,
  formatShortDate,
} from '../freshness';
import { calculateOpportunityScore } from '@/lib/scoring/engine';
import { synthesizePropertyTimeline } from '@/lib/timeline/builder';
import {
  buildCodeEnforcementPrismaConditions,
  buildPrismaWhere,
  formatPropertyTypeLabel,
  mapCodeViolations,
  mapHotlineReports,
} from '@/lib/repositories/property-repository';
import {
  formatDisplayPropertyType,
  formatPercentageOneDecimal,
  normalizeSearchQuery,
  SEARCH_DEBOUNCE_MS,
  shouldShowAdminNavigation,
  shouldShowDevRoleSwitcher,
} from '@/lib/ui-helpers';
import {
  getRenderableProfileSections,
  PROPERTY_PROFILE_SECTIONS,
} from '@/lib/property-profile/sections';
import {
  buildActiveFilterChips,
  buildDiscoveryUrl,
  countActiveDrawerFilters,
  getPaginationWindow,
} from '@/lib/properties/filter-helpers';
import { buildPublicRecordTimeline } from '@/lib/timeline/public-record-timeline';

const REF_DATE = new Date('2026-12-04T06:00:00.000Z');

const STALE_PUBLISHER_CTX: CodeEnforcementPublisherContext = {
  sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
  latestRunId: 'cmx8l03fh0000vhm4psn0sq2j',
  lastObservedAt: '2026-12-04T06:07:17.238Z', // Fresh DealBeacon sync (0h ago)
  upstreamLayerLastEditAt: '2026-07-28T02:44:16.759Z', // Stale city publisher (~129d ago)
  upstreamMaxCaseUpdatedAt: '2026-07-27T15:45:48.000Z',
};

const FRESH_PUBLISHER_CTX: CodeEnforcementPublisherContext = {
  sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
  latestRunId: 'run-fresh-01',
  lastObservedAt: '2026-12-04T06:00:00.000Z',
  upstreamLayerLastEditAt: '2026-12-01T12:00:00.000Z', // 3 days ago
  upstreamMaxCaseUpdatedAt: '2026-12-01T10:00:00.000Z',
};

function makeViolation(overrides: Partial<CodeViolationDTO>): CodeViolationDTO {
  return {
    id: overrides.id ?? 'cv-1',
    propertyId: overrides.propertyId ?? 'prop-1',
    caseNumber: overrides.caseNumber ?? 'CASE-24-00001',
    violationDate: 'violationDate' in overrides ? (overrides.violationDate ?? null) : '2024-03-10T00:00:00.000Z',
    violationType: overrides.violationType ?? 'HOUSING_CODE_INSPECTION',
    severity: overrides.severity ?? 'MEDIUM',
    status: overrides.status ?? 'Active Violation',
    description: overrides.description ?? 'In Violation',
    inspectorNotes: overrides.inspectorNotes ?? null,
    complianceDate: overrides.complianceDate ?? null,
    createdAt: overrides.createdAt ?? '2026-12-04T06:00:00.000Z', // Fresh DB row creation must never drive recency
    sourceName: overrides.sourceName ?? 'OMAHA_ACCELA_CODE_ENFORCEMENT',
    caseType: overrides.caseType ?? 'Housing Inspection Case',
    statusCurrent: overrides.statusCurrent ?? 'In Violation',
    statusCurrentMapped: overrides.statusCurrentMapped ?? 'Active Violation',
    enforcementStage: overrides.enforcementStage ?? 'ACTIVE_CONFIRMED_VIOLATION',
    isVacant: overrides.isVacant ?? false,
    vacateReason: overrides.vacateReason ?? null,
    hasDemoOrder: overrides.hasDemoOrder ?? false,
    demoIssuedDate: overrides.demoIssuedDate ?? null,
    openedDate: 'openedDate' in overrides ? overrides.openedDate : '2024-03-10T00:00:00.000Z',
    initialInspectionDate: 'initialInspectionDate' in overrides ? overrides.initialInspectionDate : null,
    lastReInspectionDate: 'lastReInspectionDate' in overrides ? overrides.lastReInspectionDate : null,
    lastUpdatedSource: 'lastUpdatedSource' in overrides ? overrides.lastUpdatedSource : '2024-05-12T00:00:00.000Z',
    accelaUrl: overrides.accelaUrl ?? 'https://permits.cityofomaha.org/case',
    latestSourceRecordId: overrides.latestSourceRecordId ?? 'src-1',
    activeFeedStatus: overrides.activeFeedStatus ?? 'HISTORICAL_BASELINE_ONLY',
    firstSeenInActiveFeedAt: overrides.firstSeenInActiveFeedAt ?? null,
    lastSeenInActiveFeedAt: overrides.lastSeenInActiveFeedAt ?? null,
    absentFromActiveFeedAt: overrides.absentFromActiveFeedAt ?? null,
    lastActiveSnapshotRunId: overrides.lastActiveSnapshotRunId ?? null,
  };
}

function runStage17nTests() {
  console.log('========================================================================');
  console.log('  STAGE 17N: PROPERTY INTELLIGENCE ACCURACY OFFLINE REGRESSION SUITE    ');
  console.log('========================================================================\n');

  // TEST 1: Historical-only active-stage violation
  {
    const histActive = makeViolation({
      caseNumber: 'CASE-23-HIST1',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      statusCurrent: 'In Violation',
      statusCurrentMapped: 'Active Violation',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      openedDate: '2023-08-01T00:00:00.000Z',
      lastUpdatedSource: '2024-02-15T00:00:00.000Z',
    });

    const assessment = assessCodeViolation(histActive, {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    assert.equal(assessment.evidenceTier, 'HISTORICAL_UNCONFIRMED_STAGE');
    assert.equal(assessment.isOfficiallyClosed, false, 'Must not infer official closure');
    assert.equal(assessment.officialStage, 'ACTIVE_CONFIRMED_VIOLATION', 'Must preserve official stage');
    assert.equal(assessment.publisherFreshnessState, 'HISTORICAL_EXTRACT');
    assert.ok(
      assessment.feedBadgeLabel.includes('Historical Record'),
      'Badge must explicitly label as Historical Record'
    );
    assert.ok(
      !assessment.feedBadgeLabel.startsWith('Active Violation'),
      'Must never show misleading Active Violation label for historical-only case'
    );

    const score = calculateOpportunityScore({
      codeViolations: [histActive],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    assert.equal(score.categoryTotals.property, 4, 'Historical-only active-stage case gets modest historical risk (+4), not active weight');
    assert.equal(score.categoryTotals.recency, 0, 'Historical-only case must yield 0 recency points');
    assert.equal(score.breakdown[0]?.ruleId, 'CODE_HISTORICAL_UNCONFIRMED_STANDARD');
    assert.equal(score.breakdown[0]?.provenanceTier, 'HISTORICAL_BASELINE_ONLY');
    console.log('✔ PASS 1: Historical-only active-stage violation classified accurately with reduced historical risk');
  }

  // TEST 2: Present-in-feed violation with stale publisher data vs fresh publisher data
  {
    const staleActiveCase = makeViolation({
      caseNumber: 'CASE-26-STALE1',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      statusCurrent: 'In Violation',
      statusCurrentMapped: 'Active Violation',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      openedDate: '2026-06-15T00:00:00.000Z',
      lastUpdatedSource: '2026-07-27T15:45:48.000Z', // 130 days before REF_DATE
      firstSeenInActiveFeedAt: '2026-08-01T00:00:00.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:07:17.238Z', // Fresh DealBeacon observation today!
      lastActiveSnapshotRunId: 'cmx8l03fh0000vhm4psn0sq2j',
    });

    const staleAssessment = assessCodeViolation(staleActiveCase, {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(staleAssessment.evidenceTier, 'LATEST_ACTIVE_FEED');
    assert.equal(staleAssessment.publisherFreshnessState, 'STALE');
    assert.ok(
      staleAssessment.provenanceNote.includes('does not verify the case remains active today'),
      'Must state snapshot membership is not proof of active status today'
    );
    assert.equal(staleAssessment.authoritativeEventDate, '2026-07-27T15:45:48.000Z');
    assert.equal(staleAssessment.dealBeaconObservedAt, '2026-12-04T06:07:17.238Z');

    const staleScore = calculateOpportunityScore({
      codeViolations: [staleActiveCase],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    assert.equal(staleScore.categoryTotals.property, 14, 'Stale active-feed case gets discounted +14 pts');
    assert.equal(
      staleScore.categoryTotals.recency,
      0,
      'Fresh DealBeacon lastSeenInActiveFeedAt (0h ago) must NOT trigger recency bonus when city update is 130d old'
    );
    assert.equal(staleScore.breakdown[0]?.ruleId, 'CODE_ACTIVE_FEED_CONFIRMED_STALE');
    assert.equal(staleScore.breakdown[0]?.publisherFreshness, 'STALE');

    // Now compare with a genuinely fresh city update (3 days ago)
    const freshActiveCase = makeViolation({
      ...staleActiveCase,
      caseNumber: 'CASE-26-FRESH1',
      lastUpdatedSource: '2026-12-01T10:00:00.000Z',
    });
    const freshScore = calculateOpportunityScore({
      codeViolations: [freshActiveCase],
      codeEnforcementPublisherContext: FRESH_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(freshScore.categoryTotals.property, 18, 'Fresh active-feed case gets +18 pts');
    assert.equal(freshScore.categoryTotals.recency, 10, 'Genuinely fresh city update (3d ago) gets +10 recency pts');
    assert.ok(freshScore.totalScore > staleScore.totalScore, 'Fresh publisher event outscores stale publisher event');
    console.log('✔ PASS 2: Present-in-feed violation with stale publisher data discounted and immune to DealBeacon sync recency inflation');
  }

  // TEST 3: Absent-from-latest-active violation
  {
    const absentCase = makeViolation({
      caseNumber: 'CASE-26-ABSENT1',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      statusCurrent: 'In Violation',
      statusCurrentMapped: 'Active Violation',
      activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE',
      firstSeenInActiveFeedAt: '2026-08-01T00:00:00.000Z',
      lastSeenInActiveFeedAt: '2026-11-01T00:00:00.000Z',
      absentFromActiveFeedAt: '2026-12-04T06:00:00.000Z',
      lastUpdatedSource: '2026-07-20T00:00:00.000Z',
    });

    assert.equal(
      isCodeViolationOfficiallyClosed(absentCase),
      false,
      'Absence from active feed MUST NEVER infer official closure'
    );
    const assessment = assessCodeViolation(absentCase, {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(assessment.evidenceTier, 'PREVIOUSLY_IN_ACTIVE_FEED_UNCONFIRMED');
    assert.ok(assessment.feedBadgeLabel.includes('Closure Unconfirmed'));

    const score = calculateOpportunityScore({
      codeViolations: [absentCase],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(score.categoryTotals.property, 6, 'Absent-from-active case keeps reduced unconfirmed risk (+6), not 0 and not full active weight');
    assert.equal(score.breakdown[0]?.provenanceTier, 'ABSENT_FROM_LATEST_ACTIVE');
    console.log('✔ PASS 3: Absent-from-latest-active violation never infers closure and retains reduced unconfirmed risk');
  }

  // TEST 4: Officially closed violations (CLOSED_HISTORICAL, CLOSED_COMPLIED, CLOSED_UNFOUNDED)
  {
    const closedHistorical = makeViolation({
      caseNumber: 'CASE-21-CL1',
      enforcementStage: 'CLOSED_HISTORICAL',
      statusCurrent: 'Closed',
      statusCurrentMapped: 'Closed', // Mixed case — previously bypassed status !== 'CLOSED' bug!
      status: 'Closed',
      severity: 'CRITICAL',
      hasDemoOrder: true,
      isVacant: true,
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      openedDate: '2021-05-01T00:00:00.000Z',
      lastUpdatedSource: '2022-01-10T00:00:00.000Z',
    });

    const closedUnfounded = makeViolation({
      caseNumber: 'CASE-24-UNF1',
      enforcementStage: 'CLOSED_UNFOUNDED',
      statusCurrent: 'No Violation Found',
      statusCurrentMapped: 'No Violation Found',
      status: 'No Violation Found',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      openedDate: '2026-10-01T00:00:00.000Z',
      lastUpdatedSource: '2026-10-05T00:00:00.000Z',
    });

    const closedAssessment = assessCodeViolation(closedHistorical, { referenceDate: REF_DATE });
    assert.equal(closedAssessment.isOfficiallyClosed, true);
    assert.equal(closedAssessment.evidenceTier, 'OFFICIALLY_CLOSED');
    assert.equal(closedAssessment.vacancyIndicator, 'HISTORICAL_VACANCY');
    assert.equal(closedAssessment.demoOrderIndicator, 'HISTORICAL_DEMO');

    const closedScore = calculateOpportunityScore({
      codeViolations: [closedHistorical],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(closedScore.categoryTotals.property, 0, 'Single officially closed case (even with historical demo/vacant) scores 0 property pts');

    const unfoundedScore = calculateOpportunityScore({
      codeViolations: [closedUnfounded, { ...closedUnfounded, id: 'cv-unf2', caseNumber: 'CASE-26-UNF2' }],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(unfoundedScore.categoryTotals.property, 0, 'Officially unfounded cases NEVER contribute distress points or repeat count');
    assert.equal(unfoundedScore.categoryTotals.recency, 0, 'Officially unfounded cases NEVER trigger recency bonus');
    console.log('✔ PASS 4: Officially closed and unfounded violations (including mixed-case "Closed") never inflate active scores');
  }

  // TEST 5: Historical vacancy flag
  {
    const histVacant = makeViolation({
      caseNumber: 'CASE-23-VAC1',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      isVacant: true,
      vacateReason: 'Non-Compliance',
      openedDate: '2023-04-01T00:00:00.000Z',
      lastUpdatedSource: '2024-03-01T00:00:00.000Z',
    });

    const assessment = assessCodeViolation(histVacant, { referenceDate: REF_DATE });
    assert.equal(assessment.vacancyIndicator, 'HISTORICAL_VACANCY');
    assert.ok(assessment.vacancyLabel?.includes('Historical Evidence Only'));
    assert.ok(!assessment.vacancyLabel?.includes('Currently Flagged Vacant'));

    const summary = summarizePropertyCodeEnforcement([histVacant], { referenceDate: REF_DATE });
    assert.equal(summary.hasLatestActiveFeedVacancy, false, 'Historical vacancy must NOT trigger active-feed vacancy badge');
    assert.equal(summary.hasHistoricalOrUnconfirmedVacancy, true);

    const score = calculateOpportunityScore({
      codeViolations: [histVacant],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    const vacFactor = score.breakdown.find((f) => f.ruleId === 'VACANCY_HISTORICAL_RISK');
    assert.ok(vacFactor, 'Historical vacancy uses VACANCY_HISTORICAL_RISK (+3), not active vacancy weight (+12/+15)');
    assert.equal(vacFactor.points, 3);
    console.log('✔ PASS 5: Historical vacancy flag emits historical-only indicator and reduced historical weight (+3)');
  }

  // TEST 6: Historical demolition-order flag
  {
    const histDemo = makeViolation({
      caseNumber: 'CASE-22-DEMO1',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      severity: 'CRITICAL',
      hasDemoOrder: true,
      demoIssuedDate: '2023-01-15T00:00:00.000Z',
      openedDate: '2022-09-01T00:00:00.000Z',
      lastUpdatedSource: '2024-01-20T00:00:00.000Z',
    });

    const assessment = assessCodeViolation(histDemo, { referenceDate: REF_DATE });
    assert.equal(assessment.demoOrderIndicator, 'HISTORICAL_DEMO');
    assert.ok(assessment.demoOrderLabel?.includes('Historical Evidence Only'));
    assert.ok(!assessment.demoOrderLabel?.includes('Active Demolition Order Issued'));

    const summary = summarizePropertyCodeEnforcement([histDemo], { referenceDate: REF_DATE });
    assert.equal(summary.hasLatestActiveFeedDemoOrder, false, 'Historical demo order must NOT trigger active-feed demo alert');
    assert.equal(summary.hasHistoricalOrUnconfirmedDemoOrder, true);

    const score = calculateOpportunityScore({
      codeViolations: [histDemo],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(score.categoryTotals.property, 7, 'Historical-only demo order gets reduced historical severe risk (+7), NOT +25 active structural');
    assert.equal(score.breakdown[0]?.ruleId, 'CODE_HISTORICAL_UNCONFIRMED_SEVERE');
    console.log('✔ PASS 6: Historical demolition-order flag emits historical-only note and reduced weight (+7)');
  }

  // TEST 7: Multiple violations with different provenance on the same property
  {
    const activeCase = makeViolation({
      id: 'cv-mix-1',
      caseNumber: 'CASE-26-ACT1',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      isVacant: true,
      openedDate: '2026-04-10T00:00:00.000Z',
      lastUpdatedSource: '2026-07-27T15:45:48.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:07:17.238Z',
    });
    const histOpenCase = makeViolation({
      id: 'cv-mix-2',
      caseNumber: 'CASE-23-HIST2',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      hasDemoOrder: true,
      severity: 'CRITICAL',
      openedDate: '2023-05-01T00:00:00.000Z',
      lastUpdatedSource: '2024-02-01T00:00:00.000Z',
    });
    const closedCase = makeViolation({
      id: 'cv-mix-3',
      caseNumber: 'CASE-25-CL3',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'CLOSED_HISTORICAL',
      statusCurrentMapped: 'Closed',
      status: 'Closed',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      openedDate: '2025-06-01T00:00:00.000Z',
      lastUpdatedSource: '2025-09-01T00:00:00.000Z',
    });

    const summary = summarizePropertyCodeEnforcement([activeCase, histOpenCase, closedCase], {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(summary.totalCases, 3);
    assert.equal(summary.inLatestActiveFeedCount, 1);
    assert.equal(summary.historicalUnconfirmedStageCount, 1);
    assert.equal(summary.officiallyClosedCount, 1);
    assert.equal(summary.hasLatestActiveFeedVacancy, true);
    assert.equal(summary.hasLatestActiveFeedDemoOrder, false, 'Historical demo order must not bleed into active-feed demo flag even when another case is in active feed');
    assert.equal(summary.hasHistoricalOrUnconfirmedDemoOrder, true);
    assert.equal(summary.primaryBadge?.variant, 'LATEST_ACTIVE_FEED');

    const score = calculateOpportunityScore({
      codeViolations: [activeCase, histOpenCase, closedCase],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    // Active confirmed stale (+14) + Repeat 24m active stale (+6 for CASE-26-ACT1 & CASE-25-CL3) + Active vacancy stale (+9) = 29
    assert.equal(score.categoryTotals.property, 29);
    assert.ok(
      score.breakdown.every((f) => f.caseNumber !== 'CASE-23-HIST2'),
      'Historical demo case must not hijack active severe scoring when active-feed case has no demo order'
    );
    console.log('✔ PASS 7: Mixed-provenance property isolates active-feed flags from historical-only flags cleanly');
  }

  // TEST 8: Unverified Omaha 311 Hotline complaint
  {
    const mappedHotline = mapHotlineReports([
      {
        id: 'hr-1',
        requestId: '700123',
        reportCategory: 'Code/Housing Violati',
        problemType: 'Broken windows and tall weeds',
        locationText: '2418 N 24TH ST',
        status: 'OPEN',
        recordKind: 'UNVERIFIED_COMPLAINT',
        reportedAt: new Date('2026-12-02T00:00:00.000Z'),
        completedAt: null,
        matchStatus: 'CONFIRMED',
        matchConfidence: 'HIGH',
        matchMethod: 'ADDRESS_EXACT',
        matchAuditJson: { investorRelevance: 'POTENTIAL_PROPERTY_CONDITION' },
      },
      {
        id: 'hr-disputed',
        requestId: '629895', // Known disputed residential address -> off-site park
        reportCategory: 'Parks_Trees_Weeds',
        problemType: 'Park bench damaged',
        status: 'OPEN',
        recordKind: 'UNVERIFIED_COMPLAINT',
        reportedAt: new Date('2026-12-01T00:00:00.000Z'),
        matchStatus: 'CONFIRMED',
      },
    ]);

    assert.equal(mappedHotline[0].recordKind, 'UNVERIFIED_COMPLAINT');
    assert.equal(mappedHotline[0].investorRelevance, 'POTENTIAL_PROPERTY_CONDITION');
    assert.equal(mappedHotline[1].isDisputed, true);
    assert.equal(mappedHotline[1].investorRelevance, 'PUBLIC_SERVICE_OR_INFRASTRUCTURE');

    const scoreWithOnlyHotline = calculateOpportunityScore({
      codeViolations: [],
      hotlineReports: mappedHotline,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(
      scoreWithOnlyHotline.totalScore,
      0,
      'Unverified Omaha 311 Hotline complaints must contribute 0 official code-enforcement distress points'
    );
    console.log('✔ PASS 8: Unverified Omaha 311 Hotline complaints remain clearly distinguished and add 0 official violation points');
  }

  // TEST 9: Property badge accuracy across all provenance states
  {
    const onlyHistOpen = summarizePropertyCodeEnforcement([
      makeViolation({ activeFeedStatus: 'HISTORICAL_BASELINE_ONLY', enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION' }),
    ]);
    assert.equal(onlyHistOpen.primaryBadge?.variant, 'HISTORICAL_UNCONFIRMED');
    assert.equal(onlyHistOpen.primaryBadge?.label, 'Historical Code Record (2024)');

    const onlyAbsent = summarizePropertyCodeEnforcement([
      makeViolation({ activeFeedStatus: 'ABSENT_FROM_LATEST_ACTIVE', enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION' }),
    ]);
    assert.equal(onlyAbsent.primaryBadge?.variant, 'ABSENT_UNCONFIRMED');

    const onlyClosed = summarizePropertyCodeEnforcement([
      makeViolation({ activeFeedStatus: 'HISTORICAL_BASELINE_ONLY', enforcementStage: 'CLOSED_HISTORICAL', statusCurrentMapped: 'Closed' }),
    ]);
    assert.equal(onlyClosed.primaryBadge?.variant, 'HISTORICAL_CLOSED');

    const clean = summarizePropertyCodeEnforcement([]);
    assert.equal(clean.primaryBadge, null);
    console.log('✔ PASS 9: Property card badges accurately differentiate active-feed, absent, historical-only, closed, and clean properties');
  }

  // TEST 10: Search filter accuracy (Prisma WHERE builder)
  {
    const activeFeedWhere = buildCodeEnforcementPrismaConditions({
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
    });
    assert.equal(activeFeedWhere.length, 1);
    assert.deepEqual((activeFeedWhere[0] as any).codeViolations.some.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.ok(
      ((activeFeedWhere[0] as any).codeViolations.some.enforcementStage.notIn as string[]).includes('CLOSED_HISTORICAL')
    );

    const histOnlyWhere = buildCodeEnforcementPrismaConditions({
      codeEnforcementFilter: 'HISTORICAL_ONLY',
    });
    assert.equal(histOnlyWhere.length, 2, 'HISTORICAL_ONLY must require historical baseline AND exclude active-feed open cases');
    assert.equal((histOnlyWhere[0] as any).codeViolations.some.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.equal((histOnlyWhere[1] as any).codeViolations.none.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

    const vacWhere = buildCodeEnforcementPrismaConditions({ hasLatestActiveFeedVacancy: true });
    assert.equal((vacWhere[0] as any).codeViolations.some.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.equal((vacWhere[0] as any).codeViolations.some.isVacant, true);

    const demoWhere = buildCodeEnforcementPrismaConditions({ hasLatestActiveFeedDemoOrder: true });
    assert.equal((demoWhere[0] as any).codeViolations.some.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');
    assert.equal((demoWhere[0] as any).codeViolations.some.hasDemoOrder, true);

    const absentWhere = buildCodeEnforcementPrismaConditions({ codeEnforcementFilter: 'ABSENT_FROM_ACTIVE_FEED' });
    assert.equal((absentWhere[0] as any).codeViolations.some.activeFeedStatus, 'ABSENT_FROM_LATEST_ACTIVE');

    const histVacWhere = buildCodeEnforcementPrismaConditions({ hasHistoricalOnlyVacancy: true });
    assert.equal(histVacWhere.length, 2);
    assert.equal((histVacWhere[0] as any).codeViolations.some.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.equal((histVacWhere[0] as any).codeViolations.some.isVacant, true);
    assert.equal((histVacWhere[1] as any).codeViolations.none.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

    const histDemoWhere = buildCodeEnforcementPrismaConditions({ hasHistoricalOnlyDemoOrder: true });
    assert.equal(histDemoWhere.length, 2);
    assert.equal((histDemoWhere[0] as any).codeViolations.some.activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.equal((histDemoWhere[0] as any).codeViolations.some.hasDemoOrder, true);
    assert.equal((histDemoWhere[1] as any).codeViolations.none.activeFeedStatus, 'PRESENT_IN_ACTIVE_FEED');

    const fullWhere = buildPrismaWhere({
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      hasLatestActiveFeedDemoOrder: true,
    });
    assert.equal(fullWhere.municipalJurisdiction, 'INSIDE_OMAHA', 'Investor eligibility predicate always enforced');
    assert.equal((fullWhere.AND as any[]).length, 2);
    console.log('✔ PASS 10: Search filters strictly separate latest-active-feed, absent, historical-only, vacancy, and demo predicates');
  }

  // TEST 11: Distress score explainability & compound bonus protection
  {
    const histOnlyCase = makeViolation({
      caseNumber: 'CASE-24-EXP1',
      latestSourceRecordId: 'src-hist-exp-1',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      lastUpdatedSource: '2024-06-01T00:00:00.000Z',
    });

    const res = calculateOpportunityScore({
      ownership: {
        id: 'own-1',
        propertyId: 'prop-1',
        ownerName: 'Out of State LLC',
        mailingAddress: '100 Main St',
        mailingCity: 'Denver',
        mailingState: 'CO',
        mailingZip: '80202',
        isAbsentee: true,
        isOutOfState: true,
        isCorporate: true,
        purchaseDate: '2005-01-01',
        purchasePrice: 80000,
        deedType: 'Warranty Deed',
        ownershipYears: 20,
        isCurrent: true,
        createdAt: '2005-01-01',
      },
      taxRecords: [
        {
          id: 'tax-1',
          propertyId: 'prop-1',
          taxYear: 2025,
          totalAssessed: 120000,
          annualTaxDue: 3000,
          amountDelinquent: 4500,
          isDelinquent: true,
          delinquentYears: 2,
          taxSaleStatus: 'Delinquent',
          createdAt: '2025-11-01',
        },
      ],
      codeViolations: [histOnlyCase],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    const codeFactor = res.breakdown.find((f) => f.category === 'PROPERTY');
    assert.ok(codeFactor);
    assert.equal(codeFactor.caseNumber, 'CASE-24-EXP1');
    assert.equal(codeFactor.sourceRecordId, 'src-hist-exp-1');
    assert.equal(codeFactor.sourceName, 'OMAHA_ACCELA_CODE_ENFORCEMENT');
    assert.equal(codeFactor.eventDate, '2024-06-01T00:00:00.000Z');
    assert.equal(codeFactor.provenanceTier, 'HISTORICAL_BASELINE_ONLY');
    assert.ok(codeFactor.description.includes('CASE-24-EXP1'));
    assert.equal(
      res.categoryTotals.compound,
      0,
      'Historical-only code record must NOT trigger +10 active multi-distress compound bonus'
    );
    console.log('✔ PASS 11: Distress score explainability carries case, source, provenance tier, event date, and prevents historical compound bonus inflation');
  }

  // TEST 12: Preservation of historical records in repository mapper & timeline
  {
    const rawDbRows = [
      {
        id: 'db-1',
        propertyId: 'prop-1',
        caseNumber: 'CASE-19-PRESERVE',
        sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        statusCurrent: 'In Violation',
        statusCurrentMapped: 'Active Violation',
        status: 'OPEN',
        severity: 'HIGH',
        violationType: 'HOUSING_CODE_INSPECTION',
        description: 'Historical case',
        inspectorNotes: 'Original 2019 note',
        isVacant: true,
        vacateReason: 'Unsecured',
        hasDemoOrder: false,
        openedDate: new Date('2019-06-15T00:00:00.000Z'),
        lastUpdatedSource: new Date('2020-01-10T00:00:00.000Z'),
        accelaUrl: 'https://permits.cityofomaha.org/CASE-19-PRESERVE',
        latestSourceRecordId: 'sr-19',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        firstSeenInActiveFeedAt: null,
        lastSeenInActiveFeedAt: null,
        absentFromActiveFeedAt: null,
        lastActiveSnapshotRunId: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    ];

    const mapped = mapCodeViolations(rawDbRows);
    assert.equal(mapped.length, 1);
    assert.equal(mapped[0].caseNumber, 'CASE-19-PRESERVE');
    assert.equal(mapped[0].enforcementStage, 'ACTIVE_CONFIRMED_VIOLATION');
    assert.equal(mapped[0].activeFeedStatus, 'HISTORICAL_BASELINE_ONLY');
    assert.equal(mapped[0].latestSourceRecordId, 'sr-19');
    assert.equal(mapped[0].inspectorNotes, 'Original 2019 note');

    const timeline = synthesizePropertyTimeline({
      propertyId: 'prop-1',
      codeViolations: mapped,
      referenceDate: REF_DATE,
    });
    assert.equal(timeline.length, 1);
    assert.ok(timeline[0].title.includes('2024 Extract Only'));
    assert.equal(timeline[0].eventDate, '2019-06-15T00:00:00.000Z');
    assert.equal(timeline[0].sourceRecordId, 'sr-19');
    console.log('✔ PASS 12: Historical records, official statuses, provenance IDs, and timeline milestones are fully preserved');
  }

  // TEST 13: Missing publisher/case timestamps never create artificial recency bonuses
  {
    const missingDatesCase = makeViolation({
      caseNumber: 'CASE-26-NODATE',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      violationDate: '',
      openedDate: null,
      initialInspectionDate: null,
      lastReInspectionDate: null,
      lastUpdatedSource: null,
      createdAt: '2026-12-04T06:00:00.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:00:00.000Z',
    });

    const assessment = assessCodeViolation(missingDatesCase, {
      publisherContext: null,
      referenceDate: REF_DATE,
    });
    assert.equal(assessment.authoritativeEventDate, null);
    assert.equal(assessment.publisherFreshnessState, 'UNKNOWN');

    const score = calculateOpportunityScore({
      codeViolations: [missingDatesCase],
      codeEnforcementPublisherContext: null,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(
      score.categoryTotals.recency,
      0,
      'Missing timestamps with fresh createdAt/lastSeenInActiveFeedAt must yield 0 recency points'
    );
    console.log('✔ PASS 13: Missing municipal timestamps yield UNKNOWN freshness and 0 artificial recency points');
  }

  // TEST 14: Same-case demolition + vacancy stacking cap (stale & fresh active feed)
  {
    const sameCaseStaleDemoVac = makeViolation({
      caseNumber: 'CASE-24-01653',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      severity: 'CRITICAL',
      hasDemoOrder: true,
      demoIssuedDate: '2024-06-27T00:00:00.000Z',
      isVacant: true,
      vacateReason: 'Imminent Danger',
      openedDate: '2024-06-20T00:00:00.000Z',
      lastUpdatedSource: '2026-04-30T19:43:42.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:07:12.128Z',
    });

    const staleRes = calculateOpportunityScore({
      codeViolations: [sameCaseStaleDemoVac],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    assert.equal(staleRes.categoryTotals.property, 24, 'Stale same-case demo (+20) + capped vacancy (+4) must equal 24');
    const vacFactor = staleRes.breakdown.find((f) => f.ruleId === 'VACANCY_SAME_CASE_CAPPED_STALE');
    assert.ok(vacFactor, 'Must emit VACANCY_SAME_CASE_CAPPED_STALE rule');
    assert.equal(vacFactor.points, 4);
    assert.equal(vacFactor.sameCaseCapApplied, true);
    assert.equal(vacFactor.uncappedPoints, 9);
    assert.ok(vacFactor.description.includes('Same-case stacking cap applied'));
    assert.ok(vacFactor.description.includes('CODE_ACTIVE_FEED_SEVERE_STALE'));

    // Fresh publisher same-case demo (+25) + capped vacancy (+6) = 31
    const sameCaseFreshDemoVac = makeViolation({
      ...sameCaseStaleDemoVac,
      caseNumber: 'CASE-26-FRESH-DV',
      lastUpdatedSource: '2026-12-01T10:00:00.000Z',
    });
    const freshRes = calculateOpportunityScore({
      codeViolations: [sameCaseFreshDemoVac],
      codeEnforcementPublisherContext: FRESH_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(freshRes.categoryTotals.property, 31, 'Fresh same-case demo (+25) + capped vacancy (+6) must equal 31');
    const freshVacFactor = freshRes.breakdown.find((f) => f.ruleId === 'VACANCY_SAME_CASE_CAPPED_FRESH');
    assert.ok(freshVacFactor && freshVacFactor.sameCaseCapApplied === true && freshVacFactor.uncappedPoints === 12);
    console.log('✔ PASS 14: Same-case demolition + vacancy capped (+4 stale / +6 fresh) with explicit explainability');
  }

  // TEST 15: Separate demolition and vacancy cases preserve independent scoring
  {
    const demoCase = makeViolation({
      id: 'cv-sep-demo',
      caseNumber: 'CASE-25-DEMO-A',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      severity: 'CRITICAL',
      hasDemoOrder: true,
      isVacant: true, // Even if case A is also vacant, case B is a genuinely separate vacant case
      openedDate: '2025-02-01T00:00:00.000Z',
      lastUpdatedSource: '2026-07-20T00:00:00.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:07:12.128Z',
    });
    const separateVacantCase = makeViolation({
      id: 'cv-sep-vac',
      caseNumber: 'CASE-26-VAC-B',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      severity: 'HIGH',
      hasDemoOrder: false,
      isVacant: true,
      openedDate: '2026-03-01T00:00:00.000Z',
      lastUpdatedSource: '2026-07-25T00:00:00.000Z',
      lastSeenInActiveFeedAt: '2026-12-04T06:07:12.128Z',
    });

    const res = calculateOpportunityScore({
      codeViolations: [demoCase, separateVacantCase],
      codeEnforcementPublisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    // +20 severe (CASE-25-DEMO-A) + +6 repeat 24m + +9 independent vacancy (CASE-26-VAC-B) = 35 (cap)
    assert.equal(res.categoryTotals.property, 35);
    const vacFactor = res.breakdown.find((f) => f.ruleId === 'VACANCY_LATEST_ACTIVE_FEED_STALE');
    assert.ok(vacFactor, 'Separate active vacancy case must keep full uncapped +9 stale weight');
    assert.equal(vacFactor.caseNumber, 'CASE-26-VAC-B');
    assert.equal(vacFactor.sameCaseCapApplied, undefined);
    console.log('✔ PASS 15: Separate demolition and vacancy cases retain independent scoring subject to category cap');
  }

  // TEST 16: Historical severe + vacancy (same-case capped vs separate cases)
  {
    const histSameCase = makeViolation({
      id: 'cv-hs-1',
      caseNumber: 'CASE-21-01028',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      severity: 'CRITICAL',
      hasDemoOrder: true,
      isVacant: true,
      openedDate: '2021-06-01T00:00:00.000Z',
      lastUpdatedSource: '2024-02-13T00:00:00.000Z',
    });

    const sameRes = calculateOpportunityScore({
      codeViolations: [histSameCase],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(sameRes.categoryTotals.property, 8, 'Historical same-case severe (+7) + capped vacancy (+1) = 8');
    const sameVac = sameRes.breakdown.find((f) => f.ruleId === 'VACANCY_HISTORICAL_SAME_CASE_CAPPED');
    assert.ok(sameVac && sameVac.sameCaseCapApplied === true && sameVac.uncappedPoints === 3);

    const histSeparateVac = makeViolation({
      id: 'cv-hs-2',
      caseNumber: 'CASE-23-VAC-SEP',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      severity: 'HIGH',
      hasDemoOrder: false,
      isVacant: true,
      openedDate: '2023-06-01T00:00:00.000Z',
      lastUpdatedSource: '2024-02-13T00:00:00.000Z',
    });
    const sepRes = calculateOpportunityScore({
      codeViolations: [histSameCase, histSeparateVac],
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(sepRes.categoryTotals.property, 10, 'Separate historical severe (+7) + separate historical vacancy (+3) = 10');
    const sepVac = sepRes.breakdown.find((f) => f.ruleId === 'VACANCY_HISTORICAL_RISK');
    assert.ok(sepVac && sepVac.caseNumber === 'CASE-23-VAC-SEP' && sepVac.sameCaseCapApplied === undefined);
    console.log('✔ PASS 16: Historical severe + vacancy applies same-case cap (+1) while keeping separate historical cases at +3');
  }

  // TEST 17: Closed historical repeat contributes 0 pts while preserving all records
  {
    const closedCases = [
      makeViolation({
        id: 'cv-cl-1',
        caseNumber: 'CASE-18-00100',
        enforcementStage: 'CLOSED_HISTORICAL',
        statusCurrent: 'Case Closed',
        statusCurrentMapped: 'Closed',
        status: 'Closed',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        openedDate: '2018-03-01T00:00:00.000Z',
        lastUpdatedSource: '2018-08-01T00:00:00.000Z',
      }),
      makeViolation({
        id: 'cv-cl-2',
        caseNumber: 'CASE-21-00200',
        enforcementStage: 'CLOSED_COMPLIED',
        statusCurrent: 'Complied',
        statusCurrentMapped: 'Closed',
        status: 'Closed',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        openedDate: '2021-04-01T00:00:00.000Z',
        lastUpdatedSource: '2021-09-01T00:00:00.000Z',
      }),
      makeViolation({
        id: 'cv-cl-3',
        caseNumber: 'CASE-23-00300',
        enforcementStage: 'CLOSED_HISTORICAL',
        statusCurrent: 'Case Closed',
        statusCurrentMapped: 'Closed',
        status: 'Closed',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        openedDate: '2023-05-01T00:00:00.000Z',
        lastUpdatedSource: '2023-10-01T00:00:00.000Z',
      }),
    ];

    const res = calculateOpportunityScore({
      codeViolations: closedCases,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });
    assert.equal(res.categoryTotals.property, 0, 'Closed historical repeat must contribute 0 distress points');
    assert.equal(res.totalScore, 0);
    assert.equal(res.breakdown.length, 0, 'Must not emit a noisy +0 factor for closed historical repeat');

    const summary = summarizePropertyCodeEnforcement(closedCases, { referenceDate: REF_DATE });
    assert.equal(summary.totalCases, 3, 'All 3 closed historical cases remain preserved in summary');
    assert.equal(summary.officiallyClosedCount, 3);
    assert.equal(summary.primaryBadge?.variant, 'HISTORICAL_CLOSED');
    console.log('✔ PASS 17: Closed historical repeat contributes 0 pts while preserving all closed historical records');
  }

  // TEST 18: Multiple active cases & strict 0-100 overall score bounds
  {
    const multiActive = [1, 2, 3, 4].map((i) =>
      makeViolation({
        id: `cv-ma-${i}`,
        caseNumber: `CASE-26-000${i}`,
        sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
        enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
        activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
        severity: i === 1 ? 'CRITICAL' : 'HIGH',
        hasDemoOrder: i === 1,
        isVacant: true,
        openedDate: `2026-11-0${i}T00:00:00.000Z`,
        lastUpdatedSource: `2026-12-01T10:00:00.000Z`,
        lastSeenInActiveFeedAt: '2026-12-04T06:00:00.000Z',
      })
    );

    const maxStacked = calculateOpportunityScore({
      ownership: {
        id: 'own-max',
        propertyId: 'prop-max',
        ownerName: 'Max Distressed LLC',
        mailingAddress: '999 Far St',
        mailingCity: 'Miami',
        mailingState: 'FL',
        mailingZip: '33101',
        isAbsentee: true,
        isOutOfState: true,
        isCorporate: true,
        purchaseDate: '1995-01-01',
        purchasePrice: 50000,
        deedType: 'Warranty Deed',
        ownershipYears: 31,
        isCurrent: true,
        createdAt: '1995-01-01',
      },
      taxRecords: [
        {
          id: 'tax-max',
          propertyId: 'prop-max',
          taxYear: 2025,
          totalAssessed: 100000,
          annualTaxDue: 3500,
          amountDelinquent: 12000,
          isDelinquent: true,
          delinquentYears: 4,
          taxSaleStatus: 'Tax Lien Issued',
          createdAt: '2025-12-01',
        },
      ],
      codeViolations: multiActive,
      codeEnforcementPublisherContext: FRESH_PUBLISHER_CTX,
      referenceDate: REF_DATE,
      municipalJurisdiction: 'INSIDE_OMAHA',
    });

    assert.ok(maxStacked.totalScore >= 0 && maxStacked.totalScore <= 100, 'Total score must stay strictly within 0-100');
    assert.equal(maxStacked.totalScore, 100);
    assert.equal(maxStacked.categoryTotals.financial, 35);
    assert.equal(maxStacked.categoryTotals.property, 35, 'Property points capped at 35 even with 4 active cases');
    assert.equal(maxStacked.categoryTotals.ownership, 25);
    assert.equal(maxStacked.categoryTotals.recency, 10);
    assert.equal(maxStacked.categoryTotals.compound, 10);
    console.log('✔ PASS 18: Multiple active cases and extreme stacked inputs strictly respect category caps and 0-100 bounds');
  }

  // TEST 19: Missing official case opening dates never substitute DB createdAt or legacy fallback violationDate (reproduces CIT-22-00006)
  {
    const rawCitationWithoutOpenDate = {
      id: 'cv-cit-22',
      propertyId: 'prop-2911',
      caseNumber: 'CIT-22-00006',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'ACTIVE_LEGAL_CITATION',
      statusCurrent: 'Issued',
      statusCurrentMapped: 'Citation Issued',
      status: 'OPEN',
      severity: 'MEDIUM',
      violationType: 'HOUSING_CODE_INSPECTION',
      description: 'Issued',
      inspectorNotes: null,
      isVacant: false,
      hasDemoOrder: false,
      // Reproduces exact real DEV row where legacy importer populated violationDate = new Date() (~createdAt) while openedDate is null
      violationDate: new Date('2026-10-14T01:53:59.996Z'),
      openedDate: null,
      initialInspectionDate: null,
      lastUpdatedSource: new Date('2022-09-14T05:00:00.000Z'),
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      createdAt: new Date('2026-10-14T01:53:59.996Z'),
    };

    const mapped = mapCodeViolations([rawCitationWithoutOpenDate]);
    assert.equal(mapped[0].openedDate, null, 'openedDate must remain null when missing upstream');
    assert.equal(
      mapped[0].violationDate,
      null,
      'violationDate must remain null instead of falling back to DB createdAt (Oct 14, 2026)'
    );

    const timeline = synthesizePropertyTimeline({
      propertyId: 'prop-2911',
      codeViolations: mapped,
      referenceDate: REF_DATE,
    });
    assert.equal(
      timeline[0].eventDate,
      '2022-09-14T05:00:00.000Z',
      'Timeline must use official lastUpdatedSource (2022) rather than DB createdAt (2026)'
    );
    console.log('✔ PASS 19: Missing official opening dates remain null (never createdAt) and preserve historical citation dates');
  }

  // TEST 20: Case summary category counts always reconcile exactly to totalCases (including UNKNOWN_STAGE)
  {
    const mixedWithUnknown = [
      makeViolation({
        id: 'c1',
        caseNumber: 'CIT-22-00006',
        enforcementStage: 'ACTIVE_LEGAL_CITATION',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      }),
      makeViolation({
        id: 'c2',
        caseNumber: 'CASE-20-00716',
        enforcementStage: 'UNKNOWN_STAGE',
        statusCurrent: 'Citation Issued',
        statusCurrentMapped: 'Other',
        status: 'Other',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
        hasDemoOrder: true,
      }),
      makeViolation({
        id: 'c3',
        caseNumber: 'CASE-20-00660',
        enforcementStage: 'CLOSED_HISTORICAL',
        statusCurrentMapped: 'Closed',
        status: 'Closed',
        activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      }),
    ];

    const summary = summarizePropertyCodeEnforcement(mixedWithUnknown, { referenceDate: REF_DATE });
    assert.equal(summary.totalCases, 3);
    assert.equal(summary.historicalUnconfirmedStageCount, 1);
    assert.equal(summary.officiallyClosedCount, 1);
    assert.equal(summary.otherHistoricalCount, 1, 'UNKNOWN_STAGE case must be counted in otherHistoricalCount');
    assert.equal(
      summary.inLatestActiveFeedCount +
        summary.absentFromLatestActiveCount +
        summary.historicalUnconfirmedStageCount +
        summary.officiallyClosedCount +
        summary.otherHistoricalCount,
      summary.totalCases,
      'All summary category pills must reconcile exactly to totalCases'
    );
    console.log('✔ PASS 20: CodeViolationsCard summary counts reconcile exactly to totalCases including UNKNOWN_STAGE');
  }

  // TEST 21: Standardized publisher-date precedence distinguishes layer edit vs max case update consistently
  {
    const resolved = resolveActiveFeedPublisherDates(STALE_PUBLISHER_CTX);
    assert.equal(resolved.publisherLayerLastEditAt, '2026-07-28T02:44:16.759Z');
    assert.equal(resolved.publisherMaxCaseUpdatedAt, '2026-07-27T15:45:48.000Z');
    assert.equal(
      resolved.canonicalPublisherTimestamp,
      '2026-07-28T02:44:16.759Z',
      'Canonical freshness timestamp must consistently prioritize layer edit date'
    );

    const activeCase = makeViolation({
      caseNumber: 'CASE-24-01653',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      lastUpdatedSource: '2026-04-30T19:43:42.000Z',
    });
    const assessment = assessCodeViolation(activeCase, {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    const summary = summarizePropertyCodeEnforcement([activeCase], {
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });
    assert.equal(assessment.publisherTimestamp, summary.latestPublisherUpdateAt);
    assert.equal(assessment.publisherTimestamp, resolved.canonicalPublisherTimestamp);
    assert.equal(formatShortDate(assessment.publisherLayerLastEditAt), 'Jul 28, 2026');
    assert.equal(formatShortDate(assessment.publisherMaxCaseUpdatedAt), 'Jul 27, 2026');
    console.log('✔ PASS 21: Publisher-date precedence is identical across freshness engine, banners, and case cards');
  }

  // TEST 22: Search query normalization, debounce interval, and property-type label normalization
  {
    assert.ok(
      SEARCH_DEBOUNCE_MS >= 350 && SEARCH_DEBOUNCE_MS <= 400,
      `Search debounce (${SEARCH_DEBOUNCE_MS}ms) must be within 350-400ms`
    );
    assert.equal(normalizeSearchQuery('  13811 L ST  '), '13811 L ST');
    assert.equal(normalizeSearchQuery('0117360001'), '0117360001');
    assert.equal(normalizeSearchQuery('   '), null);
    assert.equal(normalizeSearchQuery(undefined), null);

    assert.equal(formatPropertyTypeLabel('TOWNHOUSE'), 'Townhouse');
    assert.equal(formatPropertyTypeLabel('DUPLEX'), 'Duplex');
    assert.equal(formatPropertyTypeLabel('OTHER'), 'Other');
    assert.equal(formatPropertyTypeLabel('MULTI_FAMILY'), 'Multi-Family');
    assert.equal(formatPropertyTypeLabel('RESIDENTIAL'), 'Residential');
    console.log('✔ PASS 22: Search normalization, debounce bounds, and property-type label formatting verified');
  }

  // TEST 23: Production role-switcher visibility fails closed outside local development
  {
    assert.equal(shouldShowDevRoleSwitcher('production'), false, 'Role switcher MUST be hidden in production');
    assert.equal(shouldShowDevRoleSwitcher('test'), false, 'Role switcher MUST be hidden in test');
    assert.equal(shouldShowDevRoleSwitcher(undefined), false, 'Role switcher MUST fail closed when NODE_ENV undefined');
    assert.equal(shouldShowDevRoleSwitcher('development'), true, 'Role switcher allowed only in local development');
    console.log('✔ PASS 23: Dev-only role switcher fails closed in production and non-development environments');
  }

  // TEST 24: Admin navigation is hidden from public production sessions and shown only for admin or local dev
  {
    assert.equal(shouldShowAdminNavigation('INVESTOR', 'production'), false, 'Admin nav MUST be hidden from public users in production');
    assert.equal(shouldShowAdminNavigation(undefined, 'production'), false, 'Admin nav MUST fail closed when role undefined');
    assert.equal(shouldShowAdminNavigation('INVESTOR', 'test'), false, 'Admin nav MUST be hidden from non-admin users in test');
    assert.equal(shouldShowAdminNavigation('ADMIN', 'production'), true, 'Authorized ADMIN sessions may see admin nav');
    assert.equal(shouldShowAdminNavigation('INVESTOR', 'development'), true, 'Local development context allows dev admin inspection');
    console.log('✔ PASS 24: Admin navigation visibility strictly restricted to authorized admin sessions or local development');
  }

  // TEST 25: Dashboard formatting helpers & extensible Property Profile section manifest
  {
    assert.equal(formatPercentageOneDecimal(3), '3.0%');
    assert.equal(formatPercentageOneDecimal(85.1), '85.1%');
    assert.equal(formatPercentageOneDecimal(Number.NaN), '0.0%');
    assert.equal(formatDisplayPropertyType('TAX_EXEMPT'), 'Tax-Exempt');
    assert.equal(formatDisplayPropertyType('MULTI_FAMILY'), 'Multi-Family');
    assert.equal(formatDisplayPropertyType('RESIDENTIAL'), 'Residential');

    assert.equal(PROPERTY_PROFILE_SECTIONS.length, 9, 'All 9 future property profile domains must be cataloged');
    const renderable = getRenderableProfileSections();
    assert.ok(renderable.every((s) => s.availability === 'AVAILABLE'), 'Only backed datasets may be marked renderable');
    assert.ok(!renderable.some((s) => s.id === 'recorded_deeds'), 'Unsupported deed PDF integration must not leak as renderable placeholder');
    assert.ok(!renderable.some((s) => s.id === 'permits_inspections'), 'Unsupported permits integration must not leak as renderable placeholder');
    assert.ok(!renderable.some((s) => s.id === 'liens_foreclosure'), 'Unsupported foreclosure integration must not leak as renderable placeholder');
    assert.ok(!renderable.some((s) => s.id === 'gis_zoning'), 'Unsupported GIS/zoning integration must not leak as renderable placeholder');
    console.log('✔ PASS 25: Percentage/property-type formatters and future Property Profile section manifest verified');
  }

  // TEST 26: Stage 18d discovery filter-chip builder, URL preservation, and pagination window
  {
    const chips = buildActiveFilterChips({
      query: '  0117360001 ',
      propertyType: 'RESIDENTIAL',
      codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      hasLatestActiveFeedDemoOrder: 'true',
      hasPropertyConditionComplaint: 'true',
      hasTaxSaleRecord: 'true',
      hasAuthoritativeAddress: 'false',
    });
    assert.equal(chips.length, 7);
    assert.equal(
      countActiveDrawerFilters({
        query: '0117360001',
        propertyType: 'RESIDENTIAL',
        codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
      }),
      2,
      'Drawer filter count must exclude the always-visible search query'
    );
    assert.equal(
      buildDiscoveryUrl(
        {
          query: '4424 N 132 ST',
          codeEnforcementFilter: 'LATEST_ACTIVE_FEED',
          hasTaxSaleRecord: 'true',
        },
        { hasTaxSaleRecord: null }
      ),
      '/properties?query=4424+N+132+ST&codeEnforcementFilter=LATEST_ACTIVE_FEED',
      'Removing a single chip must preserve all other filters and reset page'
    );
    assert.equal(
      buildDiscoveryUrl({ codeEnforcementFilter: 'HISTORICAL_ONLY' }, { page: 3 }),
      '/properties?codeEnforcementFilter=HISTORICAL_ONLY&page=3'
    );
    assert.deepEqual(getPaginationWindow(1, 5), [1, 2, 3, 4, 5]);
    assert.deepEqual(getPaginationWindow(5, 47), [1, 'ellipsis', 4, 5, 6, 'ellipsis', 47]);
    console.log('✔ PASS 26: Discovery filter chips, single-filter URL removal, and pagination window verified');
  }

  // TEST 27: Stage 18e real-date-only public-record timeline & undated-record isolation
  {
    const activeWithDates = makeViolation({
      id: 'cv-tl-1',
      caseNumber: 'CASE-24-01653',
      sourceName: 'OMAHA_CODE_VIOLATIONS_ACTIVE',
      enforcementStage: 'ACTIVE_CONFIRMED_VIOLATION',
      activeFeedStatus: 'PRESENT_IN_ACTIVE_FEED',
      hasDemoOrder: true,
      demoIssuedDate: '2024-06-27T00:00:00.000Z',
      openedDate: '2024-06-21T00:00:00.000Z',
      initialInspectionDate: '2024-06-26T00:00:00.000Z',
      lastReInspectionDate: '2026-04-30T00:00:00.000Z',
      lastUpdatedSource: '2026-07-27T15:45:48.000Z',
      createdAt: '2026-12-04T06:07:12.000Z',
    });

    const undatedCitation = makeViolation({
      id: 'cv-tl-undated',
      caseNumber: 'CIT-22-00006',
      sourceName: 'OMAHA_ACCELA_CODE_ENFORCEMENT',
      enforcementStage: 'CLOSED_HISTORICAL',
      activeFeedStatus: 'HISTORICAL_BASELINE_ONLY',
      violationDate: null,
      openedDate: null,
      initialInspectionDate: null,
      lastReInspectionDate: null,
      complianceDate: null,
      lastUpdatedSource: null,
      createdAt: '2026-10-14T01:53:59.996Z', // MUST NEVER become a timeline event date
    });

    const tl = buildPublicRecordTimeline({
      codeViolations: [activeWithDates, undatedCitation],
      hotlineReports: [
        {
          id: 'hr-tl-1',
          requestId: '701234',
          reportCategory: 'Code/Housing Violati',
          problemType: 'Unsecured doorway',
          locationText: '4424 N 132 ST',
          status: 'CLOSED',
          recordKind: 'UNVERIFIED_COMPLAINT',
          reportedAt: '2025-02-10T00:00:00.000Z',
          completedAt: '2025-02-14T00:00:00.000Z',
          sourceUrl: null,
          sourceObjectId: 1234,
          matchStatus: 'CONFIRMED',
          matchConfidence: 'HIGH',
          matchMethod: 'ADDRESS_EXACT',
          locationAssociation: 'PARCEL_EXACT',
          investorRelevance: 'POTENTIAL_PROPERTY_CONDITION',
          investorRationale: null,
          isDisputed: false,
          disputeNotes: null,
          disputeReason: null,
        },
      ],
      taxLiens: [
        {
          id: 'tax-tl-1',
          sourceName: 'DOUGLAS_COUNTY_TAX_SALE',
          sourceObjectId: 9001,
          sourcePin: '0117360001',
          taxYear: '2024',
          amountCents: 245000,
          amountFormatted: '$2,450.00',
          observationStatus: 'OBSERVED_IN_LISTING',
          matchStatus: 'EXACT_PIN',
          firstObservedAt: '2025-03-03T00:00:00.000Z',
          lastObservedAt: '2025-03-03T00:00:00.000Z',
        },
      ],
      publisherContext: STALE_PUBLISHER_CTX,
      referenceDate: REF_DATE,
    });

    assert.ok(tl.datedEvents.length >= 7, 'Must synthesize chronological milestones across code, 311, and tax-sale');
    assert.equal(tl.undatedEvents.length, 1, 'Undated citation must be isolated in undatedEvents');
    assert.equal(tl.undatedEvents[0].referenceId, 'CIT-22-00006');
    assert.equal(tl.undatedEvents[0].dateStatus, 'DATE_UNKNOWN');
    assert.equal(tl.undatedEvents[0].eventDate, null, 'Must NEVER substitute createdAt for missing official date');
    assert.ok(
      tl.datedEvents.every((e) => e.referenceId !== 'CIT-22-00006'),
      'Undated citation must not leak into datedEvents with ingestion date'
    );
    // Verify strictly descending chronological sort
    for (let i = 1; i < tl.datedEvents.length; i++) {
      const prev = new Date(tl.datedEvents[i - 1].eventDate!).getTime();
      const curr = new Date(tl.datedEvents[i].eventDate!).getTime();
      assert.ok(prev >= curr, 'Dated timeline events must be sorted newest first');
    }
    const hotlineEvt = tl.datedEvents.find((e) => e.sourceCategory === 'HOTLINE_311');
    assert.ok(hotlineEvt && hotlineEvt.provenanceTag === 'Unverified Citizen Input');

    const deedsSpec = PROPERTY_PROFILE_SECTIONS.find((s) => s.id === 'recorded_deeds');
    assert.equal(deedsSpec?.supportsEmbeddedDocuments, true, 'Future deed PDF section must reserve document viewer capability');
    assert.equal(deedsSpec?.availability, 'PLANNED_UNSUPPORTED', 'Deed PDF section must remain unrendered until county access verified');
    console.log('✔ PASS 27: Real-date-only public-record timeline, undated isolation, and deed-PDF manifest slot verified');
  }

  console.log('\n========================================================================');
  console.log('  ALL 27 STAGE 17N / 17R / 18B / 18D / 18E PROPERTY TESTS PASSED!       ');
  console.log('========================================================================\n');
}

runStage17nTests();
