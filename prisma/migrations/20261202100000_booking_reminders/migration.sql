ALTER TABLE organizations ADD COLUMN whatsapp_reminders_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE bookings
  ADD COLUMN whatsapp_reminder_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN whatsapp_reminder_organization_id TEXT;
CREATE INDEX bookings_whatsapp_reminder_organization_id_idx ON bookings(whatsapp_reminder_organization_id);

CREATE TYPE "ReminderStatus" AS ENUM ('SCHEDULED','SENDING','SENT','FAILED','CANCELLED','SKIPPED');
CREATE TABLE booking_reminders (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  status "ReminderStatus" NOT NULL,
  scheduled_for TIMESTAMPTZ(3) NOT NULL,
  next_attempt_at TIMESTAMPTZ(3) NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  claim_id UUID,
  claimed_at TIMESTAMPTZ(3),
  sent_at TIMESTAMPTZ(3),
  last_sent_at TIMESTAMPTZ(3),
  last_sent_for TIMESTAMPTZ(3),
  failure_reason TEXT
);
CREATE INDEX booking_reminders_status_next_attempt_at_idx ON booking_reminders(status, next_attempt_at);

-- Consent belongs to the practice that collected it. Moving a provider does
-- not authorize another practice's WhatsApp session to contact the patient.
CREATE FUNCTION bind_reminder_consent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT NEW.whatsapp_reminder_opt_in THEN
    NEW.whatsapp_reminder_organization_id := NULL;
  ELSIF TG_OP = 'INSERT' OR NOT OLD.whatsapp_reminder_opt_in THEN
    SELECT o.id INTO NEW.whatsapp_reminder_organization_id
    FROM users u JOIN organizations o ON o.id = u.organization_id
    WHERE u.id = NEW.user_id AND o.whatsapp_reminders_enabled
      AND (NEW.whatsapp_reminder_organization_id IS NULL OR NEW.whatsapp_reminder_organization_id = o.id)
      AND NULLIF(btrim(o.multiwa_url),'') IS NOT NULL AND NULLIF(btrim(o.multiwa_api_key),'') IS NOT NULL
      AND NULLIF(btrim(o.multiwa_session_id),'') IS NOT NULL
    FOR SHARE OF o, u;
    NEW.whatsapp_reminder_opt_in := NEW.whatsapp_reminder_organization_id IS NOT NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bind_reminder_consent BEFORE INSERT OR UPDATE OF whatsapp_reminder_opt_in ON bookings
FOR EACH ROW EXECUTE FUNCTION bind_reminder_consent();

CREATE FUNCTION schedule_booking_reminder() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  due_at TIMESTAMPTZ := (NEW.start_time AT TIME ZONE 'UTC') - interval '24 hours';
  previously_sent_at TIMESTAMPTZ;
BEGIN
  IF NOT NEW.whatsapp_reminder_opt_in OR NEW.status <> 'CONFIRMED' THEN
    IF TG_OP = 'UPDATE' THEN
      UPDATE booking_reminders
      -- The gateway may have accepted a claimed send before its worker stopped.
      SET status = CASE WHEN status = 'SENDING' THEN 'FAILED' ELSE 'CANCELLED' END::"ReminderStatus",
          failure_reason = CASE WHEN status = 'SENDING' THEN 'delivery_unknown' END,
          claim_id = NULL, claimed_at = NULL
      WHERE booking_id = NEW.id AND status <> 'SENT'
        AND NOT (status = 'FAILED' AND failure_reason IS NOT DISTINCT FROM 'delivery_unknown');
    END IF;
    RETURN NEW;
  END IF;

  SELECT last_sent_at INTO previously_sent_at FROM booking_reminders
  WHERE booking_id = NEW.id AND last_sent_for = (NEW.start_time AT TIME ZONE 'UTC');
  INSERT INTO booking_reminders(booking_id, status, scheduled_for, next_attempt_at, sent_at, failure_reason)
  VALUES (NEW.id, CASE WHEN previously_sent_at IS NOT NULL THEN 'SENT'
    WHEN due_at >= statement_timestamp() THEN 'SCHEDULED' ELSE 'SKIPPED' END::"ReminderStatus",
    due_at, due_at, previously_sent_at, CASE WHEN previously_sent_at IS NULL AND due_at < statement_timestamp() THEN 'too_late' END)
  ON CONFLICT (booking_id) DO UPDATE SET
    status = EXCLUDED.status, scheduled_for = EXCLUDED.scheduled_for, next_attempt_at = EXCLUDED.next_attempt_at,
    attempts = 0, claim_id = NULL, claimed_at = NULL, sent_at = EXCLUDED.sent_at, failure_reason = EXCLUDED.failure_reason
  WHERE booking_reminders.scheduled_for <> EXCLUDED.scheduled_for OR booking_reminders.status = 'CANCELLED';
  RETURN NEW;
END;
$$;
CREATE TRIGGER schedule_booking_reminder AFTER INSERT OR UPDATE OF status, start_time, whatsapp_reminder_opt_in ON bookings
FOR EACH ROW EXECUTE FUNCTION schedule_booking_reminder();

-- Re-enabling the pilot does not resurrect consent to messages previously cancelled.
CREATE FUNCTION disable_clinic_reminders() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE bookings SET whatsapp_reminder_opt_in = false WHERE whatsapp_reminder_organization_id = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER disable_clinic_reminders AFTER UPDATE OF whatsapp_reminders_enabled, multiwa_url, multiwa_api_key, multiwa_session_id ON organizations
FOR EACH ROW WHEN (OLD.whatsapp_reminders_enabled AND
  (NOT NEW.whatsapp_reminders_enabled OR NULLIF(btrim(NEW.multiwa_url),'') IS NULL OR
   NULLIF(btrim(NEW.multiwa_api_key),'') IS NULL OR NULLIF(btrim(NEW.multiwa_session_id),'') IS NULL))
EXECUTE FUNCTION disable_clinic_reminders();
