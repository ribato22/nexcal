ALTER TABLE users ADD COLUMN google_calendar_grant_id UUID;
UPDATE users SET google_calendar_grant_id = gen_random_uuid()
 WHERE NULLIF(google_access_token, '') IS NOT NULL AND NULLIF(google_refresh_token, '') IS NOT NULL;

ALTER TABLE bookings
  ADD COLUMN confirmation_requested BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN google_event_id TEXT,
  ADD COLUMN google_event_grant_id UUID;
CREATE UNIQUE INDEX bookings_google_event_id_key ON bookings(google_event_id);

-- One latest desired operation per channel. Revisions supersede queued stale
-- changes. Leases survive a revision change so an in-flight send finishes first.
CREATE TABLE booking_lifecycle_jobs (
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('calendar','whatsapp')),
  kind TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','failed','done','attention')),
  reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_id UUID,
  lease_until TIMESTAMPTZ(3),
  sending_revision INTEGER,
  PRIMARY KEY (booking_id, channel)
);
CREATE INDEX booking_lifecycle_jobs_state_next_attempt_at_idx ON booking_lifecycle_jobs(state, next_attempt_at);

CREATE FUNCTION queue_booking_change(booking_key TEXT, target TEXT, action TEXT) RETURNS void LANGUAGE sql AS $$
  INSERT INTO booking_lifecycle_jobs(booking_id, channel, kind) VALUES (booking_key, target, action)
  ON CONFLICT (booking_id, channel) DO UPDATE SET
    kind = EXCLUDED.kind, revision = booking_lifecycle_jobs.revision + 1, attempts = 0,
    state = 'pending', reason = NULL, next_attempt_at = CURRENT_TIMESTAMP
$$;

-- Bind an identity only for a new confirmation. Calendar IDs assigned by Google
-- before this release cannot safely be inferred from a private title or time.
CREATE FUNCTION bind_booking_calendar_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'PENDING' THEN NEW.confirmation_requested := false; END IF;
  IF NEW.status = 'CANCELLED' THEN NEW.meeting_url := NULL; END IF;
  IF NEW.google_event_id IS NULL AND (
       (NEW.confirmation_requested AND NOT OLD.confirmation_requested)
       OR (OLD.status = 'PENDING' AND NEW.status = 'CONFIRMED')
     ) THEN
    NEW.google_event_id := replace(NEW.calendar_uid::text, '-', '');
    SELECT u.google_calendar_grant_id INTO NEW.google_event_grant_id FROM users u WHERE u.id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bind_booking_calendar_event BEFORE UPDATE OF status, confirmation_requested ON bookings
FOR EACH ROW EXECUTE FUNCTION bind_booking_calendar_event();

CREATE FUNCTION queue_booking_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  calendar_action TEXT;
  message_action TEXT;
BEGIN
  IF NEW.status = 'CANCELLED' AND OLD.status <> 'CANCELLED' THEN
    calendar_action := CASE WHEN NEW.google_event_id IS NOT NULL THEN 'cancelled'
      WHEN OLD.status = 'CONFIRMED' THEN 'legacy' END;
    message_action := 'cancelled';
  ELSIF NEW.status = 'CONFIRMED' AND OLD.status <> 'CONFIRMED' THEN
    -- Successful provisioning already reconciled Google before this transition.
    IF NOT (OLD.confirmation_requested AND NEW.meeting_url IS NOT NULL) THEN calendar_action := 'confirmed'; END IF;
    message_action := 'confirmed';
  ELSIF NEW.status IN ('PENDING','CONFIRMED') AND
        (NEW.start_time, NEW.end_time) IS DISTINCT FROM (OLD.start_time, OLD.end_time) THEN
    IF NEW.confirmation_requested THEN calendar_action := 'prepare';
    ELSIF NEW.status = 'CONFIRMED' THEN
      calendar_action := CASE WHEN NEW.google_event_id IS NULL THEN 'legacy' ELSE 'rescheduled' END;
    END IF;
    message_action := 'rescheduled';
  ELSIF NEW.confirmation_requested AND NOT OLD.confirmation_requested THEN
    calendar_action := 'prepare';
  ELSIF OLD.confirmation_requested AND NOT NEW.confirmation_requested THEN
    calendar_action := 'cancelled';
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Keep completed historical appointments, but supersede unsent old notifications.
    calendar_action := 'skip';
    message_action := 'skip';
  END IF;
  IF calendar_action IS NOT NULL THEN PERFORM queue_booking_change(NEW.id, 'calendar', calendar_action); END IF;
  IF message_action IS NOT NULL THEN PERFORM queue_booking_change(NEW.id, 'whatsapp', message_action); END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER queue_booking_lifecycle AFTER UPDATE OF status, confirmation_requested, start_time, end_time ON bookings
FOR EACH ROW EXECUTE FUNCTION queue_booking_lifecycle();
