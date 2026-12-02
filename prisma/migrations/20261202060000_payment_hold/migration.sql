ALTER TABLE organizations ADD COLUMN payment_hold_minutes integer NOT NULL DEFAULT 30
  CHECK (payment_hold_minutes BETWEEN 5 AND 10080);
-- Existing bookings retain the payment terms in effect when they were made.
ALTER TABLE bookings ADD COLUMN payment_due_at timestamptz(3);
CREATE INDEX bookings_pending_payment_deadline ON bookings (payment_due_at)
  WHERE payment_due_at IS NOT NULL AND status = 'PENDING' AND payment_status IN ('UNPAID', 'FAILED');
