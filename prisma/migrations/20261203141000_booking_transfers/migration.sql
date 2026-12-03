-- Snapshot actor and practitioner identities so names in the visit history remain stable.
CREATE TABLE booking_transfers (
  request_id UUID PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  from_provider_id TEXT NOT NULL,
  from_provider_name TEXT NOT NULL,
  from_service_id TEXT NOT NULL,
  to_provider_id TEXT NOT NULL,
  to_provider_name TEXT NOT NULL,
  to_service_id TEXT NOT NULL,
  old_start TIMESTAMP(3) NOT NULL,
  old_end TIMESTAMP(3) NOT NULL,
  new_start TIMESTAMP(3) NOT NULL,
  new_end TIMESTAMP(3) NOT NULL,
  recorded_by_id TEXT NOT NULL,
  recorded_by_name TEXT NOT NULL,
  recorded_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  patient_agreed BOOLEAN NOT NULL CHECK (patient_agreed),
  previous_calendar_needs_review BOOLEAN NOT NULL,
  CHECK (from_provider_id <> to_provider_id AND old_end > old_start AND new_end > new_start)
);

CREATE INDEX booking_transfers_booking_id_recorded_at_idx ON booking_transfers(booking_id, recorded_at);
