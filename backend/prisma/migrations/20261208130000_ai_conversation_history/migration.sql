-- Lịch sử hội thoại của Trợ lý AI: mỗi hội thoại thuộc một Landlord trong Tenant,
-- mỗi tin nhắn thuộc một hội thoại. tenant_id luôn lấy từ JWT qua app.current_tenant.

CREATE TABLE "ai_conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(150) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_conversations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" VARCHAR(20) NOT NULL,
    "content" TEXT NOT NULL,
    "proposal_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "chk_ai_messages_role" CHECK ("role" IN ('user', 'assistant'))
);

CREATE INDEX "ai_conversations_tenant_id_user_id_updated_at_idx" ON "ai_conversations"("tenant_id", "user_id", "updated_at");
CREATE INDEX "ai_messages_conversation_id_created_at_idx" ON "ai_messages"("conversation_id", "created_at");
CREATE INDEX "ai_messages_tenant_id_idx" ON "ai_messages"("tenant_id");

ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_conversations" ADD CONSTRAINT "ai_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ai_messages" ADD CONSTRAINT "ai_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- PERMISSIVE: cô lập theo tenant_id từ JWT; RESTRICTIVE: Renter không được đọc/ghi lịch sử chat.
ALTER TABLE "ai_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_conversations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON "ai_conversations"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "ai_conversations"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (current_setting('app.current_role', true) <> 'RENTER')
  WITH CHECK (current_setting('app.current_role', true) <> 'RENTER');

ALTER TABLE "ai_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation_policy ON "ai_messages"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "ai_messages"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (current_setting('app.current_role', true) <> 'RENTER')
  WITH CHECK (current_setting('app.current_role', true) <> 'RENTER');

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ai_conversations" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ai_conversations" TO app_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ai_messages" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "ai_messages" TO app_system;
