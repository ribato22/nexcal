import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { authorizedBookingUsers, lockBookingForStaff } from "@/lib/booking-authorization";
import { prisma } from "@/lib/prisma";
import { cancellationReason, cancelledChargeReason, expiredRequestState, hasFullCashierReceipt, hasMidtransCashierPayment, inconclusiveOutcomes, type DepositReviewBooking } from "./deposit-hold";
import { hasFullCashierPayment, PaymentActionError, postMidtransPayment, totalReceived } from "./receipts";
import { ownerMidtransBookingFilter } from "./booking-checkout";
import { MidtransProvider } from "./midtrans";

const reviewInput = z.object({
  bookingId: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(500),
});

export const reviewReceipts = {
  select: { source: true, amount: true, receivedAt: true, cashierMethod: true, refunds: { select: { amount: true } } },
};

type ReviewBooking = Parameters<typeof hasFullCashierPayment>[0] & {
  paymentStatus: string;
  midtransReviewReason: string | null;
};

export function canCloseOverpayment(booking: ReviewBooking, refunded: number) {
  return booking.paymentStatus === "REVIEW" && booking.midtransReviewReason === "OVERPAYMENT" &&
    hasFullCashierPayment(booking) && booking.receipts.length === 2 &&
    booking.receipts.some(row => row.source === "MIDTRANS" && row.amount === refunded) &&
    refunded === (booking.dpAmount || booking.totalPrice);
}

type ReturnedPayment = Omit<DepositReviewBooking, "receipts"> & {
  receipts: Prisma.PaymentReceiptGetPayload<typeof reviewReceipts>[];
};

export function expiredDepositState(booking: ReturnedPayment) {
  const cashier = booking.paymentStatus === "REVIEW" && cancellationReason(booking) && hasFullCashierReceipt(booking);
  const reason = cancelledChargeReason(booking);
  if (!cashier && !reason) return null;
  // A zero net total cannot compensate for a refund charged to the wrong receipt.
  const balances = booking.receipts.map(r => r.amount - totalReceived(r.refunds));
  if (balances.some(balance => balance < 0)) return null;
  if (reason === "EXPIRED_DEPOSIT" && booking.midtransReviewReason === null) return "CHECK";
  if (booking.midtransReviewReason !== reason || booking.receipts.some(r => !r.receivedAt)) return null;
  return balances.every(balance => balance === 0) ? "READY" : "REFUND";
}

export function closeOverpayment(bookingId: string, actorId: string, note: string) {
  return closeReview("OVERPAYMENT", bookingId, actorId, note);
}

export function closeExpiredDeposit(bookingId: string, actorId: string, note: string, displayedGross?: number) {
  return closeReview("EXPIRED_DEPOSIT", bookingId, actorId, note, displayedGross);
}

export const recoveryHistory = {
  orderBy: { attempt: "asc" },
  select: {
    attempt: true, scheduledFor: true, startedAt: true, finishedAt: true, outcome: true, needsReview: true,
    reviewedAt: true, reviewedByName: true, reviewNote: true,
  },
} as const;

const recoveryVisit = {
  status: true, paymentGateway: true, paymentStatus: true, paymentDueAt: true, paymentExpiredAt: true, patientCancelledAt: true, clinicCancelledAt: true,
  cancelReason: true, legacyPaymentReview: true, dpAmount: true, totalPrice: true, midtransReviewReason: true,
  midtransNextCheckAt: true, paymentRefId: true, user: { select: { organizationId: true } },
  receipts: reviewReceipts, cashierCancellationReview: { select: { reviewedAt: true } },
  depositReviewRequest: { select: { organizationId: true } },
  midtransRecoveryChecks: recoveryHistory,
} as const;

