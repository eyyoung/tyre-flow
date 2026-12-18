-- AlterTable
ALTER TABLE "transfer_tasks" ADD COLUMN     "targetLoss" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "transfer_records" ADD COLUMN     "editedAt" TIMESTAMP(3);

