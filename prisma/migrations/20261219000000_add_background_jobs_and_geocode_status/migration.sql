-- AlterTable
ALTER TABLE "stores" ADD COLUMN "geocodeFailCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "geocodeLastError" TEXT;

-- CreateEnum
CREATE TYPE "BackgroundJobType" AS ENUM ('STORE_GEOCODE', 'STORE_TRANSLATE', 'VEHICLE_TRANSLATE');

-- CreateEnum
CREATE TYPE "BackgroundJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateTable
CREATE TABLE "background_jobs" (
    "id" TEXT NOT NULL,
    "type" "BackgroundJobType" NOT NULL,
    "collectionPointId" TEXT NOT NULL,
    "requestedById" TEXT,
    "status" "BackgroundJobStatus" NOT NULL DEFAULT 'PENDING',
    "targetLanguage" TEXT,
    "includeCollectionPoint" BOOLEAN NOT NULL DEFAULT false,
    "targetIds" JSONB,
    "total" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "background_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "background_jobs_type_status_createdAt_idx" ON "background_jobs"("type", "status", "createdAt");

-- CreateIndex
CREATE INDEX "background_jobs_collectionPointId_type_createdAt_idx" ON "background_jobs"("collectionPointId", "type", "createdAt");

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_collectionPointId_fkey" FOREIGN KEY ("collectionPointId") REFERENCES "collection_points"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
