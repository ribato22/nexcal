CREATE TYPE "RefundMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'PAYMENT_GATEWAY');

-- The original receipt does not identify how an earlier refund was paid out.
ALTER TABLE "payment_refunds" ADD COLUMN "method" "RefundMethod";
