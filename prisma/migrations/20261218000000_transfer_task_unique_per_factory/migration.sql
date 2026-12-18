-- DropIndex
DROP INDEX "transfer_tasks_collectionPointId_startDate_endDate_key";

-- CreateIndex
CREATE UNIQUE INDEX "transfer_tasks_collectionPointId_factoryId_startDate_endDat_key" ON "transfer_tasks"("collectionPointId", "factoryId", "startDate", "endDate");

