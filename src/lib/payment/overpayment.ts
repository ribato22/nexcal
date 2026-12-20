import { z } from "zod";
import { authorizedBookingUsers } from "@/lib/booking-authorization";
import { prisma } from "@/lib/prisma";
import { expiredRequestState, hasExpiredDeposit, type DepositReviewBooking } from "./deposit-hold";
import { hasFullCashierPayment, PaymentActionError, totalReceived } from "./receipts";

const reviewInput = z.object({
  bookingId: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(500),
});

export const reviewReceipts = {
  select: { source: true, amount: true, receivedAt: true, refunds: { select: { amount: true } } },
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

export function expiredDepositState(booking: DepositReviewBooking, refunded: number) {
  const [receipt] = booking.receipts;
  if (!hasExpiredDeposit(booking) || refunded > receipt.amount) return null;
  if (booking.midtransReviewReason === null) return "CHECK";
  if (booking.midtransReviewReason !== "EXPIRED_DEPOSIT" || !receipt.receivedAt) return null;
  return refunded === receipt.amount ? "READY" : "REFUND";
}

export function closeOverpayment(bookingId: string, actorId: string, note: string) {
  return closeReview("OVERPAYMENT", bookingId, actorId, note);
}

export function closeExpiredDeposit(bookingId: string, actorId: string, note: string) {
  return closeReview("EXPIRED_DEPOSIT", bookingId, actorId, note);
}

export async function closeUnpaidDeposit(bookingId: string, actorId: string, note: string, deadline: string) {
  const input = reviewInput.safeParse({ bookingId, note });
  if (!input.success) throw new PaymentActionError("Isi catatan pemeriksaan sepanjang 1–500 karakter.");
  await prisma.$transaction(async tx => {
    // Serialize with the gateway and checkout retry. Never change the booking or its ledger here.
    const [owner] = await tx.$queryRaw<{ name: string }[]>`
      SELECT actor.name FROM bookings b ${authorizedBookingUsers(actorId)}
      JOIN deposit_review_requests r ON r.booking_id = b.id AND r.organization_id = actor.organization_id
      WHERE b.id = ${bookingId} AND actor.role = 'OWNER'
      FOR SHARE OF actor, practitioner FOR UPDATE OF b`;
    if (!owner) throw new PaymentActionError("Permintaan tidak ditemukan atau akses pemilik diperlukan.");
    const visit = await tx.booking.findUniqueOrThrow({
      where: { id: bookingId }, select: {
        status: true, paymentGateway: true, paymentStatus: true, paymentDueAt: true, paymentExpiredAt: true,
        cancelReason: true, legacyPaymentReview: true, dpAmount: true, totalPrice: true, midtransReviewReason: true,
        _count: { select: { receipts: true } },
      },
    });
    const current = visit.paymentDueAt ?? visit.paymentExpiredAt;
    if (!current || current.toISOString() !== deadline ||
        expiredRequestState(visit, visit._count.receipts, new Date()) !== "expired") {
      throw new PaymentActionError("Status pembayaran berubah. Periksa kembali detail reservasi.");
    }
    const key = { bookingId, deadline: current };
    const previous = await tx.depositRequestDecision.findUnique({ where: { bookingId_deadline: key } });
    if (previous) {
      if (previous.reviewedById === actorId && previous.note === input.data.note) return;
      throw new PaymentActionError("Permintaan ini sudah ditutup. Periksa riwayat pemeriksaan.");
    }
    await tx.depositRequestDecision.create({ data: {
      ...key, reviewedById: actorId, reviewedByName: owner.name, note: input.data.note,
    } });
    // Closing the matching desk request resolves an inconclusive lookup only.
    // Never dismiss a reported refund, dispute or pending transaction here.
    await tx.midtransRecoveryCheck.updateMany({
      where: { bookingId, needsReview: true, outcome: { in: ["NOT_FOUND", "UNAVAILABLE", "INTERRUPTED"] } },
      data: { needsReview: false },
    });
  });
}

async function closeReview(kind: "EXPIRED_DEPOSIT" | "OVERPAYMENT", bookingId: string, actorId: string, note: string) {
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
        status: true, paymentGateway: true, paymentStatus: true, legacyPaymentReview: true,
        paymentExpiredAt: true, paymentDueAt: true, cancelReason: true,
        midtransReviewReason: true, totalPrice: true, dpAmount: true, receipts: reviewReceipts,
        overpaymentReview: { select: { reviewedById: true, note: true } },
        expiredDepositReview: { select: { reviewedById: true, note: true } },
      },
    });
    const expired = kind === "EXPIRED_DEPOSIT";
    const previous = expired ? booking.expiredDepositReview : booking.overpaymentReview;
    if (previous && booking.paymentStatus === (expired ? "REFUNDED" : "PAID") &&
        previous.reviewedById === actorId && previous.note === input.data.note) return;
    const refunded = totalReceived(booking.receipts.flatMap(row => row.refunds));
    const ready = expired ? expiredDepositState(booking, refunded) === "READY" : canCloseOverpayment(booking, refunded);
    if (booking.overpaymentReview || booking.expiredDepositReview || !ready) {
      throw new PaymentActionError("Data pembayaran berubah. Periksa kembali penerimaan dan pengembalian dana.");
    }
    const audit = { reviewedById: actorId, reviewedByName: owner.name, note: input.data.note };
    // A refunded hold stays CANCELLED. Never reacquire the appointment or create a new receipt.
    await tx.booking.update({
      where: { id: bookingId },
      data: expired ? {
        paymentStatus: "REFUNDED", midtransReviewReason: null,
        expiredDepositReview: { create: { ...audit, amount: refunded } },
      } : {
        paymentStatus: "PAID", midtransReviewReason: null,
        overpaymentReview: { create: { ...audit, gross: totalReceived(booking.receipts), refunded } },
      },
    });
  }, { isolationLevel: "ReadCommitted" });
}
