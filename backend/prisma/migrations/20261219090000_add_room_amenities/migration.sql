-- AlterTable
ALTER TABLE "rooms" ADD COLUMN "amenities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
