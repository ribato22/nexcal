import type { Booking, Prisma } from "@prisma/client";

export const paymentExpiredReason = "Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.";

// Only these outcomes carry no evidence of a transaction. A pending payment,
// dispute or refund always deserves its own review, even after a desk decision.
export const inconclusiveOutcomes = ["NOT_FOUND", "UNAVAILABLE", "INTERRUPTED"];

// An inconclusive check is an owner task, not proof of a payment or a reason to hold a slot.
export const ownerPaymentReviewFilter = {
  OR: [{ paymentStatus: "REVIEW" }, { midtransRecoveryChecks: { some: { needsReview: true } } }],
} satisfies Prisma.BookingWhereInput;

function expiredDepositWhere(): Prisma.BookingWhereInput {
  return { paymentGateway: "MIDTRANS", status: "PENDING", paymentStatus: { in: ["UNPAID", "FAILED"] },
    paymentDueAt: { lte: new Date() }, receipts: { none: {} } };
}

// The gateway and deadline are both optional. SQL NOT on an unknown value
// would otherwise hide ordinary free, manual and historical appointments.
export function withinDepositWindow(): Prisma.BookingWhereInput {
  return { OR: [{ paymentDueAt: null }, { paymentGateway: null }, { NOT: expiredDepositWhere() }] };
}

// One source of truth for the desk, the owner and the final write under the payment lock.
export function pendingMidtransDeposit(booking: Pick<Booking, "status" | "paymentGateway" | "paymentStatus" |
  "dpAmount" | "totalPrice" | "paymentDueAt" | "legacyPaymentReview">, receiptCount: number, now: Date) {
  return booking.paymentGateway === "MIDTRANS" && booking.status === "PENDING" && booking.paymentStatus === "UNPAID" &&
    !booking.legacyPaymentReview && receiptCount === 0 && booking.dpAmount > 0 && booking.dpAmount < booking.totalPrice &&
    (!booking.paymentDueAt || booking.paymentDueAt > now);
}

export function releaseExpiredSlot() {
  return { status: "CANCELLED" as const, paymentUrl: null, paymentExpiredAt: new Date(),
    confirmationRequested: false, cancelReason: paymentExpiredReason };
}

export function expireDepositHolds(db: Prisma.TransactionClient, scope: { userId: string } | { managementToken: string } | Record<string, never>) {
  return db.booking.updateMany({
    where: { ...scope, ...expiredDepositWhere() },
    data: { ...releaseExpiredSlot(), paymentStatus: "FAILED" },
  });
}

// A staff note may say anything, including the exact wording used by the expiry sweep.
export function cancellationReason(booking: Pick<Booking, "status" | "patientCancelledAt" | "clinicCancelledAt">) {
  if (booking.status !== "CANCELLED") return null;
  if (booking.clinicCancelledAt) return "CLINIC_CANCELLED" as const;
  if (booking.patientCancelledAt) return "PATIENT_CANCELLED" as const;
  return null;
}

// Only an explicit owner lookup may classify pre-migration cancellations.
// New automatic expiries carry a timestamp even when the gateway had no local deadline.
export function wasPaymentExpired(booking: Pick<Booking, "status" | "paymentExpiredAt" | "paymentDueAt" | "cancelReason" |
  "patientCancelledAt" | "clinicCancelledAt">, now = Date.now()) {
  return booking.status === "CANCELLED" && !cancellationReason(booking) && (booking.paymentExpiredAt !== null ||
    (booking.cancelReason === paymentExpiredReason && booking.paymentDueAt !== null && +booking.paymentDueAt <= now));
}

type RequestBooking = Parameters<typeof pendingMidtransDeposit>[0] &
  Pick<Booking, "paymentExpiredAt" | "patientCancelledAt" | "clinicCancelledAt" | "cancelReason" | "midtransReviewReason">;

export function pastDepositDeadline(booking: Pick<Booking, "status" | "paymentStatus" | "paymentDueAt">,
  receiptCount: number, now: Date) {
  return booking.status === "PENDING" && ["UNPAID", "FAILED"].includes(booking.paymentStatus) &&
    receiptCount === 0 && booking.paymentDueAt !== null && booking.paymentDueAt <= now;
}

// A slot can be free before the expiry sweep writes CANCELLED. An explicit
// request follows the payment, independently of the calendar and its date.
export function expiredRequestState(booking: RequestBooking, receiptCount: number, now: Date): "expired" | "late" | "check" | "cancelledPending" | null {
  if (booking.paymentGateway !== "MIDTRANS" || booking.legacyPaymentReview ||
      booking.dpAmount <= 0 || booking.dpAmount >= booking.totalPrice) return null;
  // A cancellation frees the slot immediately. Keep a flagged payment visible,
  // but never let an owner dismiss it while the checkout window is still open.
  if (cancellationReason(booking) && booking.paymentDueAt &&
      !receiptCount && !booking.midtransReviewReason && ["UNPAID", "FAILED"].includes(booking.paymentStatus)) {
    return booking.paymentDueAt <= now ? "expired" : "cancelledPending";
  }
  if (!wasPaymentExpired(booking, +now) && !pastDepositDeadline(booking, receiptCount, now)) return null;
  if (booking.paymentStatus === "REVIEW") {
    return booking.midtransReviewReason === "EXPIRED_DEPOSIT" && receiptCount ? "late" : "check";
  }
  return !receiptCount && !booking.midtransReviewReason && ["UNPAID", "FAILED"].includes(booking.paymentStatus)
    ? "expired" : null;
}

