CREATE TABLE "daily_cash_closings" (
    "id" TEXT PRIMARY KEY,
    "period" DATE NOT NULL,
    "organization_id" TEXT REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "solo_owner_id" TEXT REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "closed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "closed_by_name" TEXT NOT NULL,
    "closed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opening" BIGINT NOT NULL CHECK ("opening" >= 0),
    "counted" BIGINT NOT NULL CHECK ("counted" >= 0),
    "cash_in" BIGINT NOT NULL CHECK ("cash_in" >= 0),
    "cash_out" BIGINT NOT NULL CHECK ("cash_out" >= 0),
    "ledger_token" CHAR(64) NOT NULL,
    "note" VARCHAR(500) NOT NULL,
    CONSTRAINT "cash_closing_one_clinic" CHECK (num_nonnulls("organization_id", "solo_owner_id") = 1)
);

CREATE UNIQUE INDEX "daily_cash_closings_organization_id_period_key" ON "daily_cash_closings"("organization_id", "period");
CREATE UNIQUE INDEX "daily_cash_closings_solo_owner_id_period_key" ON "daily_cash_closings"("solo_owner_id", "period");
