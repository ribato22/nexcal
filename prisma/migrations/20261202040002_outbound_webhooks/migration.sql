CREATE TABLE outbound_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE ON UPDATE CASCADE,
    url TEXT NOT NULL,
    secret TEXT NOT NULL
);
CREATE UNIQUE INDEX outbound_webhooks_organization_id_key ON outbound_webhooks(organization_id);

CREATE TABLE webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sequence BIGSERIAL NOT NULL,
    endpoint_id UUID NOT NULL REFERENCES outbound_webhooks(id) ON DELETE CASCADE ON UPDATE CASCADE,
    event_type TEXT NOT NULL,
    booking_id TEXT,
    booking JSONB,
    occurred_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'delivered', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX webhook_deliveries_sequence_key ON webhook_deliveries(sequence);
CREATE INDEX webhook_deliveries_state_next_attempt_at_idx ON webhook_deliveries(state, next_attempt_at);
CREATE INDEX webhook_deliveries_endpoint_id_booking_id_sequence_idx ON webhook_deliveries(endpoint_id, booking_id, sequence);

-- Enqueue with the booking mutation, regardless of which application path performed it.
-- Endpoint rotation takes a conflicting lock, so a retired endpoint never receives new jobs.
CREATE FUNCTION enqueue_booking_webhook() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    event_name TEXT;
    destination UUID;
BEGIN
    IF TG_OP = 'INSERT' THEN
        event_name := 'booking.created';
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
        event_name := 'booking.' || lower(NEW.status::text);
    ELSIF (NEW.start_time, NEW.end_time) IS DISTINCT FROM (OLD.start_time, OLD.end_time) THEN
        event_name := 'booking.rescheduled';
    ELSE
        RETURN NEW;
    END IF;

    SELECT e.id INTO destination
      FROM users u JOIN outbound_webhooks e ON e.organization_id = u.organization_id
     WHERE u.id = NEW.user_id FOR KEY SHARE OF e;
    IF FOUND THEN
        INSERT INTO webhook_deliveries(endpoint_id, event_type, booking_id, booking)
        VALUES (destination, event_name, NEW.id, jsonb_build_object(
            'id', NEW.id, 'status', NEW.status,
            'startAt', to_char(NEW.start_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'endAt', to_char(NEW.end_time, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ));
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER bookings_webhook_outbox
AFTER INSERT OR UPDATE OF status, start_time, end_time ON bookings
FOR EACH ROW EXECUTE FUNCTION enqueue_booking_webhook();
