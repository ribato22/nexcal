import { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { inconclusiveOutcomes } from "./deposit-hold";
import { MidtransProvider } from "./midtrans";
import { postMidtransPayment, recordMidtransPayment } from "./receipts";

type DueCheck = {
  id: string;
  paymentRefId: string;
  organizationId: string | null;
  amount: number;
  eligible: boolean;
  deadline: Date;
  scheduledFor: Date;
  missed: boolean;
  nextRegularCheck: Date | null;
};

type Lookup = Awaited<ReturnType<MidtransProvider["checkStatus"]>>;
const maxAttempts = 3;

// A cashier receipt is deliberately eligible: the late payment may be an overpayment.
const eligible = Prisma.sql`b.payment_gateway = 'MIDTRANS' AND b.payment_ref_id <> ''
  AND b.payment_due_at IS NOT NULL AND b.total_price > 0 AND b.dp_amount BETWEEN 0 AND b.total_price
  AND NOT b.legacy_payment_review
  AND ((b.payment_status IN ('UNPAID', 'FAILED', 'PAID') AND b.midtrans_review_reason IS NULL)
    OR (b.status = 'CANCELLED' AND b.payment_expired_at IS NULL
      AND b.dp_amount > 0 AND b.dp_amount < b.total_price
      AND (b.patient_cancelled_at IS NOT NULL OR b.clinic_cancelled_at IS NOT NULL)
      AND ((b.payment_status = 'REVIEW' AND
            ((b.midtrans_review_reason = 'PATIENT_CANCELLED' AND b.patient_cancelled_at IS NOT NULL) OR
             (b.midtrans_review_reason = 'CLINIC_CANCELLED' AND b.clinic_cancelled_at IS NOT NULL)))
        OR (b.payment_status = 'REFUNDED' AND b.midtrans_review_reason IS NULL))
      AND EXISTS (SELECT 1 FROM payment_receipts r WHERE r.booking_id = b.id AND r.source = 'MANUAL'
        AND r.received_at IS NOT NULL AND r.cashier_method IN ('CASH', 'BANK_TRANSFER') AND r.amount = b.total_price)))
  AND NOT EXISTS (SELECT 1 FROM payment_receipts r WHERE r.booking_id = b.id AND r.source IN ('MIDTRANS', 'LEGACY'))`;

// Scheduling alone must not change the booking revision used by open tabs.
async function schedule(tx: Prisma.TransactionClient, id: string, next: Date | null) {
  await tx.$executeRaw`UPDATE bookings SET midtrans_next_check_at = ${next} WHERE id = ${id}`;
}

// Read after acquiring the booking lock, so even a decision committed while
// the last lookup was in flight is visible. Never suppress an actual payment.
async function alreadyReviewed(tx: Prisma.TransactionClient, check: DueCheck) {
  if (!check.organizationId) return false;
  const decision = await tx.depositRequestDecision.findFirst({
    where: {
      bookingId: check.id, deadline: check.deadline,
      request: { organizationId: check.organizationId, booking: {
        receipts: { none: {} },
        midtransRecoveryChecks: { every: { outcome: { in: [...inconclusiveOutcomes, "CHECKING"] } } },
      } },
    },
    select: { bookingId: true },
  });
  return !!decision;
}

// Reserve the next retry before releasing the booking lock for network I/O.
// Only missed polls within the original window qualify, never a normal
// end-of-window cleanup, a completed payment or an unscheduled old order.
async function claim(tx: Prisma.TransactionClient) {
  const [check] = await tx.$queryRaw<DueCheck[]>`
    SELECT b.id, b.payment_ref_id AS "paymentRefId", u.organization_id AS "organizationId",
      COALESCE(NULLIF(b.dp_amount, 0), b.total_price) AS amount, (${eligible}) IS TRUE AS eligible,
      b.payment_due_at AS deadline, b.midtrans_next_check_at AS "scheduledFor",
      b.midtrans_next_check_at < b.payment_due_at + interval '24 hours' AS missed,
      CASE WHEN b.payment_due_at > CURRENT_TIMESTAMP - interval '24 hours' THEN
        CURRENT_TIMESTAMP + CASE
          WHEN b.payment_due_at > CURRENT_TIMESTAMP THEN interval '2 minutes'
          WHEN b.payment_due_at > CURRENT_TIMESTAMP - interval '1 hour' THEN interval '10 minutes'
          ELSE interval '1 hour' END
      END AS "nextRegularCheck"
    FROM bookings b JOIN users u ON u.id = b.user_id
    WHERE b.midtrans_next_check_at <= CURRENT_TIMESTAMP
    ORDER BY b.midtrans_next_check_at, b.id
    LIMIT 1 FOR UPDATE OF b SKIP LOCKED`;
  if (!check) return null;
  if (check.eligible && check.nextRegularCheck) {
    await schedule(tx, check.id, check.nextRegularCheck);
    return { check, attempt: 0 };
  }
  const previous = await tx.midtransRecoveryCheck.findFirst({
    where: { bookingId: check.id }, orderBy: { attempt: "desc" },
  });
  if (previous?.outcome === "CHECKING") {
    // A crash left the last lookup unfinished. Count it against the retry budget.
    const needsReview = check.eligible && previous.attempt === maxAttempts && !await alreadyReviewed(tx, check);
    await tx.midtransRecoveryCheck.update({
      where: { bookingId_attempt: { bookingId: check.id, attempt: previous.attempt } },
      data: { outcome: "INTERRUPTED", finishedAt: new Date(), needsReview },
    });
  }
  const attempt = (previous?.attempt ?? 0) + 1;
  if (!check.eligible || (previous ? previous.outcome === "SUPERSEDED" : !check.missed) || attempt > maxAttempts) {
    await schedule(tx, check.id, null);
    return "skipped" as const;
  }
  const { startedAt } = await tx.midtransRecoveryCheck.create({
    data: { bookingId: check.id, attempt, scheduledFor: check.scheduledFor },
  });
  // The final lease only wakes the worker to flag a crash, never for a fourth request.
  await schedule(tx, check.id, new Date(+startedAt + (attempt === 2 ? 15 : 5) * 60000));
  return { check, attempt };
}

async function finishRecovery(tx: Prisma.TransactionClient, check: DueCheck, attempt: number, result: Lookup) {
  const [current] = await tx.$queryRaw<{ matches: boolean }[]>`
    SELECT (${eligible} AND b.midtrans_next_check_at IS NOT NULL
      AND b.payment_ref_id = ${check.paymentRefId} AND u.organization_id IS NOT DISTINCT FROM ${check.organizationId}
      AND COALESCE(NULLIF(b.dp_amount, 0), b.total_price) = ${check.amount}
      AND b.payment_due_at = ${check.deadline} AND b.payment_due_at <= CURRENT_TIMESTAMP - interval '24 hours') IS TRUE AS matches
    FROM bookings b JOIN users u ON u.id = b.user_id WHERE b.id = ${check.id} FOR UPDATE OF b`;
  if (!current) return;
  const uncertain = ["UNAVAILABLE", "NOT_FOUND", "PENDING", "IGNORED", "REJECTED"].includes(result.status);
  const retry = uncertain && attempt < maxAttempts;
  const needsReview = current.matches && !retry && (uncertain || result.status === "REVIEW" || result.status === "REFUND_NOTICE") &&
    !(inconclusiveOutcomes.includes(result.status) && await alreadyReviewed(tx, check));
  const updated = await tx.midtransRecoveryCheck.updateMany({
    where: { bookingId: check.id, attempt, outcome: "CHECKING" },
    data: { outcome: current.matches ? result.status : "SUPERSEDED", finishedAt: new Date(), needsReview },
  });
  // A newer attempt, webhook, owner or changed order wins. Never change its schedule.
  if (!updated.count || !current.matches || retry) return;
  if (result.status === "PAID") {
    await postMidtransPayment(tx, check.id, result.amount, result.receivedAt, check);
  } else {
    await schedule(tx, check.id, null);
  }
}

export async function reconcileNextMidtransPayment() {
  const job = await prisma.$transaction(claim);
  if (!job) return false;
  if (job === "skipped") return true;

  const { check, attempt } = job;
  const result = await new MidtransProvider(check.organizationId).checkStatus(check.id, check.amount);
  if (attempt) {
    await prisma.$transaction(tx => finishRecovery(tx, check, attempt, result));
  } else if (result.status === "PAID") {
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
