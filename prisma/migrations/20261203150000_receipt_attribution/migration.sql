BEGIN;

ALTER TABLE payment_receipts ADD COLUMN provider_id TEXT, ADD COLUMN service_type_id TEXT;
UPDATE payment_receipts AS r SET provider_id = b.user_id, service_type_id = b.service_type_id
FROM bookings AS b WHERE b.id = r.booking_id;

ALTER TABLE payment_receipts
  ALTER COLUMN provider_id SET NOT NULL,
  ALTER COLUMN service_type_id SET NOT NULL,
  ADD FOREIGN KEY (provider_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD FOREIGN KEY (service_type_id) REFERENCES service_types(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX payment_receipts_provider_id_received_at_idx ON payment_receipts(provider_id, received_at);

-- Receipts from any writer, including an older application during deployment, keep
-- the assignment in effect when they are posted. Transfers lock the same booking.
CREATE FUNCTION snapshot_receipt_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT user_id, service_type_id INTO STRICT NEW.provider_id, NEW.service_type_id
    FROM bookings WHERE id = NEW.booking_id FOR SHARE;
  RETURN NEW;
END;
$$;
CREATE TRIGGER snapshot_receipt_assignment BEFORE INSERT ON payment_receipts
FOR EACH ROW EXECUTE FUNCTION snapshot_receipt_assignment();

COMMIT;
