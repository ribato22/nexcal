ALTER TYPE "Role" ADD VALUE 'RECEPTIONIST';
-- Existing changes were all initiated through the patient portal.
ALTER TABLE "bookings" ADD COLUMN "desk_reschedule_count" INTEGER NOT NULL DEFAULT 0;
