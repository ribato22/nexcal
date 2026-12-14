-- The original slot date stays fixed if an individual follow-up is later rescheduled.
ALTER TABLE "bookings"
  ADD COLUMN "desk_created_by_id" TEXT,
  ADD COLUMN "desk_agreed_at" TIMESTAMPTZ(3),
  ADD COLUMN "series_source_id" TEXT,
  ADD COLUMN "series_scheduled_for" DATE,
  ADD CONSTRAINT "bookings_series_source_id_fkey"
    FOREIGN KEY ("series_source_id") REFERENCES "bookings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "bookings_series_source_id_series_scheduled_for_key"
  ON "bookings"("series_source_id", "series_scheduled_for");