// Only standalone recovery needs three attempts. A missing order is
// never enough to dismiss a pending payment, disputed charge or active retry.
export function recoveryDeadline(visit: DepositReviewBooking & {
  midtransNextCheckAt: Date | null; cashierCancellationReview?: { reviewedAt: Date } | null;
  midtransRecoveryChecks: { attempt: number; outcome: string; finishedAt: Date | null; needsReview: boolean }[];
}, now: Date) {
  const [first, second, last] = visit.midtransRecoveryChecks;
  // The cashier decision covers only the returned cash. An independent missed
  // order still needs a fresh provider check and a separate owner decision.
  const returnedCashier = visit.cashierCancellationReview && visit.paymentStatus === "REFUNDED" &&
    !visit.midtransReviewReason && cancellationReason(visit) && visit.receipts.length === 1 &&
    hasMidtransCashierPayment(visit);
  if (!visit.paymentRefId || visit.midtransNextCheckAt || !visit.paymentDueAt ||
      +visit.paymentDueAt > +now - 24 * 3600000 ||
      (!returnedCashier && expiredRequestState(visit, visit.receipts.length, now) !== "expired") ||
      last?.attempt !== 3 || !last.finishedAt || !last.needsReview || last.outcome !== "NOT_FOUND") return;
  if ([first, second].some((c, i) => c.attempt !== i + 1 || !c.finishedAt || c.needsReview ||
      !inconclusiveOutcomes.includes(c.outcome))) return;
  return visit.paymentDueAt;
}

export function closeMidtransRecovery(bookingId: string, actorId: string, note: string, deadline: string) {
  return closeWithoutReceipt("recovery", bookingId, actorId, note, deadline);
}

export function closeUnpaidDeposit(bookingId: string, actorId: string, note: string, deadline: string) {
  return closeWithoutReceipt("desk", bookingId, actorId, note, deadline);
}

// A pre-2.36.1 worker could flag the third miss after the owner closed a desk
// request. Repair just that flag on a fresh order-level NOT_FOUND, never by DANA ID.
export async function clearReopenedDeskCheck(bookingId: string, actorId: string, visit: {
  user: { organizationId: string | null }; paymentDueAt: Date | null; paymentRefId: string | null;
  totalPrice: number; dpAmount: number;
}) {
  const { organizationId } = visit.user;
  const { paymentDueAt, paymentRefId } = visit;
  if (!organizationId || !paymentRefId || !paymentDueAt || paymentDueAt > new Date()) return false;
  return prisma.$transaction(async tx => {
    if (!await lockBookingForStaff(tx, bookingId, actorId, organizationId)) return false;
    const current = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: recoveryVisit });
    if (current.paymentRefId !== paymentRefId || current.dpAmount !== visit.dpAmount || current.totalPrice !== visit.totalPrice ||
        current.paymentDueAt?.getTime() !== +paymentDueAt || !reviewDeadline("desk", current) || current.midtransNextCheckAt ||
        current.midtransRecoveryChecks.length !== 3 ||
        !current.midtransRecoveryChecks.every(c => c.finishedAt && inconclusiveOutcomes.includes(c.outcome))) return false;
    const decision = await tx.depositRequestDecision.findUnique({
      where: { bookingId_deadline: { bookingId, deadline: paymentDueAt } }, select: { reviewedAt: true },
    });
    if (!decision) return false;
    const updated = await tx.midtransRecoveryCheck.updateMany({
      where: { bookingId, attempt: 3, needsReview: true, reviewedAt: null, finishedAt: { gte: decision.reviewedAt } },
      data: { needsReview: false },
    });
    return updated.count === 1;
  });
}

export class DepositReceivedError extends PaymentActionError {}

type Visit = Prisma.BookingGetPayload<{ select: typeof recoveryVisit }>;

function reviewDeadline(kind: "desk" | "recovery", visit: Visit) {
  const now = new Date();
  const request = visit.depositReviewRequest;
  if (kind === "recovery") return !request || visit.cashierCancellationReview ? recoveryDeadline(visit, now) : undefined;
  if (!request || request.organizationId !== visit.user.organizationId ||
      expiredRequestState(visit, visit.receipts.length, now) !== "expired") return;
  return visit.paymentDueAt ?? visit.paymentExpiredAt;
}

