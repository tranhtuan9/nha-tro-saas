-- CreateTable
CREATE TABLE "chat_threads" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "landlord_id" UUID NOT NULL,
  "renter_id" UUID NOT NULL,
  "last_message_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_threads_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "chat_messages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "thread_id" UUID NOT NULL,
  "sender_id" UUID NOT NULL,
  "content" TEXT NOT NULL,
  "is_read" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- Indexes & Foreign Keys
CREATE UNIQUE INDEX "uq_chat_thread_tenant_renter" ON "chat_threads"("tenant_id", "renter_id");
CREATE INDEX "chat_threads_tenant_id_last_message_at_idx" ON "chat_threads"("tenant_id", "last_message_at");
CREATE INDEX "chat_messages_tenant_id_thread_id_created_at_idx" ON "chat_messages"("tenant_id", "thread_id", "created_at");

ALTER TABLE "chat_threads"
  ADD CONSTRAINT "chat_threads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "chat_threads_landlord_id_fkey" FOREIGN KEY ("landlord_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "chat_threads_renter_id_fkey" FOREIGN KEY ("renter_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "chat_messages"
  ADD CONSTRAINT "chat_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "chat_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "chat_messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Grants for app_user and app_system
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "chat_threads" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "chat_messages" TO app_user;
GRANT ALL ON TABLE "chat_threads" TO app_system;
GRANT ALL ON TABLE "chat_messages" TO app_system;

-- RLS: ENABLE + FORCE
ALTER TABLE "chat_threads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_threads" FORCE ROW LEVEL SECURITY;
ALTER TABLE "chat_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "chat_messages" FORCE ROW LEVEL SECURITY;

-- Policy PERMISSIVE (Tenant isolation) + RESTRICTIVE (Renter scope)
CREATE POLICY tenant_isolation_policy ON "chat_threads"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "chat_threads"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (
    CASE
      WHEN current_setting('app.current_role', true) = 'RENTER'
        THEN renter_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      ELSE TRUE
    END
  );

CREATE POLICY tenant_isolation_policy ON "chat_messages"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "chat_messages"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (
    CASE
      WHEN current_setting('app.current_role', true) = 'RENTER'
        THEN thread_id IN (
          SELECT ct.id FROM "chat_threads" ct
          WHERE ct.renter_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        )
      ELSE TRUE
    END
  );
