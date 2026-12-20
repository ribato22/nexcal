CREATE TABLE deposit_request_decisions (
  booking_id TEXT NOT NULL REFERENCES deposit_review_requests(booking_id) ON DELETE CASCADE ON UPDATE CASCADE,
  deadline TIMESTAMPTZ(3) NOT NULL,
  reviewed_by_id TEXT REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  reviewed_by_name TEXT NOT NULL,
  reviewed_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note TEXT NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  PRIMARY KEY (booking_id, deadline)
);

CREATE INDEX deposit_request_decisions_reviewed_by_id_idx ON deposit_request_decisions(reviewed_by_id);
