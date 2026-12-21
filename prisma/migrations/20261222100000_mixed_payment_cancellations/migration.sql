-- Before 2.39, cancellation could leave a settled deposit + cashier balance
-- marked PAID. Only surface unambiguous cases. Never infer who cancelled from
-- a free-text note, alter a receipt, or overwrite a previous owner decision.
UPDATE bookings b
SET payment_status = 'REVIEW',
    midtrans_review_reason = CASE WHEN b.patient_cancelled_at IS NOT NULL
      THEN 'PATIENT_CANCELLED' ELSE 'CLINIC_CANCELLED' END::"MidtransReviewReason"
WHERE b.status = 'CANCELLED' AND b.payment_status = 'PAID'
  AND b.payment_gateway = 'MIDTRANS' AND NOT b.legacy_payment_review
  AND b.midtrans_review_reason IS NULL AND b.payment_expired_at IS NULL
  AND (b.patient_cancelled_at IS NOT NULL OR b.clinic_cancelled_at IS NOT NULL)
  AND b.dp_amount > 0 AND b.dp_amount < b.total_price
  AND NOT EXISTS (SELECT FROM expired_deposit_reviews WHERE booking_id = b.id)
  AND NOT EXISTS (SELECT FROM overpayment_reviews WHERE booking_id = b.id)
  AND (SELECT count(*) = 2 AND bool_and(r.received_at IS NOT NULL)
         AND count(*) FILTER (WHERE r.source = 'MIDTRANS' AND r.amount = b.dp_amount) = 1
         AND count(*) FILTER (WHERE r.source = 'MANUAL' AND r.amount = b.total_price - b.dp_amount) = 1
       FROM payment_receipts r WHERE r.booking_id = b.id);
