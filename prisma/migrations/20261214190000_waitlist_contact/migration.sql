CREATE TYPE "WaitlistEventKind" AS ENUM ('CLAIMED', 'TAKEN_OVER', 'WAITING', 'RELEASED', 'DECLINED', 'BOOKED', 'REMOVED');

CREATE TABLE "waitlist_events" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "organization_id" TEXT NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "entry_id" TEXT NOT NULL,
    "actor_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    "kind" "WaitlistEventKind" NOT NULL,
    "start_time" TIMESTAMP(3) NOT NULL,
    "service_name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    CHECK (("expires_at" IS NOT NULL) = ("kind" IN ('CLAIMED', 'TAKEN_OVER', 'WAITING')))
);

CREATE INDEX "waitlist_events_organization_id_created_at_id_idx" ON "waitlist_events"("organization_id", "created_at", "id");
CREATE INDEX "waitlist_events_organization_id_expires_at_idx" ON "waitlist_events"("organization_id", "expires_at");

ALTER TABLE "waitlist_entries" ADD COLUMN "last_event_id" TEXT REFERENCES "waitlist_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "waitlist_entries_last_event_id_key" ON "waitlist_entries"("last_event_id");
