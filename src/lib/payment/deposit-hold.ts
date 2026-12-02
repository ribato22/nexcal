import type { Prisma } from "@prisma/client";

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

export function expireDepositHolds(db: Prisma.TransactionClient, scope: { userId: string } | { managementToken: string } | Record<string, never>) {
  return db.booking.updateMany({
    where: { ...scope, ...expiredDepositWhere() },
    data: { status: "CANCELLED", paymentStatus: "FAILED", paymentUrl: null,
      confirmationRequested: false, cancelReason: paymentExpiredReason },
  });
}

export function expiredBeforeCollection(booking: { status: string; paymentStatus: string; paymentDueAt: Date | null; receipts: unknown[] }) {
  return booking.status === "PENDING" && ["UNPAID", "FAILED"].includes(booking.paymentStatus) &&
    booking.receipts.length === 0 && booking.paymentDueAt !== null && +booking.paymentDueAt <= Date.now();
}
