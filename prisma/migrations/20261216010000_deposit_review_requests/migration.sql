CREATE TABLE deposit_review_requests (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE ON UPDATE CASCADE,
  requested_by_id TEXT REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  requested_by_name TEXT NOT NULL,
  requested_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX deposit_review_requests_organization_id_idx ON deposit_review_requests(organization_id);
CREATE INDEX deposit_review_requests_requested_by_id_idx ON deposit_review_requests(requested_by_id);
