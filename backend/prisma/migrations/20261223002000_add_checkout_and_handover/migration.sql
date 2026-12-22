-- CreateEnum
CREATE TYPE "CheckoutRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "HandoverPhase" AS ENUM ('CHECK_IN', 'CHECK_OUT');

-- CreateTable
CREATE TABLE "checkout_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "renter_id" UUID NOT NULL,
  "requested_date" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "CheckoutRequestStatus" NOT NULL DEFAULT 'PENDING',
  "landlord_note" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "checkout_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "handover_checklists" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "phase" "HandoverPhase" NOT NULL,
  "items" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "attachment_urls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "note" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "handover_checklists_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "checkout_requests_tenant_id_status_idx" ON "checkout_requests"("tenant_id", "status");
CREATE INDEX "checkout_requests_contract_id_idx" ON "checkout_requests"("contract_id");
CREATE UNIQUE INDEX "uq_handover_contract_phase" ON "handover_checklists"("contract_id", "phase");
CREATE INDEX "handover_checklists_tenant_id_contract_id_idx" ON "handover_checklists"("tenant_id", "contract_id");

ALTER TABLE "checkout_requests"
  ADD CONSTRAINT "checkout_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "checkout_requests_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "checkout_requests_renter_id_fkey" FOREIGN KEY ("renter_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "handover_checklists"
  ADD CONSTRAINT "handover_checklists_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "handover_checklists_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "checkout_requests" TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "handover_checklists" TO app_user;
GRANT ALL ON TABLE "checkout_requests" TO app_system;
GRANT ALL ON TABLE "handover_checklists" TO app_system;

ALTER TABLE "checkout_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "checkout_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "handover_checklists" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "handover_checklists" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON "checkout_requests"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "checkout_requests"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (
    CASE
      WHEN current_setting('app.current_role', true) = 'RENTER'
        THEN renter_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      ELSE TRUE
    END
  );

CREATE POLICY tenant_isolation_policy ON "handover_checklists"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "handover_checklists"
  AS RESTRICTIVE FOR ALL TO app_user
  USING (
    CASE
      WHEN current_setting('app.current_role', true) = 'RENTER'
        THEN contract_id IN (
          SELECT c.id FROM "contracts" c
          WHERE c.renter_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
        )
      ELSE TRUE
    END
  );
