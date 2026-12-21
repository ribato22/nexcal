-- A cancelled visit can be refunded at the cashier before its first
-- Midtrans receipt arrives. Preserve that decision independently of the
-- later, combined refund decision. A replay cannot create a second receipt.
CREATE TABLE "cashier_cancellation_reviews" (
    "booking_id" TEXT PRIMARY KEY REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "reviewed_by_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "reviewed_by_name" TEXT NOT NULL,
    "reviewed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" VARCHAR(500) NOT NULL CHECK (length(btrim("note")) > 0),
    "amount" INTEGER NOT NULL CHECK ("amount" > 0)
);

-- Repair only documented cancellations with a full cashier receipt and
-- either no deposit or one matching deposit. Keep disputes and all original
-- receipts, refunds and overpayment decisions intact.
UPDATE bookings b
SET payment_status = 'REVIEW',
    midtrans_review_reason = CASE WHEN b.patient_cancelled_at IS NOT NULL
      THEN 'PATIENT_CANCELLED' ELSE 'CLINIC_CANCELLED' END::"MidtransReviewReason"
WHERE b.status = 'CANCELLED' AND b.payment_status IN ('PAID', 'REVIEW')
  AND b.payment_gateway = 'MIDTRANS' AND NOT b.legacy_payment_review
  AND b.dp_amount > 0 AND b.dp_amount < b.total_price
  AND (b.midtrans_review_reason IS NULL OR b.midtrans_review_reason = 'OVERPAYMENT')
  AND b.payment_expired_at IS NULL
  AND (b.patient_cancelled_at IS NOT NULL OR b.clinic_cancelled_at IS NOT NULL)
  AND NOT EXISTS (SELECT FROM expired_deposit_reviews WHERE booking_id = b.id)
  AND (SELECT bool_and(r.received_at IS NOT NULL)
         AND count(*) FILTER (WHERE r.source = 'MANUAL' AND r.amount = b.total_price
           AND r.cashier_method IN ('CASH', 'BANK_TRANSFER')) = 1
         AND ((count(*) = 1 AND b.payment_status = 'PAID' AND b.midtrans_review_reason IS NULL
           AND NOT EXISTS (SELECT FROM overpayment_reviews WHERE booking_id = b.id))
           OR (count(*) = 2 AND count(*) FILTER (WHERE r.source = 'MIDTRANS' AND r.amount = b.dp_amount) = 1))
       FROM payment_receipts r WHERE r.booking_id = b.id);
