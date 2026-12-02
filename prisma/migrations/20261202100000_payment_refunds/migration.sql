CREATE TABLE "payment_refunds" (
    "id" UUID NOT NULL,
    "receipt_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL CHECK ("amount" > 0),
    "reason" VARCHAR(500) NOT NULL CHECK (length(trim("reason")) > 0),
    "refunded_at" TIMESTAMPTZ(3) NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by_id" TEXT,
    "recorded_by_name" TEXT NOT NULL,
    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_refunds_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "payment_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payment_refunds_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "payment_refunds_receipt_id_idx" ON "payment_refunds"("receipt_id");
CREATE INDEX "payment_refunds_refunded_at_idx" ON "payment_refunds"("refunded_at");
