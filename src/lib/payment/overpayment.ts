import { z } from "zod";
import { authorizedBookingUsers } from "@/lib/booking-authorization";
import { prisma } from "@/lib/prisma";
import { hasFullCashierPayment, PaymentActionError, totalReceived } from "./receipts";

const reviewInput = z.object({
  bookingId: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(500),
});

export const reviewReceipts = {
  select: { source: true, amount: true, refunds: { select: { amount: true } } },
};

type ReviewBooking = Parameters<typeof hasFullCashierPayment>[0] & {
  paymentStatus: string;
  midtransReviewReason: string | null;
};

export function canCloseOverpayment(booking: ReviewBooking, refunded: number) {
  return booking.paymentStatus === "REVIEW" && booking.midtransReviewReason === "OVERPAYMENT" &&
    hasFullCashierPayment(booking) && booking.receipts.length === 2 &&
    booking.receipts.some(row => row.source === "MIDTRANS" && row.amount === booking.dpAmount) &&
    refunded === booking.dpAmount;
}

export async function closeOverpayment(bookingId: string, actorId: string, note: string) {
  const input = reviewInput.safeParse({ bookingId, note });
  if (!input.success) throw new PaymentActionError("Isi catatan peninjauan sepanjang 1–500 karakter.");

  await prisma.$transaction(async tx => {
    const [owner] = await tx.$queryRaw<{ name: string }[]>`
      SELECT actor.name FROM bookings b ${authorizedBookingUsers(actorId)}
      WHERE b.id = ${bookingId} AND actor.role = 'OWNER'
      FOR SHARE OF actor, practitioner FOR UPDATE OF b`;
    if (!owner) throw new PaymentActionError("Reservasi tidak ditemukan atau akses pemilik diperlukan.");

    // Refunds serialize on the receipt, callbacks on the booking. Wait for both
    // before reading the committed amounts in a fresh statement.
    await tx.$queryRaw`SELECT id FROM payment_receipts WHERE booking_id = ${bookingId} ORDER BY id FOR UPDATE`;
    const booking = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId },
      select: {
        status: true, paymentGateway: true, paymentStatus: true, legacyPaymentReview: true,
        midtransReviewReason: true, totalPrice: true, dpAmount: true, receipts: reviewReceipts,
        overpaymentReview: { select: { reviewedById: true, note: true } },
      },
    });
    const previous = booking.overpaymentReview;
    if (previous && booking.paymentStatus === "PAID" && previous.reviewedById === actorId && previous.note === input.data.note) return;
    const refunded = totalReceived(booking.receipts.flatMap(row => row.refunds));
    if (previous || !canCloseOverpayment(booking, refunded)) {
      throw new PaymentActionError("Data pembayaran berubah. Periksa kembali penerimaan dan pengembalian dana.");
    }
    await tx.booking.update({
      where: { id: bookingId },
      data: {
        paymentStatus: "PAID", midtransReviewReason: null,
        overpaymentReview: { create: {
          reviewedById: actorId, reviewedByName: owner.name, note: input.data.note,
          gross: totalReceived(booking.receipts), refunded,
        } },
      },
    });
  }, { isolationLevel: "ReadCommitted" });
}
