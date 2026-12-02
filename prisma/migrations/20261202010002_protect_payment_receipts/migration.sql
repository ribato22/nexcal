-- Keep gross cash history when a booking (or its provider) is deleted.
ALTER TABLE "payment_receipts"
    DROP CONSTRAINT "payment_receipts_booking_id_fkey",
    ADD CONSTRAINT "payment_receipts_booking_id_fkey"
        FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
        ON DELETE RESTRICT ON UPDATE CASCADE;
