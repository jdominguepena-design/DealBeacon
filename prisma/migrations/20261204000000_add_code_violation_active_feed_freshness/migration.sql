-- Stage 17l: Add Active-Feed Freshness & Observation State to code_violations (Additive Migration)
-- Target: Neon TEST first, then Neon DEV (DO NOT execute without explicit authorization)
-- Description:
--   Adds orthogonal active-feed membership and observation timestamps to code_violations.
--   Strictly separates:
--     1. Latest published active-feed membership (activeFeedStatus)
--     2. DealBeacon observation timestamps (firstSeenInActiveFeedAt, lastSeenInActiveFeedAt, absentFromActiveFeedAt)
--     3. Actual upstream publisher freshness (existing lastUpdatedSource)
--     4. Officially confirmed enforcement stage / closure (existing enforcementStage, statusCurrentMapped, complianceDate)
-- Existing tables, rows, property links, matching metadata, and enforcementStage values: 100% UNMODIFIED.

-- CreateEnum: ActiveViolationFeedStatus
CREATE TYPE "ActiveViolationFeedStatus" AS ENUM (
  'PRESENT_IN_ACTIVE_FEED',
  'ABSENT_FROM_LATEST_ACTIVE',
  'HISTORICAL_BASELINE_ONLY'
);

-- AlterTable: code_violations (purely additive columns; safe default HISTORICAL_BASELINE_ONLY)
ALTER TABLE "code_violations"
  ADD COLUMN "activeFeedStatus" "ActiveViolationFeedStatus" NOT NULL DEFAULT 'HISTORICAL_BASELINE_ONLY',
  ADD COLUMN "firstSeenInActiveFeedAt" TIMESTAMP(3),
  ADD COLUMN "lastSeenInActiveFeedAt" TIMESTAMP(3),
  ADD COLUMN "absentFromActiveFeedAt" TIMESTAMP(3),
  ADD COLUMN "lastActiveSnapshotRunId" TEXT;

-- CreateIndexes
CREATE INDEX "code_violations_activeFeedStatus_idx" ON "code_violations"("activeFeedStatus");
CREATE INDEX "code_violations_lastSeenInActiveFeedAt_idx" ON "code_violations"("lastSeenInActiveFeedAt");
CREATE INDEX "code_violations_lastActiveSnapshotRunId_idx" ON "code_violations"("lastActiveSnapshotRunId");
