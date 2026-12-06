-- ============================================================================
-- REVERSE SCHEMA MIGRATION (DOWN SQL)
-- Migration: 20261204000000_add_code_violation_active_feed_freshness
--
-- IMPORTANT — SEPARATED ROLLBACK PROCEDURE (DO NOT COUPLE WITH _prisma_migrations):
-- This script performs ONLY the PostgreSQL schema rollback. It intentionally
-- does NOT delete or mutate rows in "_prisma_migrations".
--
-- Required Rollback Order:
--   1. Create a fresh Neon branch backup / snapshot before rolling back.
--   2. Roll back/redeploy any application code (e.g. Stages 17m/17n) that
--      selects or writes the 5 columns below, and regenerate Prisma Client
--      against the reverted schema.
--   3. Execute this down.sql script against the target branch to remove the
--      3 indexes, 5 additive columns, and ActiveViolationFeedStatus enum.
--   4. Separately verify schema state, then reconcile Prisma migration history
--      explicitly via Prisma CLI:
--        npx prisma migrate resolve --rolled-back 20261204000000_add_code_violation_active_feed_freshness
--        npx prisma migrate status
--      (If retiring the migration directory from git after rollback, perform
--      separate operator-verified ledger cleanup only after step 3 succeeds.)
--
-- DATA PRESERVATION & DATA-LOSS LIMITATIONS:
--   - Preserved 100%: All pre-existing code_violations columns and rows
--     (enforcementStage, statusCurrent, statusCurrentMapped, complianceDate,
--     propertyId, matchStatus, isVacant, hasDemoOrder, latestSourceRecordId,
--     lastUpdatedSource) and all source_records remain completely untouched.
--   - Permanent data loss upon rollback: Any longitudinal observation history
--     accumulated after rollout in firstSeenInActiveFeedAt, lastSeenInActiveFeedAt,
--     absentFromActiveFeedAt, and lastActiveSnapshotRunId is permanently dropped.
--     Only membership in the single latest active snapshot can be re-derived from
--     in-place source_records unless versioned snapshots were retained.
-- ============================================================================

-- 1. Drop added indexes
DROP INDEX IF EXISTS "code_violations_lastActiveSnapshotRunId_idx";
DROP INDEX IF EXISTS "code_violations_lastSeenInActiveFeedAt_idx";
DROP INDEX IF EXISTS "code_violations_activeFeedStatus_idx";

-- 2. Drop added columns
ALTER TABLE "code_violations"
  DROP COLUMN IF EXISTS "lastActiveSnapshotRunId",
  DROP COLUMN IF EXISTS "absentFromActiveFeedAt",
  DROP COLUMN IF EXISTS "lastSeenInActiveFeedAt",
  DROP COLUMN IF EXISTS "firstSeenInActiveFeedAt",
  DROP COLUMN IF EXISTS "activeFeedStatus";

-- 3. Drop added enum type
DROP TYPE IF EXISTS "ActiveViolationFeedStatus";
