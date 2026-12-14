import { prisma } from "../prisma";
import { MidtransProvider } from "./midtrans";
import { recordMidtransPayment } from "./receipts";

type Check = {
  id: string;
  paymentRefId: string;
  organizationId: string | null;
  amount: number;
  scheduled: boolean;
};

// Claim one issued Snap checkout and persist its next attempt before network I/O.
// A restart cannot lose the retry. SKIP LOCKED lets a cashier or webhook finish first.
// A cashier receipt is deliberately eligible: the late payment may be an overpayment.
export async function reconcileNextMidtransPayment() {
  const [check] = await prisma.$queryRaw<Check[]>`
    WITH due AS (
      SELECT b.id, u.organization_id
      FROM bookings b JOIN users u ON u.id = b.user_id
      WHERE b.midtrans_next_check_at <= CURRENT_TIMESTAMP
      ORDER BY b.midtrans_next_check_at, b.id
      LIMIT 1 FOR UPDATE OF b SKIP LOCKED
    )
    UPDATE bookings b SET midtrans_next_check_at = CASE
      WHEN b.payment_gateway = 'MIDTRANS' AND b.payment_ref_id <> ''
        AND b.payment_due_at > CURRENT_TIMESTAMP - interval '24 hours'
        AND b.total_price > 0 AND b.dp_amount BETWEEN 0 AND b.total_price
        AND b.payment_status IN ('UNPAID', 'FAILED', 'PAID')
        AND NOT b.legacy_payment_review AND b.midtrans_review_reason IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_receipts r WHERE r.booking_id = b.id AND r.source = 'MIDTRANS')
      THEN CURRENT_TIMESTAMP + CASE
        WHEN b.payment_due_at > CURRENT_TIMESTAMP THEN interval '2 minutes'
        WHEN b.payment_due_at > CURRENT_TIMESTAMP - interval '1 hour' THEN interval '10 minutes'
        ELSE interval '1 hour' END
      END
    FROM due WHERE b.id = due.id
    RETURNING b.id, b.payment_ref_id AS "paymentRefId", due.organization_id AS "organizationId",
      COALESCE(NULLIF(b.dp_amount, 0), b.total_price) AS amount,
      b.midtrans_next_check_at IS NOT NULL AS scheduled`;
  if (!check) return false;
  if (!check.scheduled) return true;

  // Only a verified receipt can change the ledger. Pending, missing or
  // inconclusive responses leave expiry and dispute handling to the usual paths.
  const result = await new MidtransProvider(check.organizationId).checkStatus(check.id, check.amount);
  if (result.status === "PAID") {
    await recordMidtransPayment(check.id, result.amount, result.receivedAt, check);
  }
  return true;
}

const runtime = globalThis as typeof globalThis & { nexcalMidtransStarted?: boolean };

export function startMidtransReconciliation() {
  if (runtime.nexcalMidtransStarted) return;
  runtime.nexcalMidtransStarted = true;
  async function tick() {
    try {
      // Bound gateway traffic even when a server has been offline for hours.
      for (let i = 0; i < 10; i++) {
        if (!await reconcileNextMidtransPayment()) break;
      }
    } catch {
      console.error("[Midtrans] Automatic payment check failed. Retrying on the next poll.");
    }
    setTimeout(tick, 30000).unref();
  }
  setTimeout(tick, 5000).unref();
}
