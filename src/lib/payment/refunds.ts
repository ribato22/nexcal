import { format, isValid, parseISO } from "date-fns";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { PaymentActionError } from "./receipts";

const refundInput = z.object({
  requestId: z.uuid("Kode pencatatan tidak valid."),
  receiptId: z.string().min(1, "Pilih penerimaan asal.").max(128),
  amount: z.number().int().positive().max(2_147_483_647),
  reason: z.string().trim().min(1, "Isi alasan pengembalian.").max(500, "Alasan paling banyak 500 karakter."),
  refundedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Isi tanggal dan jam pengembalian."),
});

export type RefundInput = z.infer<typeof refundInput>;

function authorizedBookingUsers(actorId: string) {
  return Prisma.sql`
    JOIN users practitioner ON practitioner.id = b.user_id
    JOIN users actor ON actor.id = ${actorId} AND actor.role <> 'RECEPTIONIST' AND (actor.id = practitioner.id
      OR (actor.role = 'OWNER' AND actor.organization_id = practitioner.organization_id))`;
}

const lookupInput = refundInput.pick({ requestId: true }).extend({ bookingId: z.string().min(1).max(128) });
export type RefundLookup = z.infer<typeof lookupInput>;
export type RefundLookupResult = { state: "recorded"; period: string } | { state: "missing" | "unavailable" };

export async function readRecordedRefund(actorId: string, input: RefundLookup): Promise<RefundLookupResult> {
  const parsed = lookupInput.safeParse(input);
  if (!parsed.success) return { state: "unavailable" };
  const { bookingId, requestId } = parsed.data;
  const [booking] = await prisma.$queryRaw<{ refundedAt: Date | null }[]>`
    SELECT (
      SELECT f.refunded_at FROM payment_refunds f
      JOIN payment_receipts r ON r.id = f.receipt_id
      WHERE f.id = ${requestId}::uuid AND f.recorded_by_id = actor.id AND r.booking_id = b.id
    ) AS "refundedAt"
    FROM bookings b ${authorizedBookingUsers(actorId)}
    WHERE b.id = ${bookingId}`;
  if (!booking) return { state: "unavailable" };
  if (!booking.refundedAt) return { state: "missing" };
  return { state: "recorded", period: format(booking.refundedAt, "yyyy-MM-dd") };
}

export async function recordRefund(actorId: string, input: RefundInput) {
  const parsed = refundInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PaymentActionError(issue.path[0] === "amount" ? "Masukkan nominal rupiah bulat yang lebih besar dari nol." : issue.message);
  }
  const { requestId, receiptId, amount, reason, refundedAt } = parsed.data;
  const requestedTime = parseISO(refundedAt);
  const minuteFormat = "yyyy-MM-dd'T'HH:mm";
  if (!isValid(requestedTime) || format(requestedTime, minuteFormat) !== refundedAt || +requestedTime > Date.now()) {
    throw new PaymentActionError("Tanggal dan jam pengembalian harus valid dan tidak boleh di masa depan.");
  }

  return prisma.$transaction(async tx => {
    // Authorize from current membership, then serialize all adjustments to the same receipt.
    const [receipt] = await tx.$queryRaw<{ amount: number; receivedAt: Date | null; actorName: string }[]>`
      SELECT r.amount, r.received_at AT TIME ZONE 'UTC' AS "receivedAt", actor.name AS "actorName"
      FROM payment_receipts r
      JOIN bookings b ON b.id = r.booking_id
      ${authorizedBookingUsers(actorId)}
      WHERE r.id = ${receiptId}
      FOR UPDATE OF r FOR SHARE OF actor, practitioner`;
    if (!receipt) throw new PaymentActionError("Penerimaan tidak ditemukan.");

    const previous = await tx.paymentRefund.findUnique({ where: { id: requestId } });
    if (previous) {
      if (previous.receiptId === receiptId && previous.recordedById === actorId && previous.amount === amount &&
          previous.reason === reason && format(previous.refundedAt, minuteFormat) === refundedAt) return previous.id;
      throw new PaymentActionError("Kode pencatatan ini sudah dipakai untuk pengembalian lain.");
    }
    // Cashiers enter whole minutes. A refund in the receipt's own minute starts at the receipt instant.
    const actualTime = receipt.receivedAt && +requestedTime < +receipt.receivedAt ? receipt.receivedAt : requestedTime;
    if (format(actualTime, minuteFormat) !== refundedAt || +actualTime > Date.now()) {
      throw new PaymentActionError("Pengembalian tidak boleh lebih awal dari penerimaan asal.");
    }
    const refunded = await tx.paymentRefund.aggregate({ where: { receiptId }, _sum: { amount: true } });
    if (amount > receipt.amount - (refunded._sum.amount ?? 0)) {
      throw new PaymentActionError("Nominal melebihi sisa penerimaan yang bisa dikembalikan.");
    }
    const result = await tx.paymentRefund.createMany({
      data: { id: requestId, receiptId, amount, reason, refundedAt: actualTime, recordedById: actorId, recordedByName: receipt.actorName },
      skipDuplicates: true,
    });
    // The same UUID may also have been submitted against a different receipt concurrently.
    if (!result.count) throw new PaymentActionError("Kode pencatatan ini sudah dipakai untuk pengembalian lain.");
    return requestId;
  }, { isolationLevel: "ReadCommitted" });
}