async function closeWithoutReceipt(kind: "desk" | "recovery", bookingId: string, actorId: string, note: string, deadline: string) {
  const input = reviewInput.safeParse({ bookingId, note });
  if (!input.success) throw new PaymentActionError("Isi catatan pemeriksaan sepanjang 1–500 karakter.");
  const changed = "Status pemeriksaan berubah. Muat ulang detail reservasi.";
  const visit = await prisma.booking.findFirst({
    where: ownerMidtransBookingFilter(bookingId, actorId), select: recoveryVisit,
  });
  if (!visit || !deadline || reviewDeadline(kind, visit)?.toISOString() !== deadline) {
    throw new PaymentActionError(changed);
  }

  // A desk request may predate a successful checkout. For issued orders, always
  // consult the provider before closing, outside the booking transaction.
  const { organizationId } = visit.user;
  const result = visit.paymentRefId
    ? await new MidtransProvider(organizationId).checkStatus(bookingId, visit.dpAmount || visit.totalPrice) : null;
  const unresolved = "Kasus tetap terbuka. Cek status Midtrans dan cocokkan transaksi sebelum menutup.";
  if (result && result.status !== "NOT_FOUND" && result.status !== "PAID" &&
      !(kind === "desk" && ["EXPIRED", "FAILED", "DENIED_OR_CANCELLED"].includes(result.status))) {
    throw new PaymentActionError(unresolved);
  }

  await prisma.$transaction(async tx => {
    if (!await lockBookingForStaff(tx, bookingId, actorId, organizationId)) throw new PaymentActionError(changed);
    const current = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: recoveryVisit });
    if (current.paymentGateway !== "MIDTRANS" || current.paymentDueAt?.getTime() !== visit.paymentDueAt?.getTime() ||
        (current.paymentDueAt ?? current.paymentExpiredAt)?.toISOString() !== deadline ||
        current.paymentRefId !== visit.paymentRefId || current.dpAmount !== visit.dpAmount ||
        current.totalPrice !== visit.totalPrice) throw new PaymentActionError(changed);

    // A concurrent decision or a newly finished retry must never suppress a
    // verified payment for the same order. Let the receipt ledger deduplicate.
    if (result?.status === "PAID") {
      await postMidtransPayment(tx, bookingId, result.amount, result.receivedAt, { ownerId: actorId, organizationId });
      return;
    }
    const due = reviewDeadline(kind, current);
    if (!due || due.toISOString() !== deadline || current.receipts.length !== visit.receipts.length) throw new PaymentActionError(changed);
    const owner = await tx.user.findUniqueOrThrow({ where: { id: actorId }, select: { name: true } });
    if (kind === "recovery") {
      if (current.midtransRecoveryChecks[2].finishedAt?.getTime() !== visit.midtransRecoveryChecks[2].finishedAt?.getTime()) {
        throw new PaymentActionError(changed);
      }
      await tx.midtransRecoveryCheck.update({
        where: { bookingId_attempt: { bookingId, attempt: 3 } },
        data: { needsReview: false, reviewDeadline: due, reviewedAt: new Date(),
          reviewedById: actorId, reviewedByName: owner.name, reviewNote: input.data.note },
      });
      return;
    }

    const key = { bookingId, deadline: due };
    const previous = await tx.depositRequestDecision.findUnique({ where: { bookingId_deadline: key } });
    if (previous) {
      if (previous.reviewedById === actorId && previous.note === input.data.note) return;
      throw new PaymentActionError("Permintaan ini sudah ditutup. Periksa riwayat pemeriksaan.");
    }
    if (current.midtransRecoveryChecks.some(check =>
      !inconclusiveOutcomes.includes(check.outcome) && !["CHECKING", "EXPIRED", "FAILED", "DENIED_OR_CANCELLED"].includes(check.outcome))) {
      throw new PaymentActionError(unresolved);
    }
    await tx.depositRequestDecision.create({ data: {
      ...key, reviewedById: actorId, reviewedByName: owner.name, note: input.data.note,
    } });
    await tx.midtransRecoveryCheck.updateMany({
      where: { bookingId, needsReview: true, outcome: { in: inconclusiveOutcomes } },
      data: { needsReview: false },
    });
  }, { isolationLevel: "ReadCommitted" });

  // Report the blocked closure only after committing the payment.
  if (result?.status === "PAID") {
    const label = visit.dpAmount > 0 && visit.dpAmount < visit.totalPrice ? "DP" : "Pembayaran Midtrans";
    throw new DepositReceivedError(`${label} tercatat. Tinjau penerimaan pada reservasi ini.`);
  }
}

