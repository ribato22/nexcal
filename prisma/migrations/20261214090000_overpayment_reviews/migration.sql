-- Existing reviews have no reliable cause. An owner can verify an older settlement
-- with Midtrans before reviewing the corresponding cashier and refund entries.
CREATE TYPE "MidtransReviewReason" AS ENUM ('OVERPAYMENT', 'GATEWAY');
ALTER TABLE "bookings" ADD COLUMN "midtrans_review_reason" "MidtransReviewReason";

CREATE TABLE "overpayment_reviews" (
    "booking_id" TEXT PRIMARY KEY REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "reviewed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "reviewed_by_name" TEXT NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" VARCHAR(500) NOT NULL CHECK (length(btrim("note")) > 0),
    "gross" BIGINT NOT NULL,
    "refunded" INTEGER NOT NULL CHECK ("refunded" > 0 AND "refunded" < "gross")
);
