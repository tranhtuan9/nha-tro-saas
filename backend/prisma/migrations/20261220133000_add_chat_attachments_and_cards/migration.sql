-- AlterTable
ALTER TABLE "chat_messages"
  ADD COLUMN "attachment_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "card_type" VARCHAR(20),
  ADD COLUMN "card_data" JSONB;
