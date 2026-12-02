ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIAL';
ALTER TYPE "PaymentStatus" ADD VALUE 'REVIEW';

ALTER TABLE "bookings" ADD COLUMN "legacy_payment_review" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "payment_receipts" (
    "id" TEXT PRIMARY KEY,
    "booking_id" TEXT NOT NULL REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "amount" INTEGER NOT NULL CHECK ("amount" > 0),
    "source" TEXT NOT NULL,
    "received_at" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "payment_receipts_booking_id_source_key" ON "payment_receipts"("booking_id", "source");
CREATE INDEX "payment_receipts_received_at_idx" ON "payment_receipts"("received_at");
