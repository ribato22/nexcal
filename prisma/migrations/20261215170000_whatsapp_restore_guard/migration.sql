-- This local marker belongs to the running database, never to a backup.
-- The migration seeds existing installations so upgrades do not hold live work.
CREATE TABLE whatsapp_delivery_guard (
  id INTEGER PRIMARY KEY CHECK (id = 1)
);
INSERT INTO whatsapp_delivery_guard (id) VALUES (1);

-- A restored payment hold can expire or settle again, recreating a message
-- which did not yet exist in the backup. Hold only its first decision.
CREATE TABLE whatsapp_restored_pending (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE FUNCTION hold_restored_whatsapp_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM whatsapp_restored_pending WHERE booking_id = NEW.id;
  IF FOUND THEN
    UPDATE booking_lifecycle_jobs SET state = 'attention', reason = 'restore_review',
      lease_id = NULL, lease_until = NULL, sending_revision = NULL
    WHERE booking_id = NEW.id AND channel = 'whatsapp' AND state = 'pending';
  END IF;
  RETURN NEW;
END;
$$;
-- PostgreSQL runs same-event triggers in name order. Run after queue_booking_lifecycle.
CREATE TRIGGER review_restored_whatsapp AFTER UPDATE OF status ON bookings
FOR EACH ROW WHEN (OLD.status = 'PENDING' AND NEW.status IN ('CONFIRMED', 'CANCELLED'))
EXECUTE FUNCTION hold_restored_whatsapp_decision();
