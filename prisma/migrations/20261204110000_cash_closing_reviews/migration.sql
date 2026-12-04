-- Past closings have no transaction membership snapshot. Leave their token NULL.
ALTER TABLE "daily_cash_closings"
    ADD COLUMN "membership_token" CHAR(64),
    ADD COLUMN "entry_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "daily_cash_closing_reviews" (
    "id" UUID PRIMARY KEY,
    "closing_id" TEXT NOT NULL REFERENCES "daily_cash_closings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "reviewed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "reviewed_by_name" TEXT NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" VARCHAR(500) NOT NULL CHECK (length(trim("note")) > 0),
    "review_token" CHAR(64) NOT NULL,
    "membership_token" CHAR(64) NOT NULL,
    "entry_keys" TEXT[] NOT NULL,
    "cash_net" BIGINT NOT NULL
);

CREATE UNIQUE INDEX "daily_cash_closing_reviews_closing_id_revision_key"
    ON "daily_cash_closing_reviews"("closing_id", "revision");
