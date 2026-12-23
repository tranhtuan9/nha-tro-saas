-- CreateEnum
CREATE TYPE "TempResidenceStatus" AS ENUM ('NOT_REGISTERED', 'REGISTERED');

-- AlterTable
ALTER TABLE "contract_occupants"
  ADD COLUMN "temp_residence_status" "TempResidenceStatus" NOT NULL DEFAULT 'NOT_REGISTERED',
  ADD COLUMN "temp_residence_registered_at" TIMESTAMPTZ;
