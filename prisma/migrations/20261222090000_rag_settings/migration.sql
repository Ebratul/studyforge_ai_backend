-- Site-wide RAG tuning edited in the admin area (docs/RAG_SETTINGS_SPEC.md).
--
-- Additive and backward compatible: one new table, nothing existing is touched. With no row (or NULL columns) every value falls back to the
-- deployment default, so behaviour is unchanged until an admin saves the form.
CREATE TABLE "RagSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "chunkTargetChars" INTEGER,
    "chunkOverlapChars" INTEGER,
    "retrievalTopK" INTEGER,
    "retrievalMinSimilarity" DOUBLE PRECISION,
    "retrievalMaxContextChars" INTEGER,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RagSettings_pkey" PRIMARY KEY ("id")
);
