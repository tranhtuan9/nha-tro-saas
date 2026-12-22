-- CreateTable
CREATE TABLE "contract_occupants" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "tenant_id" UUID NOT NULL,
  "contract_id" UUID NOT NULL,
  "full_name" VARCHAR(150) NOT NULL,
  "phone" VARCHAR(20),
  "national_id" VARCHAR(20),
  "relationship" VARCHAR(60),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contract_occupants_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "contract_occupants_tenant_id_contract_id_idx" ON "contract_occupants"("tenant_id", "contract_id");

ALTER TABLE "contract_occupants"
  ADD CONSTRAINT "contract_occupants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "contract_occupants_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "contract_occupants" TO app_user;
GRANT ALL ON TABLE "contract_occupants" TO app_system;

ALTER TABLE "contract_occupants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contract_occupants" FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation_policy ON "contract_occupants"
  AS PERMISSIVE FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant', true), '')::uuid);

CREATE POLICY renter_restrictive_policy ON "contract_occupants"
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

-- AlterTable
ALTER TABLE "support_requests"
  ADD COLUMN "repair_cost" DECIMAL(12, 0),
  ADD COLUMN "billed_invoice_id" UUID;
