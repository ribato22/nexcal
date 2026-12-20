import type { Booking, Prisma } from "@prisma/client";

export const paymentExpiredReason = "Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.";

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

export function expireDepositHolds(db: Prisma.TransactionClient, scope: { userId: string } | { managementToken: string } | Record<string, never>) {
  return db.booking.updateMany({
    where: { ...scope, ...expiredDepositWhere() },
    data: { status: "CANCELLED", paymentStatus: "FAILED", paymentUrl: null, paymentExpiredAt: new Date(),
      confirmationRequested: false, cancelReason: paymentExpiredReason },
  });
}

// Only an explicit owner lookup may classify pre-migration cancellations.
// New automatic expiries carry a timestamp even when the gateway had no local deadline.
export function wasPaymentExpired(booking: Pick<Booking, "status" | "paymentExpiredAt" | "paymentDueAt" | "cancelReason">) {
  return booking.status === "CANCELLED" && (booking.paymentExpiredAt !== null ||
    (booking.cancelReason === paymentExpiredReason && booking.paymentDueAt !== null && +booking.paymentDueAt <= Date.now()));
}

export type DepositReviewBooking = Pick<Booking, "status" | "paymentExpiredAt" | "paymentDueAt" | "cancelReason" |
  "paymentGateway" | "legacyPaymentReview" | "paymentStatus" | "midtransReviewReason" | "dpAmount" | "totalPrice"> & {
  receipts: { source: string; amount: number; receivedAt: Date | null }[];
};

// A full checkout stores the service price in dpAmount. Older bookings may store zero.
export function matchesHoldCharge(booking: Pick<Booking, "dpAmount" | "totalPrice" | "legacyPaymentReview">, amount: number) {
  return !booking.legacyPaymentReview && booking.totalPrice > 0 && booking.dpAmount >= 0 &&
    booking.dpAmount <= booking.totalPrice && amount === (booking.dpAmount || booking.totalPrice);
}

export function hasExpiredDeposit(booking: DepositReviewBooking) {
  const [receipt] = booking.receipts;
  return booking.paymentStatus === "REVIEW" && booking.paymentGateway === "MIDTRANS" &&
    wasPaymentExpired(booking) && booking.receipts.length === 1 &&
    receipt.source === "MIDTRANS" && matchesHoldCharge(booking, receipt.amount);
}

export function expiredBeforeCollection(booking: { status: string; paymentStatus: string; paymentDueAt: Date | null; receipts: unknown[] }) {
  return booking.status === "PENDING" && ["UNPAID", "FAILED"].includes(booking.paymentStatus) &&
    booking.receipts.length === 0 && booking.paymentDueAt !== null && +booking.paymentDueAt <= Date.now();
}
