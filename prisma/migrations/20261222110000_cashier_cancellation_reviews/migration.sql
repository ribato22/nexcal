-- Older offline cancellations kept the fully paid status. Surface only
-- documented cancellations with a single unambiguous cashier receipt.
-- A portal booking may still carry the quoted deposit even without checkout.
UPDATE bookings b
SET payment_status = 'REVIEW'
WHERE b.status = 'CANCELLED' AND b.payment_status = 'PAID'
  AND b.payment_gateway IS NULL AND b.payment_ref_id IS NULL
  AND b.payment_due_at IS NULL AND b.payment_expired_at IS NULL
  AND NOT b.legacy_payment_review AND b.midtrans_review_reason IS NULL
  AND (b.patient_cancelled_at IS NOT NULL OR b.clinic_cancelled_at IS NOT NULL)
  AND b.total_price > 0 AND b.dp_amount BETWEEN 0 AND b.total_price
  AND NOT EXISTS (SELECT FROM expired_deposit_reviews WHERE booking_id = b.id)
  AND NOT EXISTS (SELECT FROM overpayment_reviews WHERE booking_id = b.id)
  AND (SELECT count(*) = 1 AND count(*) FILTER (
         WHERE r.source = 'MANUAL' AND r.cashier_method IN ('CASH', 'BANK_TRANSFER')
           AND r.amount = b.total_price AND r.received_at IS NOT NULL) = 1
       FROM payment_receipts r WHERE r.booking_id = b.id);
