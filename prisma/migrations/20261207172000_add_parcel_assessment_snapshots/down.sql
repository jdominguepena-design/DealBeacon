-- Rollback DDL for 20261207172000_add_parcel_assessment_snapshots
-- Removes only the additive Stage 19c enrichment table; zero impact on pre-existing tables.
DROP TABLE IF EXISTS "parcel_assessment_snapshots";
