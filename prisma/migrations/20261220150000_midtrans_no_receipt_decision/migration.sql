-- The existing primary key permits exactly one decision for the last attempt.
-- The owner name survives account deletion. No receipt or desk request is created.
ALTER TABLE midtrans_recovery_checks
  ADD COLUMN review_deadline TIMESTAMPTZ(3),
  ADD COLUMN reviewed_at TIMESTAMPTZ(3),
  ADD COLUMN reviewed_by_id TEXT REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD COLUMN reviewed_by_name TEXT,
  ADD COLUMN review_note TEXT,
  ADD CONSTRAINT midtrans_recovery_decision_complete CHECK (
    (review_deadline IS NULL AND reviewed_at IS NULL AND reviewed_by_id IS NULL
      AND reviewed_by_name IS NULL AND review_note IS NULL)
    OR (attempt = 3 AND outcome = 'NOT_FOUND' AND finished_at IS NOT NULL AND NOT needs_review
      AND review_deadline IS NOT NULL AND reviewed_at IS NOT NULL AND reviewed_by_name IS NOT NULL
      AND review_note IS NOT NULL AND length(btrim(review_note)) BETWEEN 1 AND 500)
  );

CREATE INDEX midtrans_recovery_checks_reviewed_by_id_idx ON midtrans_recovery_checks(reviewed_by_id);
