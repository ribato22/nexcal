-- Historical notes are free text. Leave old cancellations unclassified.
ALTER TYPE "MidtransReviewReason" ADD VALUE 'CLINIC_CANCELLED';
ALTER TABLE "bookings"
  ADD COLUMN "clinic_cancelled_at" TIMESTAMPTZ(3),
  ADD COLUMN "clinic_cancelled_by_id" TEXT,
  ADD COLUMN "clinic_cancelled_by_name" TEXT,
  ADD COLUMN "clinic_cancelled_by_role" "Role",
  ADD CONSTRAINT "bookings_clinic_cancellation" CHECK (
    CASE WHEN "clinic_cancelled_at" IS NULL THEN
      "clinic_cancelled_by_id" IS NULL AND "clinic_cancelled_by_name" IS NULL
      AND "clinic_cancelled_by_role" IS NULL
    ELSE
      "status" = 'CANCELLED' AND "patient_cancelled_at" IS NULL AND "payment_expired_at" IS NULL
      AND NULLIF(btrim("clinic_cancelled_by_id"), '') IS NOT NULL
      AND NULLIF(btrim("clinic_cancelled_by_name"), '') IS NOT NULL
      AND "clinic_cancelled_by_role" IS NOT NULL AND "clinic_cancelled_by_role" IN ('STAFF', 'OWNER')
    END
  );
