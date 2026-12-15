CREATE TABLE "series_changes" (
  "id" TEXT PRIMARY KEY,
  "batch_id" UUID NOT NULL,
  "booking_id" TEXT NOT NULL REFERENCES "bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "actor_id" TEXT NOT NULL,
  "actor_name" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "agreed_at" TIMESTAMPTZ(3) NOT NULL,
  "from_start" TIMESTAMP(3) NOT NULL,
  "from_end" TIMESTAMP(3) NOT NULL,
  "to_start" TIMESTAMP(3),
  "to_end" TIMESTAMP(3),
  "reason" VARCHAR(500),
  CONSTRAINT "series_change_valid" CHECK (
    "from_start" < "from_end" AND (
      ("action" = 'MOVE' AND "to_start" IS NOT NULL AND "to_end" IS NOT NULL
        AND "to_start" < "to_end" AND "from_start" <> "to_start" AND "reason" IS NULL)
      OR ("action" = 'CANCEL' AND "to_start" IS NULL AND "to_end" IS NULL
        AND "reason" IS NOT NULL AND length(trim("reason")) > 0)
    )
  )
);
CREATE UNIQUE INDEX "series_changes_batch_id_booking_id_key" ON "series_changes"("batch_id", "booking_id");
CREATE INDEX "series_changes_booking_id_agreed_at_idx" ON "series_changes"("booking_id", "agreed_at");