async function closeReview(kind: "EXPIRED_DEPOSIT" | "OVERPAYMENT", bookingId: string, actorId: string, note: string, displayedGross?: number) {
  const input = reviewInput.safeParse({ bookingId, note });
  if (!input.success) throw new PaymentActionError("Isi catatan peninjauan sepanjang 1–500 karakter.");

  await prisma.$transaction(async tx => {
    const [owner] = await tx.$queryRaw<{ name: string }[]>`
      SELECT actor.name FROM bookings b ${authorizedBookingUsers(actorId)}
      WHERE b.id = ${bookingId} AND actor.role = 'OWNER'
      FOR SHARE OF actor, practitioner FOR UPDATE OF b`;
    if (!owner) throw new PaymentActionError("Reservasi tidak ditemukan atau akses pemilik diperlukan.");

    // Match the booking-then-receipts lock order used when recording a refund.
    await tx.$queryRaw`SELECT id FROM payment_receipts WHERE booking_id = ${bookingId} ORDER BY id FOR UPDATE`;
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: {
        status: true, paymentGateway: true, paymentRefId: true, paymentStatus: true, legacyPaymentReview: true,
        paymentExpiredAt: true, patientCancelledAt: true, clinicCancelledAt: true, paymentDueAt: true, cancelReason: true,
        midtransReviewReason: true, totalPrice: true, dpAmount: true, receipts: reviewReceipts,
        cashierCancellationReview: { select: { reviewedById: true, note: true } },
        overpaymentReview: { select: { reviewedById: true, note: true } },
        expiredDepositReview: { select: { reviewedById: true, note: true } },
      },
    });
    // A new DP may have arrived and been returned while a cashier-only tab was open.
    if (displayedGross !== undefined && displayedGross !== totalReceived(booking.receipts)) {
      throw new PaymentActionError("Penerimaan berubah. Periksa kembali seluruh kuitansi sebelum menutup peninjauan.");
    }
    const expired = kind === "EXPIRED_DEPOSIT";
    const withCashier = expired && hasMidtransCashierPayment(booking);
    const cashierOnly = withCashier && booking.receipts.length === 1;
    const previous = cashierOnly ? booking.cashierCancellationReview
      : expired ? booking.expiredDepositReview : booking.overpaymentReview;
    if (previous && booking.paymentStatus === (expired ? "REFUNDED" : "PAID") &&
        previous.reviewedById === actorId && previous.note === input.data.note) return;
    const refunded = totalReceived(booking.receipts.flatMap(row => row.refunds));
    const ready = expired ? expiredDepositState(booking) === "READY" : canCloseOverpayment(booking, refunded);
    // A prior excess decision or cashier-only refund covers just one part
    // of this cancellation. Preserve that note and close the combined ledger.
    const priorDecision = booking.overpaymentReview || booking.cashierCancellationReview;
    const combined = withCashier && booking.receipts.length === 2;
    if (!ready || booking.expiredDepositReview || (priorDecision && !combined) ||
        (booking.overpaymentReview && booking.cashierCancellationReview)) {
      throw new PaymentActionError("Data pembayaran berubah. Periksa kembali penerimaan dan pengembalian dana.");
    }
    const audit = { reviewedById: actorId, reviewedByName: owner.name, note: input.data.note };
    // A refunded hold stays CANCELLED. Never reacquire the appointment or create a new receipt.
    await tx.booking.update({
      where: { id: bookingId },
      data: expired ? {
        paymentStatus: "REFUNDED", midtransReviewReason: null,
        ...(cashierOnly
          ? { cashierCancellationReview: { create: { ...audit, amount: refunded } } }
          : { expiredDepositReview: { create: { ...audit, amount: BigInt(refunded) } } }),
      } : {
        paymentStatus: "PAID", midtransReviewReason: null,
        overpaymentReview: { create: { ...audit, gross: totalReceived(booking.receipts), refunded } },
      },
    });
  }, { isolationLevel: "ReadCommitted" });
}
