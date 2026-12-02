import type { Prisma } from "@prisma/client";

export const paymentExpiredReason = "Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.";

export function expireDepositHolds(db: Prisma.TransactionClient, scope: { userId: string } | { managementToken: string } | Record<string, never>) {
  return db.booking.updateMany({
    where: { ...scope, paymentGateway: "MIDTRANS", status: "PENDING", paymentStatus: { in: ["UNPAID", "FAILED"] },
      paymentDueAt: { lte: new Date() }, receipts: { none: {} } },
    data: { status: "CANCELLED", paymentStatus: "FAILED", paymentUrl: null,
      confirmationRequested: false, cancelReason: paymentExpiredReason },
  });
}

export function expiredBeforeCollection(booking: { status: string; paymentStatus: string; paymentDueAt: Date | null; receipts: unknown[] }) {
  return booking.status === "PENDING" && ["UNPAID", "FAILED"].includes(booking.paymentStatus) &&
    booking.receipts.length === 0 && booking.paymentDueAt !== null && +booking.paymentDueAt <= Date.now();
}
