-- Rollback DDL for 20261207192000_add_better_auth_and_research_indexes
-- Removes only Stage 20b.1 additive auth tables, columns, and composite indexes.
-- Zero impact on public-record tables or existing user/saved/note rows.

DROP INDEX IF EXISTS "property_notes_userId_propertyId_createdAt_idx";
DROP INDEX IF EXISTS "saved_properties_userId_status_idx";
DROP INDEX IF EXISTS "saved_properties_userId_updatedAt_idx";

DROP TABLE IF EXISTS "auth_rate_limits";
DROP TABLE IF EXISTS "auth_verifications";
DROP TABLE IF EXISTS "auth_accounts";
DROP TABLE IF EXISTS "auth_sessions";

ALTER TABLE "users"
    DROP COLUMN IF EXISTS "image",
    DROP COLUMN IF EXISTS "emailVerified";
