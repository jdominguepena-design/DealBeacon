export interface AccelaRawFeature {
  objectid: number;
  globalid: string;
  permitnum: string;
  pin?: string;
  casetype?: string;
  caserecordclassmapped?: string;
  statuscurrent?: string;
  statuscurrentmapped?: string;
  first_process_date?: number | string;
  initial_inspection?: number | string;
  last_re_inspection?: number | string;
  first_compliance_deadline?: number | string;
  extended_compliance_deadline?: number | string;
  compliance_date?: number | string;
  demo_issued_date?: number | string;
  vacant?: string;
  vacate_reason?: string;
  demo_order?: string;
  originaladdress1?: string;
  originalcity?: string;
  originalstate?: string;
  originalzip?: string;
  link?: string;
  lastupdated?: number | string;
}

export type EnforcementStage =
  | 'ACTIVE_CONFIRMED_VIOLATION'
  | 'ACTIVE_LEGAL_CITATION'
  | 'INSPECTION_PENDING'
  | 'CLOSED_COMPLIED'
  | 'CLOSED_UNFOUNDED'
  | 'CLOSED_HISTORICAL'
  | 'UNKNOWN_STAGE';

export type ActiveViolationFeedStatus =
  | 'PRESENT_IN_ACTIVE_FEED'
  | 'ABSENT_FROM_LATEST_ACTIVE'
  | 'HISTORICAL_BASELINE_ONLY';

export type CodeViolationMatchStatus =
  | 'MATCHED_EXACT_PIN'
  | 'UNMATCHED_COUNTY_PIN'
  | 'PIN_CONFLICT_REVIEW_REQUIRED'
  | 'PIN_TRANSITION_PENDING_VERIFICATION';

export type CollectorMode = 'incremental' | 'full';
export type CollectorSource = 'historical' | 'active';

export interface AccelaCollectorOptions {
  source?: CollectorSource;
  sourceName?: string;
  featureServerUrl?: string;
  mode?: CollectorMode;
  dryRun?: boolean;
  batchSize?: number;
  maxRecords?: number;
  maxIncrementalThreshold?: number;
  maxSnapshotThreshold?: number;
  /** Minimum allowed ratio of upstream active count vs prior active cohort (default 0.5). */
  minSnapshotRatio?: number;
  /** Maximum fraction of prior active cases allowed to become absent in one run without explicit review override (default 0.25). */
  maxAbsenceChangeRatio?: number;
  /** Explicit operator override for reviewed large snapshot drops / high absence deltas. */
  allowLargeChangeReviewOverride?: boolean;
  sinceDate?: Date;
  offset?: number;
  /** Optional deterministic observation timestamp (primarily for offline tests). */
  now?: Date;
  /** Optional HTTP JSON fetcher override (for offline deterministic tests). */
  fetchJsonFn?: (url: string) => Promise<any>;
  /** Optional dedicated direct PrismaClient for advisory locking (for offline deterministic tests). */
  directLockPrisma?: any;
  /** Optional lifecycle hook invoked after case writes succeed and immediately before absence reconciliation (for failure simulation tests). */
  beforeAbsenceReconciliationHook?: () => Promise<void>;
}

export interface AccelaCollectorResult {
  runId: string;
  mode: CollectorMode;
  dryRun: boolean;
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  totalFetched: number;
  totalInserted: number;
  totalUpdated: number;
  totalUnchanged: number;
  absentCount: number;
  reappearedCount: number;
  historicalToActiveCount: number;
  sourceSnapshotsCreated: number;
  fullSnapshotValidated: boolean;
  caseWritesCompleted: boolean;
  absenceReconciled: boolean;
  truncatedByMaxRecords: boolean;
  expectedUpstreamCount: number | null;
  upstreamLayerLastEditAt: string | null;
  upstreamMaxCaseUpdatedAt: string | null;
  matchedCount: number;
  unmatchedCount: number;
  pinConflictCount: number;
  pinTransitionPendingCount: number;
  activeViolationsCount: number;
  activeCitationsCount: number;
  pendingInspectionsCount: number;
  historicalClosedCount: number;
  activeVacantCount: number;
  historicalVacantCount: number;
  activeDemoCount: number;
  historicalDemoCount: number;
  batchesCompleted: number;
  errors: string[];
}
