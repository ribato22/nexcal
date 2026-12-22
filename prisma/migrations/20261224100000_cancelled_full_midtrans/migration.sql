-- Two full receipts may exceed the range of one service price.
ALTER TABLE expired_deposit_reviews ALTER COLUMN amount TYPE BIGINT;

-- Before 2.42, a cancelled full checkout could be left PAID with only the
-- cashier receipt, or with an unresolved excess after both receipts arrived.
-- Zero is the legacy representation of a full online payment.
UPDATE bookings b
SET payment_status = 'REVIEW',
    midtrans_review_reason = CASE WHEN b.clinic_cancelled_at IS NOT NULL
      THEN 'CLINIC_CANCELLED' ELSE 'PATIENT_CANCELLED' END::"MidtransReviewReason"
WHERE b.status = 'CANCELLED' AND b.payment_status IN ('PAID', 'REVIEW')
  AND b.payment_gateway = 'MIDTRANS' AND NOT b.legacy_payment_review
  AND b.total_price > 0 AND b.dp_amount IN (0, b.total_price)
  AND (b.midtrans_review_reason IS NULL OR b.midtrans_review_reason = 'OVERPAYMENT')
  AND b.payment_expired_at IS NULL
  AND (b.patient_cancelled_at IS NOT NULL OR b.clinic_cancelled_at IS NOT NULL)
  AND NOT EXISTS (SELECT FROM expired_deposit_reviews WHERE booking_id = b.id)
  AND NOT EXISTS (SELECT FROM cashier_cancellation_reviews WHERE booking_id = b.id)
  AND (SELECT bool_and(r.received_at IS NOT NULL AND r.amount = b.total_price)
         AND count(*) FILTER (WHERE r.source = 'MANUAL'
           AND r.cashier_method IN ('CASH', 'BANK_TRANSFER')) = 1
         AND ((count(*) = 1 AND b.payment_status = 'PAID' AND b.midtrans_review_reason IS NULL
           AND NOT EXISTS (SELECT FROM overpayment_reviews WHERE booking_id = b.id))
           OR (count(*) = 2 AND count(*) FILTER (WHERE r.source = 'MIDTRANS') = 1))
       FROM payment_receipts r WHERE r.booking_id = b.id);
