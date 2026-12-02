-- The old PAID flag has no receipt, payment origin or date. Even the absence of a
-- checkout link cannot establish who set the flag.
UPDATE "bookings" SET "payment_status" = 'REVIEW', "legacy_payment_review" = true
WHERE "payment_status" = 'PAID' AND "total_price" > 0;
