export type UserRole = 'INVESTOR' | 'ADMIN';

export type LeadStatus =
  | 'NEW'
  | 'RESEARCHING'
  | 'CONTACTING'
  | 'FOLLOW_UP'
  | 'INTERESTED'
  | 'NOT_INTERESTED'
  | 'CLOSED_DEAL';

export type PriorityLevel = 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';

export type SignalSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type ConfidenceLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export type IngestionStatus = 'RUNNING' | 'SUCCESS' | 'FAILED' | 'PARTIAL';

export type MunicipalJurisdiction =
  | 'INSIDE_OMAHA'
  | 'OUTSIDE_OMAHA'
  | 'CROSSES_BOUNDARY'
  | 'UNRESOLVED';

export type PropertyType = 'SINGLE_FAMILY' | 'MULTI_FAMILY' | 'COMMERCIAL' | 'VACANT_LOT';

export interface ScoreFactor {
  ruleId: string;
  category: 'FINANCIAL' | 'PROPERTY' | 'OWNERSHIP' | 'RECENCY' | 'COMPOUND';
  label: string;
  points: number;
  description: string;
  signalId?: string;
  sourceRecordId?: string;
  caseNumber?: string;
  sourceName?: string;
  provenanceTier?:
    | 'LATEST_ACTIVE_FEED'
    | 'ABSENT_FROM_LATEST_ACTIVE'
    | 'HISTORICAL_BASELINE_ONLY'
    | 'OFFICIALLY_CLOSED'
    | 'DERIVED_SIGNAL'
    | 'COUNTY_RECORD';
  eventDate?: string;
  observedAt?: string;
  publisherFreshness?: 'CURRENT' | 'STALE' | 'HISTORICAL_EXTRACT' | 'UNKNOWN';
  sameCaseCapApplied?: boolean;
  uncappedPoints?: number;
}

export interface UserDTO {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
}

export interface OwnershipRecordDTO {
  id: string;
  propertyId: string;
  ownerName: string;
  mailingAddress: string;
  mailingCity: string;
  mailingState: string;
  mailingZip: string;
  isAbsentee: boolean;
  isOutOfState: boolean;
  isCorporate: boolean;
  purchaseDate: string | null;
  purchasePrice: number | null;
  deedType: string | null;
  ownershipYears: number | null;
  isCurrent: boolean;
  createdAt: string;
}

export interface TaxRecordDTO {
  id: string;
  propertyId: string;
  taxYear: number;
  totalAssessed: number;
  annualTaxDue: number;
  amountDelinquent: number;
  isDelinquent: boolean;
  delinquentYears: number;
  taxSaleStatus: string | null;
  createdAt: string;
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

export type PublisherFreshnessState =
  | 'CURRENT'
  | 'STALE'
  | 'HISTORICAL_EXTRACT'
  | 'UNKNOWN';

export interface CodeEnforcementPublisherContext {
  sourceName: string;
  latestRunId: string | null;
  lastObservedAt: string | null;
  upstreamLayerLastEditAt: string | null;
  upstreamMaxCaseUpdatedAt: string | null;
}

export interface CodeViolationDTO {
  id: string;
  propertyId: string | null;
  caseNumber: string;
  violationDate: string | null;
  violationType: string;
  severity: SignalSeverity;
  status: string;
  description: string;
  inspectorNotes: string | null;
  complianceDate: string | null;
  createdAt: string;

  // Accela Planning Layer 2 official public fields
  sourceName?: string;
  sourceObjectId?: number | null;
  sourceGlobalId?: string | null;
  sourcePin?: string;
  matchStatus?: string;
  caseType?: string;
  caseRecordClassMapped?: string | null;
  statusCurrent?: string;
  statusCurrentMapped?: string;
  enforcementStage?: EnforcementStage | string;
  isVacant?: boolean;
  vacateReason?: string | null;
  hasDemoOrder?: boolean;
  demoIssuedDate?: string | null;
  openedDate?: string | null;
  initialInspectionDate?: string | null;
  lastReInspectionDate?: string | null;
  complianceDeadline?: string | null;
  lastUpdatedSource?: string | null;
  originalAddress?: string | null;
  originalCity?: string | null;
  originalState?: string | null;
  originalZip?: string | null;
  accelaUrl?: string | null;
  latestSourceRecordId?: string | null;

  // Active-feed observation and freshness state (orthogonal to official enforcementStage)
  activeFeedStatus?: ActiveViolationFeedStatus;
  firstSeenInActiveFeedAt?: string | null;
  lastSeenInActiveFeedAt?: string | null;
  absentFromActiveFeedAt?: string | null;
  lastActiveSnapshotRunId?: string | null;
}

export interface SignalDTO {
  id: string;
  propertyId: string;
  signalType: string;
  category: string;
  scoreContribution: number;
  severity: SignalSeverity;
  eventDate: string;
  discoveredAt: string;
  status: string;
  sourceType: string;
  sourceRecordId: string | null;
  metadataJson: Record<string, any> | null;
}

export interface PropertyEventDTO {
  id: string;
  propertyId: string;
  eventDate: string;
  eventType: string;
  title: string;
  description: string;
  severity: 'INFO' | 'WARNING' | 'DANGER' | 'SUCCESS' | null;
  sourceRecordId: string | null;
  createdAt: string;
}

export interface SourceRecordDTO {
  id: string;
  propertyId: string | null;
  sourceName: string;
  sourceRecordId: string;
  rawPayloadJson: Record<string, any>;
  ingestionRunId: string | null;
  matchedStatus: string;
  ingestedAt: string;
}

export interface SavedPropertyDTO {
  id: string;
  userId: string;
  propertyId: string;
  status: LeadStatus;
  priority: PriorityLevel;
  createdAt: string;
  updatedAt: string;
}

export interface PropertyNoteDTO {
  id: string;
  userId: string;
  propertyId: string;
  content: string;
  authorName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface IngestionRunDTO {
  id: string;
  sourceName: string;
  startedAt: string;
  completedAt: string | null;
  status: IngestionStatus;
  recordsIngested: number;
  signalsCreated: number;
  errorsJson: any | null;
}

export interface PropertyDTO {
  id: string;
  parcelId: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  neighborhood: string | null;
  propertyType: PropertyType;
  yearBuilt: number | null;
  bedrooms: number | null;
  bathrooms: number | null;
  squareFeet: number | null;
  lotSizeSqFt: number | null;
  assessedValue: number | null;
  estimatedValue: number | null;
  estimatedEquityPct: number | null;
  opportunityScore: number;
  dataConfidence: ConfidenceLevel;
  scoreBreakdownJson: ScoreFactor[] | null;
  lastScoredAt: string | null;
  createdAt: string;
  updatedAt: string;
  ownershipRecords?: OwnershipRecordDTO[];
  taxRecords?: TaxRecordDTO[];
  codeViolations?: CodeViolationDTO[];
  signals?: SignalDTO[];
  events?: PropertyEventDTO[];
  savedProperties?: SavedPropertyDTO[];
  notes?: PropertyNoteDTO[];
  municipalJurisdiction?: MunicipalJurisdiction;
}
