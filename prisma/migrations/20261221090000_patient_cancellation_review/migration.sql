-- Cancellation notes are also editable by staff. Do not infer a portal
-- cancellation from an old note or overwrite any historical payment decision.
ALTER TYPE "MidtransReviewReason" ADD VALUE 'PATIENT_CANCELLED';
ALTER TABLE "bookings"
  ADD COLUMN "patient_cancelled_at" TIMESTAMPTZ(3),
  ADD CONSTRAINT "bookings_patient_cancellation" CHECK (
    "patient_cancelled_at" IS NULL OR (
      "status" = 'CANCELLED' AND "payment_expired_at" IS NULL
      AND "cancel_reason" IS NOT DISTINCT FROM 'Dibatalkan oleh pasien melalui portal'
    )
  );
