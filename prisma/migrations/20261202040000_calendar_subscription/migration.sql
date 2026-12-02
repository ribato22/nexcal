ALTER TABLE "users" ADD COLUMN "calendar_subscription_hash" TEXT;
CREATE UNIQUE INDEX "users_calendar_subscription_hash_key" ON "users"("calendar_subscription_hash");

ALTER TABLE "bookings" ADD COLUMN "calendar_uid" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "bookings_calendar_uid_key" ON "bookings"("calendar_uid");
