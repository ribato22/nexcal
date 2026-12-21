import type { Prisma, CashierMethod } from "@prisma/client";
import { lockBookingForStaff } from "@/lib/booking-authorization";
import { prisma } from "@/lib/prisma";
import {
  cancellationReason, cancelledChargeReason, expiredBeforeCollection, hasCancellableMidtransPayment, hasFullCashierReceipt, hasMidtransCashierPayment,
  matchesHoldCharge, releaseExpiredSlot, wasPaymentExpired, type CancellationPayment,
} from "./deposit-hold";

export class PaymentActionError extends Error {}

type OwnerCheck = { ownerId: string; organizationId: string | null };
type ScheduledCheck = { paymentRefId: string; organizationId: string | null };

// Read the receipts after taking the lock so cashier and webhook see each other's committed work.
async function lockBooking(tx: Prisma.TransactionClient, id: string, actorId: string | null, ownerOrganizationId?: string | null) {
  // Verified gateway notifications remain valid after a practitioner leaves.
  const locked = actorId === null
    ? (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM bookings WHERE id = ${id} FOR UPDATE`).length === 1
    : await lockBookingForStaff(tx, id, actorId, ownerOrganizationId);
  if (!locked) throw new PaymentActionError("Reservasi tidak ditemukan.");
  return tx.booking.findUniqueOrThrow({
    where: { id },
    select: {
      id: true, status: true, paymentStatus: true, totalPrice: true, dpAmount: true,
      paymentGateway: true, legacyPaymentReview: true, midtransReviewReason: true, paymentDueAt: true,
      paymentExpiredAt: true, patientCancelledAt: true, clinicCancelledAt: true, cancelReason: true, paymentRefId: true, user: { select: { organizationId: true } },
      serviceType: { select: { isVirtual: true } },
      receipts: { select: { source: true, amount: true, receivedAt: true, cashierMethod: true } },
    },
  });
}

// Both portal and staff actions read receipts under the payment writer's lock.
// For the opposite order, the callback reads the marker persisted by cancellation.
export function paymentOnCancellation(
  booking: CancellationPayment,
  reason: NonNullable<ReturnType<typeof cancellationReason>>,
) {
  if (booking.paymentStatus === "PAID" && hasFullCashierReceipt(booking)) return { paymentStatus: "REVIEW" } as const;
  const paid = ["PARTIAL", "PAID"].includes(booking.paymentStatus) && !booking.midtransReviewReason;
  const excess = booking.paymentStatus === "REVIEW" && booking.midtransReviewReason === "OVERPAYMENT" &&
    booking.receipts.length === 2 && hasMidtransCashierPayment(booking);
  if (!excess && !(paid && hasCancellableMidtransPayment(booking))) return {};
  return { paymentStatus: "REVIEW", midtransReviewReason: reason } as const;
}

export async function paymentOnPatientCancellation(tx: Prisma.TransactionClient, id: string) {
  return paymentOnCancellation(await lockBooking(tx, id, null), "PATIENT_CANCELLED");
}

export function totalReceived(receipts: { amount: number }[]) {
  return receipts.reduce((total, receipt) => total + receipt.amount, 0);
}

export function paymentAllowsMeeting(booking: {
  paymentStatus: string; totalPrice: number; dpAmount: number; receipts: { amount: number }[];
}) {
  if (booking.paymentStatus === "REVIEW" || booking.paymentStatus === "REFUNDED") return false;
  return booking.totalPrice === 0 || booking.paymentStatus === "PAID" ||
    (booking.paymentStatus === "PARTIAL" && booking.dpAmount > 0 && totalReceived(booking.receipts) >= booking.dpAmount);
}

function balanceStatus(received: number, price: number) {
  if (received > price) return "REVIEW";
  if (received === price) return "PAID";
  return received > 0 ? "PARTIAL" : "UNPAID";
}

type CashierBooking = {
  totalPrice: number; dpAmount: number; paymentGateway: string | null;
  legacyPaymentReview: boolean; status: string; receipts: { source: string; amount: number }[];
};

export function hasFullCashierPayment(booking: CashierBooking) {
  return booking.paymentGateway === "MIDTRANS" && !booking.legacyPaymentReview &&
    booking.totalPrice > 0 && booking.dpAmount >= 0 && booking.dpAmount <= booking.totalPrice &&
    ["PENDING", "CONFIRMED", "COMPLETED"].includes(booking.status) &&
    booking.receipts.some(row => row.source === "MANUAL" && row.amount === booking.totalPrice);
}

// The booking is locked. A verified webhook or owner lookup takes precedence
// over a running recovery. Preserve the outcomes of all completed attempts.
async function resolveRecovery(tx: Prisma.TransactionClient, bookingId: string) {
  await tx.$executeRaw`UPDATE midtrans_recovery_checks
    SET needs_review = false, finished_at = COALESCE(finished_at, CURRENT_TIMESTAMP),
        outcome = CASE WHEN outcome = 'CHECKING' THEN 'SUPERSEDED' ELSE outcome END
    WHERE booking_id = ${bookingId} AND (needs_review OR outcome = 'CHECKING')`;
}

export function recordMidtransPayment(bookingId: string, amount: number, providerTime: Date | null, check?: OwnerCheck | ScheduledCheck) {
  return prisma.$transaction(tx => postMidtransPayment(tx, bookingId, amount, providerTime, check));
}

export async function postMidtransPayment(tx: Prisma.TransactionClient, bookingId: string, amount: number,
  providerTime: Date | null, check?: OwnerCheck | ScheduledCheck) {
  const owner = check && "ownerId" in check ? check : undefined;
  const booking = await lockBooking(tx, bookingId, owner?.ownerId ?? null, owner?.organizationId);
  const cancellationMarker = cancellationReason(booking);
  const awaitingDeposit = cancellationMarker && booking.receipts.length === 1 && hasMidtransCashierPayment(booking) &&
    ((booking.paymentStatus === "REVIEW" && booking.midtransReviewReason === cancellationMarker) ||
      (booking.paymentStatus === "REFUNDED" && booking.midtransReviewReason === null));
  // Network I/O happens before this lock. Discard a stale worker response
  // if the merchant, checkout or review state changed during the lookup.
  if (check && "paymentRefId" in check && (booking.user.organizationId !== check.organizationId ||
      booking.paymentRefId !== check.paymentRefId || booking.legacyPaymentReview ||
      (!awaitingDeposit && (booking.midtransReviewReason ||
        !["UNPAID", "FAILED", "PAID"].includes(booking.paymentStatus))))) return { confirmed: false };
  if (booking.paymentGateway !== "MIDTRANS" || !Number.isSafeInteger(amount) || amount <= 0 ||
      amount !== (booking.dpAmount || booking.totalPrice) || (providerTime !== null && !Number.isFinite(+providerTime))) {
    throw new Error("Pembayaran tidak sesuai dengan tagihan Midtrans.");
  }
  const online = booking.receipts.find(r => r.source === "MIDTRANS");
  if (online) {
    if (online.receivedAt === null && providerTime) {
      await tx.paymentReceipt.update({
        where: { bookingId_source: { bookingId, source: "MIDTRANS" } }, data: { receivedAt: providerTime },
      });
    }
    // Older installations did not save why a payment was under review. Only
    // an explicit owner status lookup can identify such a settled payment.
    if (owner && booking.paymentStatus === "REVIEW" && booking.midtransReviewReason === null && online.amount === amount) {
      if (booking.receipts.length === 2 && hasFullCashierPayment(booking)) {
        await tx.booking.update({ where: { id: bookingId }, data: { midtransReviewReason: "OVERPAYMENT" } });
      } else if (cancelledChargeReason(booking) === "EXPIRED_DEPOSIT") {
        await tx.booking.update({ where: { id: bookingId }, data: { midtransReviewReason: "EXPIRED_DEPOSIT" } });
      }
    }
    return { confirmed: false };
  }
  await resolveRecovery(tx, bookingId);
  const historic = booking.legacyPaymentReview || booking.receipts.some(r => r.source === "LEGACY");
  const receivedAt = providerTime ?? (historic ? null : new Date());
  await tx.paymentReceipt.create({ data: { bookingId, amount, receivedAt, source: "MIDTRANS" } });

  const received = totalReceived(booking.receipts) + amount;
  const legacyPaymentReview = booking.legacyPaymentReview && received < booking.totalPrice;
  // Confirming an old DP establishes only the online portion of the historical balance.
  const expired = expiredBeforeCollection(booking);
  const firstPayment = matchesHoldCharge(booking, amount) && !booking.receipts.length && !booking.midtransReviewReason;
  const cancellation = (firstPayment || awaitingDeposit) && cancellationMarker;
  const expiredDeposit = firstPayment &&
    (expired || (wasPaymentExpired(booking) && (booking.paymentExpiredAt !== null || Boolean(owner))));
  const unresolved = expired || booking.status === "CANCELLED" || booking.paymentStatus === "REFUNDED" ||
    (booking.paymentStatus === "REVIEW" && !booking.legacyPaymentReview) || legacyPaymentReview;
  const paymentStatus = unresolved ? "REVIEW" : balanceStatus(received, booking.totalPrice);
  const paidTwice = booking.paymentStatus === "PAID" && booking.receipts.length === 1 && hasFullCashierPayment(booking);
  const canConfirm = booking.status === "PENDING" && (paymentStatus === "PAID" || paymentStatus === "PARTIAL");
  const confirmed = canConfirm && !booking.serviceType.isVirtual;
  await tx.booking.update({
    where: { id: bookingId },
    data: {
      paymentStatus, legacyPaymentReview, midtransNextCheckAt: null, confirmationRequested: canConfirm && booking.serviceType.isVirtual,
      ...(paidTwice && { midtransReviewReason: "OVERPAYMENT" }),
      ...(expiredDeposit && { midtransReviewReason: "EXPIRED_DEPOSIT" }),
      ...(cancellation && { midtransReviewReason: cancellation }),
      ...(canConfirm && { meetingUrl: null }),
      ...(expired && releaseExpiredSlot()),
      ...(confirmed && { status: "CONFIRMED" }),
    },
  });
  return { confirmed };
}

export function applyMidtransStatus(bookingId: string, event: "PENDING" | "FAILED" | "EXPIRED" | "REVIEW" | "REFUND_NOTICE" | "DENIED_OR_CANCELLED", owner?: OwnerCheck) {
  if (event === "PENDING") return Promise.resolve();
  return prisma.$transaction(async tx => {
    const booking = await lockBooking(tx, bookingId, owner?.ownerId ?? null, owner?.organizationId);
    if (booking.paymentGateway !== "MIDTRANS") return;
    await resolveRecovery(tx, bookingId);
    // A verified terminal status supersedes outstanding outage retries, but
    // leave the regular 24-hour schedule alone for non-recovery checkouts.
    await tx.$executeRaw`UPDATE bookings SET midtrans_next_check_at = NULL
      WHERE id = ${bookingId} AND midtrans_next_check_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM midtrans_recovery_checks WHERE booking_id = ${bookingId})`;
    // Refund notifications never post a refund. Keep the manual review and its
    // audit trail intact, but still escalate a distinct reversal or dispute.
    const hasOnlineReceipt = booking.receipts.some(r => r.source === "MIDTRANS");
    // A cashier refund cannot explain a gateway notice for a DP we have never recorded.
    const unseenRefund = event === "REFUND_NOTICE" && !hasOnlineReceipt && hasMidtransCashierPayment(booking);
    if (booking.paymentStatus === "REFUNDED" && event !== "REVIEW" && event !== "DENIED_OR_CANCELLED" && !unseenRefund) return;
    const cancellation = cancelledChargeReason(booking);
    if (event === "REFUND_NOTICE" && cancellation && hasOnlineReceipt) {
      if (owner && cancellation === "EXPIRED_DEPOSIT" && booking.midtransReviewReason === null) {
        await tx.booking.update({ where: { id: bookingId }, data: { midtransReviewReason: "EXPIRED_DEPOSIT" } });
      }
      return;
    }
    if (event === "EXPIRED" && booking.status === "PENDING" && !booking.receipts.length &&
        ["UNPAID", "FAILED"].includes(booking.paymentStatus)) {
      await tx.booking.update({ where: { id: bookingId }, data: { ...releaseExpiredSlot(), paymentStatus: "FAILED" } });
      return;
    }
    if (event === "REVIEW" || event === "REFUND_NOTICE" || (event === "DENIED_OR_CANCELLED" && hasOnlineReceipt)) {
      await tx.booking.update({ where: { id: bookingId }, data: {
        paymentStatus: "REVIEW", midtransReviewReason: "GATEWAY", legacyPaymentReview: false, confirmationRequested: false,
        // REVIEW is no longer eligible for the expiry sweep. Release an already expired hold in this write.
        ...(expiredBeforeCollection(booking) && releaseExpiredSlot()),
      } });
    } else if (!booking.receipts.length && booking.paymentStatus === "UNPAID") {
      await tx.booking.update({ where: { id: bookingId }, data: { paymentStatus: "FAILED" } });
    }
  });
}

function checkDisplayedAmount(actual: number, displayed: number) {
  if (displayed !== actual) throw new PaymentActionError("Saldo telah berubah. Periksa nominal terbaru sebelum mencatat pembayaran.");
}

export async function recordCashBalance(bookingId: string, actorId: string, displayedBalance: number, method: CashierMethod) {
  if (method !== "CASH" && method !== "BANK_TRANSFER") throw new PaymentActionError("Pilih metode pelunasan kasir.");
  return prisma.$transaction(async tx => {
    const booking = await lockBooking(tx, bookingId, actorId);
    if (expiredBeforeCollection(booking)) throw new PaymentActionError("Batas waktu pembayaran sudah berakhir. Periksa reservasi sebelum menerima uang.");
    const posted = booking.receipts.find(r => r.source === "MANUAL");
    if (booking.paymentStatus === "PAID" && posted && posted.amount === displayedBalance) {
      if (posted.cashierMethod !== method) throw new PaymentActionError("Pelunasan sudah tercatat dengan metode berbeda. Periksa laporan penerimaan.");
      return;
    }
    if (["REFUNDED", "REVIEW"].includes(booking.paymentStatus) || ["CANCELLED", "NO_SHOW"].includes(booking.status)) {
      throw new PaymentActionError("Reservasi ini tidak dapat ditagih melalui kasir.");
    }
    const amount = booking.totalPrice - totalReceived(booking.receipts);
    checkDisplayedAmount(amount, displayedBalance);
    if (amount <= 0) throw new PaymentActionError("Tidak ada sisa pembayaran.");
    await tx.paymentReceipt.create({ data: { bookingId, amount, source: "MANUAL", cashierMethod: method, receivedAt: new Date() } });
    await tx.booking.update({ where: { id: bookingId }, data: { paymentStatus: "PAID" } });
  });
}

export type LegacyDecision = "RECORDED_ONLY" | "CASH_SETTLED";

export function reconcileLegacyPayment(bookingId: string, actorId: string, decision: LegacyDecision, displayedReceived: number) {
  return prisma.$transaction(async tx => {
    const booking = await lockBooking(tx, bookingId, actorId);
    if (booking.paymentStatus !== "REVIEW" || !booking.legacyPaymentReview) {
      throw new PaymentActionError("Reservasi ini tidak menunggu verifikasi pembayaran lama.");
    }
    if (decision !== "RECORDED_ONLY" && decision !== "CASH_SETTLED") throw new PaymentActionError("Pilihan tidak valid.");
    let received = totalReceived(booking.receipts);
    checkDisplayedAmount(received, displayedReceived);
    if (decision === "CASH_SETTLED" && received < booking.totalPrice) {
      await tx.paymentReceipt.create({ data: {
        bookingId, amount: booking.totalPrice - received, source: "LEGACY", receivedAt: null,
      } });
      received = booking.totalPrice;
    }
    await tx.booking.update({ where: { id: bookingId }, data: {
      paymentStatus: balanceStatus(received, booking.totalPrice), legacyPaymentReview: false, paymentUrl: null,
    } });
  });
}
