-- AlterTable
ALTER TABLE "properties" ADD COLUMN "turnover_days" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN "available_from" DATE;
