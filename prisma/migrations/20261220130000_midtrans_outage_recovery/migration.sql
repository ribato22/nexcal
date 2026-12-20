-- The existing booking schedule is the queue. Never requeue unscheduled historical orders.
CREATE TABLE midtrans_recovery_checks (
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  attempt INTEGER NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  scheduled_for TIMESTAMPTZ(3) NOT NULL,
  started_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMPTZ(3),
  outcome TEXT NOT NULL DEFAULT 'CHECKING' CHECK (outcome IN (
    'CHECKING', 'INTERRUPTED', 'SUPERSEDED', 'PAID', 'PENDING', 'FAILED', 'EXPIRED',
    'DENIED_OR_CANCELLED', 'REFUND_NOTICE', 'REVIEW', 'IGNORED', 'REJECTED', 'UNAVAILABLE', 'NOT_FOUND'
  )),
  needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (booking_id, attempt)
);

CREATE INDEX midtrans_recovery_checks_open ON midtrans_recovery_checks (booking_id) WHERE needs_review;
