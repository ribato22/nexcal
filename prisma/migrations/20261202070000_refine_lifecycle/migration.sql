CREATE OR REPLACE FUNCTION queue_booking_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- Keep the latest scheduled time on historical events, even if a move
    -- was still queued when the visit was marked completed or no-show.
    message_action := 'skip';
  END IF;
  -- Cancellation clears meeting_url in the BEFORE trigger. Preserve the
  -- previous evidence here, so a disconnected legacy event remains visible.
  IF calendar_action = 'legacy' AND OLD.meeting_url IS NULL AND NOT EXISTS (
       SELECT 1 FROM users WHERE id = NEW.user_id AND google_calendar_grant_id IS NOT NULL
     ) THEN calendar_action := NULL; END IF;
  IF calendar_action IS NOT NULL THEN PERFORM queue_booking_change(NEW.id, 'calendar', calendar_action); END IF;
  IF message_action IS NOT NULL THEN PERFORM queue_booking_change(NEW.id, 'whatsapp', message_action); END IF;
  RETURN NEW;
END;
$$;
