ALTER TABLE bookings ADD COLUMN midtrans_next_check_at TIMESTAMPTZ(3);

-- Include recently issued Snap orders across an upgrade, even if the cashier
-- has since settled the balance. Never poll historical or disputed receipts.
UPDATE bookings b SET midtrans_next_check_at = CURRENT_TIMESTAMP + interval '2 minutes'
 WHERE b.payment_gateway = 'MIDTRANS' AND b.payment_ref_id <> ''
   AND b.payment_due_at > CURRENT_TIMESTAMP - interval '24 hours'
   AND b.payment_status IN ('UNPAID', 'FAILED', 'PAID')
   AND NOT b.legacy_payment_review AND b.midtrans_review_reason IS NULL
   AND NOT EXISTS (SELECT 1 FROM payment_receipts r WHERE r.booking_id = b.id AND r.source = 'MIDTRANS');

CREATE INDEX bookings_midtrans_next_check ON bookings (midtrans_next_check_at)
 WHERE midtrans_next_check_at IS NOT NULL;
