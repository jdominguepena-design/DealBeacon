-- DealBeacon — Stage 19c.3 Migration: Add ParcelAssessmentSnapshot (Strictly Additive)
-- Creates parcel_assessment_snapshots table, database-enforced uniqueness, partial latest-snapshot
-- index, anti-cycle/revision CHECK constraints, and foreign keys.
-- Zero modifications to any existing table, column, or row.

-- CreateTable
CREATE TABLE "parcel_assessment_snapshots" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "sourceName" TEXT NOT NULL DEFAULT 'NEBRASKAMAP_STATEWIDE_PARCELS',
    "sourceObjectId" INTEGER NOT NULL,
    "sourceParcelId" TEXT NOT NULL,
    "countyId" TEXT NOT NULL DEFAULT '055',
    "assessmentEffectiveDate" TIMESTAMP(3) NOT NULL,
    "shapeUpdateDate" TIMESTAMP(3),
    "assessmentYear" INTEGER NOT NULL,
    "sourcePublishedAt" TIMESTAMP(3),
    "extractedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceVersionKey" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "snapshotRevision" INTEGER NOT NULL DEFAULT 1,
    "isLatest" BOOLEAN NOT NULL DEFAULT true,
    "supersededAt" TIMESTAMP(3),
    "supersededBySnapshotId" TEXT,
    "totalAssessedValue" DECIMAL(14,2),
    "landAssessedValue" DECIMAL(14,2),
    "improvementsAssessedValue" DECIMAL(14,2),
    "otherImprovementsValue" DECIMAL(14,2),
    "agLandValue" DECIMAL(14,2),
    "replacementCostNew" DECIMAL(14,2),
    "valuationState" TEXT NOT NULL,
    "valuationSumMatches" BOOLEAN,
    "valuationSumDelta" DECIMAL(14,2),
    "recordedTransferDate" TIMESTAMP(3),
    "rawRecordedTransferDate" TEXT,
    "transferDateStatus" TEXT NOT NULL,
    "recordedConsideration" DECIMAL(14,2),
    "sharedInstrumentConsideration" DECIMAL(14,2),
    "considerationStatus" TEXT NOT NULL,
    "instrumentReference" TEXT,
    "instrumentReferenceFormat" TEXT,
    "isMultiParcelInstrument" BOOLEAN NOT NULL DEFAULT false,
    "sharedInstrumentParcelCount" INTEGER,
    "saleUseabilityCode" TEXT,
    "armsLengthVerified" BOOLEAN NOT NULL DEFAULT false,
    "schoolDistrictCode" TEXT,
    "schoolDistrictName" TEXT,
    "taxDistrictCode" TEXT,
    "zoningCode" TEXT,
    "classificationCode" TEXT,
    "neighborhoodCode" TEXT,
    "dataQualityFlagsJson" JSONB,
    "quarantineReason" TEXT,
    "contentSha256" TEXT NOT NULL,
    "latestSourceRecordId" TEXT,
    "ingestionRunId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "parcel_assessment_snapshots_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "parcel_assessment_snapshots_revision_positive_chk" CHECK ("snapshotRevision" >= 1),
    CONSTRAINT "parcel_assessment_snapshots_no_self_supersession_chk" CHECK ("supersededBySnapshotId" IS NULL OR "supersededBySnapshotId" <> "id"),
    CONSTRAINT "parcel_assessment_snapshots_superseded_not_latest_chk" CHECK (NOT ("isLatest" = true AND "supersededBySnapshotId" IS NOT NULL))
);

-- CreateIndex (Database-enforced idempotency, monotonic revision uniqueness, and single latest snapshot per property+source)
CREATE UNIQUE INDEX "parcel_assessment_snapshots_idempotencyKey_key" ON "parcel_assessment_snapshots"("idempotencyKey");

CREATE UNIQUE INDEX "parcel_assessment_snapshots_prop_src_date_rev_key" ON "parcel_assessment_snapshots"("propertyId", "sourceName", "assessmentEffectiveDate", "snapshotRevision");

CREATE UNIQUE INDEX "parcel_assessment_snapshots_one_latest_per_prop_src_idx" ON "parcel_assessment_snapshots"("propertyId", "sourceName") WHERE ("isLatest" = true);

-- Query & Lookup Indexes
CREATE INDEX "parcel_assessment_snapshots_propertyId_isLatest_idx" ON "parcel_assessment_snapshots"("propertyId", "isLatest");

CREATE INDEX "parcel_assessment_snapshots_propertyId_assessmentEffectiveD_idx" ON "parcel_assessment_snapshots"("propertyId", "assessmentEffectiveDate");

CREATE INDEX "parcel_assessment_snapshots_sourceName_sourceVersionKey_idx" ON "parcel_assessment_snapshots"("sourceName", "sourceVersionKey");

CREATE INDEX "parcel_assessment_snapshots_sourceParcelId_idx" ON "parcel_assessment_snapshots"("sourceParcelId");

CREATE INDEX "parcel_assessment_snapshots_schoolDistrictCode_idx" ON "parcel_assessment_snapshots"("schoolDistrictCode");

CREATE INDEX "parcel_assessment_snapshots_totalAssessedValue_idx" ON "parcel_assessment_snapshots"("totalAssessedValue");

CREATE INDEX "parcel_assessment_snapshots_recordedTransferDate_idx" ON "parcel_assessment_snapshots"("recordedTransferDate");

CREATE INDEX "parcel_assessment_snapshots_instrumentReference_idx" ON "parcel_assessment_snapshots"("instrumentReference");

-- AddForeignKey
ALTER TABLE "parcel_assessment_snapshots" ADD CONSTRAINT "parcel_assessment_snapshots_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "parcel_assessment_snapshots" ADD CONSTRAINT "parcel_assessment_snapshots_supersededBySnapshotId_fkey" FOREIGN KEY ("supersededBySnapshotId") REFERENCES "parcel_assessment_snapshots"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "parcel_assessment_snapshots" ADD CONSTRAINT "parcel_assessment_snapshots_latestSourceRecordId_fkey" FOREIGN KEY ("latestSourceRecordId") REFERENCES "source_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "parcel_assessment_snapshots" ADD CONSTRAINT "parcel_assessment_snapshots_ingestionRunId_fkey" FOREIGN KEY ("ingestionRunId") REFERENCES "ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