export function openDepositRequest(booking: RequestBooking,
  receiptCount: number, now: Date, decisions: { deadline: Date }[]): ReturnType<typeof expiredRequestState> | "cancelled" {
  const reason = cancellationReason(booking);
  if (reason && booking.paymentStatus === "REVIEW" &&
      booking.midtransReviewReason === reason && (receiptCount === 1 || receiptCount === 2)) return "cancelled";
  const state = expiredRequestState(booking, receiptCount, now);
  const deadline = booking.paymentDueAt ?? booking.paymentExpiredAt;
  // A no-receipt decision only resolves its own payment window. It must never
  // hide an actual late receipt, an incomplete refund or a new dispute.
  if (state === "expired" && decisions.some(d => d.deadline.getTime() === deadline?.getTime())) return null;
  return state;
}

export type DepositReviewBooking = Pick<Booking, "status" | "patientCancelledAt" | "clinicCancelledAt" | "paymentExpiredAt" | "paymentDueAt" | "cancelReason" |
  "paymentGateway" | "paymentRefId" | "legacyPaymentReview" | "paymentStatus" | "midtransReviewReason" | "dpAmount" | "totalPrice"> & {
  receipts: { source: string; amount: number; receivedAt: Date | null; cashierMethod: string | null }[];
};

// A full checkout stores the service price in dpAmount. Older bookings may store zero.
export function matchesHoldCharge(booking: Pick<Booking, "dpAmount" | "totalPrice" | "legacyPaymentReview">, amount: number) {
  return !booking.legacyPaymentReview && booking.totalPrice > 0 && booking.dpAmount >= 0 &&
    booking.dpAmount <= booking.totalPrice && amount === (booking.dpAmount || booking.totalPrice);
}

export type CancellationPayment = Pick<DepositReviewBooking,
  "paymentGateway" | "paymentRefId" | "paymentDueAt" | "paymentExpiredAt" | "legacyPaymentReview" |
  "dpAmount" | "totalPrice" | "receipts" | "paymentStatus" | "midtransReviewReason">;

type CashierPayment = Omit<CancellationPayment, "paymentStatus">;

function fullCashierReceipt(booking: CashierPayment) {
  return !booking.legacyPaymentReview && booking.paymentExpiredAt === null && booking.totalPrice > 0 &&
    booking.receipts.some(r => r.source === "MANUAL" && !!r.receivedAt &&
      (r.cashierMethod === "CASH" || r.cashierMethod === "BANK_TRANSFER") && r.amount === booking.totalPrice);
}

// A quoted deposit alone does not imply there is an online order.
export function hasFullCashierReceipt(booking: CashierPayment) {
  return booking.paymentGateway === null && booking.paymentRefId === null && booking.paymentDueAt === null &&
    booking.midtransReviewReason === null && booking.dpAmount >= 0 && booking.dpAmount <= booking.totalPrice &&
    booking.receipts.length === 1 && fullCashierReceipt(booking);
}

// A full cashier receipt can precede a deposit or an equally large online
// payment. Only the source tells the two full receipts apart.
export function hasMidtransCashierPayment(booking: CashierPayment) {
  const { receipts, dpAmount, totalPrice } = booking;
  if (booking.paymentGateway !== "MIDTRANS" || !fullCashierReceipt(booking)) return false;
  if (receipts.length === 1) return dpAmount >= 0 && dpAmount <= totalPrice;
  return receipts.length === 2 && receipts.some(r =>
    r.source === "MIDTRANS" && !!r.receivedAt && matchesHoldCharge(booking, r.amount));
}

export function hasSingleMidtransCharge(booking: CancellationPayment) {
  const [receipt] = booking.receipts;
  return booking.paymentGateway === "MIDTRANS" && booking.receipts.length === 1 &&
    receipt.source === "MIDTRANS" && matchesHoldCharge(booking, receipt.amount);
}

export function hasCancellableMidtransPayment(booking: CancellationPayment) {
  if (hasMidtransCashierPayment(booking)) return true;
  if (booking.receipts.some(r => !r.receivedAt)) return false;
  if (booking.receipts.length === 1) return hasSingleMidtransCharge(booking);
  const { dpAmount, totalPrice, receipts } = booking;
  return booking.paymentGateway === "MIDTRANS" && receipts.length === 2 &&
    dpAmount > 0 && dpAmount < totalPrice &&
    receipts.some(r => r.source === "MIDTRANS" && matchesHoldCharge(booking, r.amount)) &&
    receipts.some(r => r.source === "MANUAL" && r.amount === totalPrice - dpAmount);
}

export function cancelledChargeReason(booking: DepositReviewBooking) {
  if (booking.paymentStatus !== "REVIEW" || booking.status !== "CANCELLED") return null;
  const reason = cancellationReason(booking);
  if (reason) return hasCancellableMidtransPayment(booking) ? reason : null;
  return hasSingleMidtransCharge(booking) && wasPaymentExpired(booking) ? "EXPIRED_DEPOSIT" : null;
}

export function expiredBeforeCollection(booking: Pick<Booking, "status" | "paymentStatus" | "paymentDueAt"> & { receipts: unknown[] }) {
  return pastDepositDeadline(booking, booking.receipts.length, new Date());
}
