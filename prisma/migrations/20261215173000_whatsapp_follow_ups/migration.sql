CREATE TABLE whatsapp_follow_ups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind TEXT NOT NULL,
  reason TEXT,
  opened_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TIMESTAMPTZ(3),
  reviewed_visit_at TIMESTAMP(3),
  reviewed_practitioner TEXT,
  actor_id TEXT,
  actor_name TEXT,
  outcome TEXT CHECK (outcome IN ('verified','manual','skip')),
  CHECK ((reviewed_at IS NULL AND actor_id IS NULL AND actor_name IS NULL AND outcome IS NULL
          AND reviewed_visit_at IS NULL AND reviewed_practitioner IS NULL)
      OR (reviewed_at IS NOT NULL AND actor_id IS NOT NULL AND actor_name IS NOT NULL AND outcome IS NOT NULL
          AND reviewed_visit_at IS NOT NULL AND reviewed_practitioner IS NOT NULL))
);
CREATE INDEX whatsapp_follow_ups_booking_id_idx ON whatsapp_follow_ups(booking_id);
CREATE INDEX whatsapp_follow_ups_reviewed_at_opened_at_idx ON whatsapp_follow_ups(reviewed_at, opened_at);
-- One current incident per queue, including when a message and reminder fail together.
CREATE UNIQUE INDEX whatsapp_follow_ups_open_idx ON whatsapp_follow_ups(booking_id, (kind = 'reminder'))
  WHERE reviewed_at IS NULL;

CREATE FUNCTION sync_whatsapp_follow_up() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reminder BOOLEAN := TG_TABLE_NAME = 'booking_reminders';
  problem BOOLEAN;
  message_kind TEXT;
  cause TEXT;
BEGIN
  IF NOT reminder THEN
    IF OLD.channel IS DISTINCT FROM 'whatsapp' AND NEW.channel IS DISTINCT FROM 'whatsapp' THEN RETURN NULL; END IF;
    problem := NEW.state IN ('failed','attention') AND NEW.kind <> 'skip';
    message_kind := NEW.kind;
    cause := NEW.reason;
    IF TG_OP = 'UPDATE' AND OLD.revision = NEW.revision AND OLD.state IN ('failed','attention') AND problem THEN
      -- Recovery can put a failed message on hold. Keep a prior review closed.
      UPDATE whatsapp_follow_ups SET reason = cause WHERE booking_id = NEW.booking_id AND kind <> 'reminder' AND reviewed_at IS NULL;
      RETURN NULL;
    END IF;
  ELSE
    IF current_setting('nexcal.restoring_consent', true) = 'on' THEN RETURN NULL; END IF;
    problem := NEW.status = 'FAILED';
    message_kind := 'reminder';
    cause := NEW.failure_reason;
    IF TG_OP = 'UPDATE' AND OLD.status = 'FAILED' AND problem
       AND OLD.failure_reason IS NOT DISTINCT FROM cause AND OLD.scheduled_for = NEW.scheduled_for THEN RETURN NULL; END IF;
  END IF;
  -- Retire superseded open issues. Completed decisions remain in the history.
  DELETE FROM whatsapp_follow_ups WHERE booking_id = COALESCE(NEW.booking_id, OLD.booking_id)
    AND (kind = 'reminder') = reminder AND reviewed_at IS NULL;
  IF problem THEN
    INSERT INTO whatsapp_follow_ups(booking_id, kind, reason) VALUES (NEW.booking_id, message_kind, cause);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER reminder_follow_up AFTER INSERT OR UPDATE OF status, failure_reason, scheduled_for OR DELETE ON booking_reminders
  FOR EACH ROW EXECUTE FUNCTION sync_whatsapp_follow_up();
CREATE TRIGGER message_follow_up AFTER INSERT OR UPDATE OF state, revision, reason OR DELETE ON booking_lifecycle_jobs
  FOR EACH ROW EXECUTE FUNCTION sync_whatsapp_follow_up();

INSERT INTO whatsapp_follow_ups (booking_id, kind, reason)
SELECT booking_id, 'reminder', failure_reason FROM booking_reminders WHERE status = 'FAILED'
UNION ALL
SELECT booking_id, kind, reason FROM booking_lifecycle_jobs
WHERE channel = 'whatsapp' AND state IN ('failed','attention') AND kind <> 'skip';
