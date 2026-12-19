-- AlterTable
ALTER TABLE "support_requests"
  ADD COLUMN "attachment_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "response_attachment_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
