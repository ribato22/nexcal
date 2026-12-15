CREATE TYPE "WhatsAppHandlingAction" AS ENUM ('claim', 'release', 'takeover');

-- The existing queue triggers retire superseded incidents. Keep the handling
-- log for that booking without carrying ownership over to the next incident.
CREATE TABLE whatsapp_handling_events (
  id SERIAL PRIMARY KEY,
  follow_up_id UUID REFERENCES whatsapp_follow_ups(id) ON DELETE SET NULL ON UPDATE CASCADE,
  booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind TEXT NOT NULL,
  action "WhatsAppHandlingAction" NOT NULL,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  actor_name TEXT NOT NULL,
  at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ(3),
  CHECK ((action = 'release') = (expires_at IS NULL))
);

CREATE INDEX whatsapp_handling_events_follow_up_id_id_idx ON whatsapp_handling_events(follow_up_id, id);
CREATE INDEX whatsapp_handling_events_booking_id_idx ON whatsapp_handling_events(booking_id);
CREATE INDEX whatsapp_handling_events_actor_id_idx ON whatsapp_handling_events(actor_id);
