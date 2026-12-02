CREATE TYPE "CashierMethod" AS ENUM ('CASH', 'BANK_TRANSFER');

-- Historical cashier receipts have no reliable method. Preserve them as NULL.
ALTER TABLE "payment_receipts" ADD COLUMN "cashier_method" "CashierMethod",
  ADD CONSTRAINT "payment_receipts_cashier_method_source"
  CHECK ("cashier_method" IS NULL OR "source" = 'MANUAL');
