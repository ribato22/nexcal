-- The deadline alone does not tell us whether a booking was cancelled by a
-- person or released by the payment expiry process. Leave older rows unclassified.
ALTER TABLE "bookings" ADD COLUMN "payment_expired_at" TIMESTAMPTZ(3);
ALTER TYPE "MidtransReviewReason" ADD VALUE 'EXPIRED_DEPOSIT';

CREATE TABLE "expired_deposit_reviews" (
    "booking_id" TEXT PRIMARY KEY REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "reviewed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "reviewed_by_name" TEXT NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" VARCHAR(500) NOT NULL CHECK (length(btrim("note")) > 0),
    "amount" INTEGER NOT NULL CHECK ("amount" > 0)
);
