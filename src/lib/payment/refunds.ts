import { format, isValid, parseISO } from "date-fns";
import { Prisma, RefundMethod } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { PaymentActionError } from "./receipts";

const refundInput = z.object({
  requestId: z.uuid("Kode pencatatan tidak valid."),
  receiptId: z.string().min(1, "Pilih penerimaan asal.").max(128),
  amount: z.number().int().positive().max(2_147_483_647),
  method: z.enum(RefundMethod, "Pilih cara pengembalian dana."),
  reason: z.string().trim().min(1, "Isi alasan pengembalian.").max(500, "Alasan paling banyak 500 karakter."),
  refundedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Isi tanggal dan jam pengembalian."),
});

export type RefundInput = z.infer<typeof refundInput>;

const lookupInput = refundInput.pick({ requestId: true }).extend({ bookingId: z.string().min(1).max(128) });
export type RefundLookup = z.infer<typeof lookupInput>;
export type RefundLookupResult = { state: "recorded"; period: string } | { state: "missing" | "unavailable" };

// Match the ledger's receipt attribution even after the booking changes hands.
function authorizedReceiptUsers(actorId: string) {
  return Prisma.sql`
    JOIN bookings b ON b.id = r.booking_id
    JOIN users practitioner ON practitioner.id = b.user_id
    JOIN users attributed ON attributed.id = r.provider_id
    JOIN users actor ON actor.id = ${actorId} AND actor.deactivated_at IS NULL AND actor.role <> 'RECEPTIONIST'
      AND actor.organization_id IS NOT DISTINCT FROM practitioner.organization_id
      AND (actor.id = attributed.id OR (actor.role = 'OWNER' AND actor.organization_id = attributed.organization_id))`;
}

export async function readRecordedRefund(actorId: string, input: RefundLookup): Promise<RefundLookupResult> {
  const parsed = lookupInput.safeParse(input);
  if (!parsed.success) return { state: "unavailable" };
  const { bookingId, requestId } = parsed.data;
  const [receipt] = await prisma.$queryRaw<{ refundedAt: Date | null }[]>`
    SELECT f.refunded_at AS "refundedAt"
    FROM payment_receipts r ${authorizedReceiptUsers(actorId)}
    LEFT JOIN payment_refunds f ON f.receipt_id = r.id AND f.id = ${requestId}::uuid AND f.recorded_by_id = actor.id
    WHERE r.booking_id = ${bookingId} ORDER BY f.refunded_at DESC NULLS LAST LIMIT 1`;
  if (!receipt) return { state: "unavailable" };
  if (!receipt.refundedAt) return { state: "missing" };
  return { state: "recorded", period: format(receipt.refundedAt, "yyyy-MM-dd") };
}

export async function recordRefund(actorId: string, input: RefundInput) {
  const parsed = refundInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PaymentActionError(issue.path[0] === "amount" ? "Masukkan nominal rupiah bulat yang lebih besar dari nol." : issue.message);
  }
  const { requestId, receiptId, amount, method, reason, refundedAt } = parsed.data;
  const requestedTime = parseISO(refundedAt);
  const minuteFormat = "yyyy-MM-dd'T'HH:mm";
  if (!isValid(requestedTime) || format(requestedTime, minuteFormat) !== refundedAt || +requestedTime > Date.now()) {
    throw new PaymentActionError("Tanggal dan jam pengembalian harus valid dan tidak boleh di masa depan.");
  }

  return prisma.$transaction(async tx => {
    // Authorize from current membership, then serialize all adjustments to the same receipt.
    const [receipt] = await tx.$queryRaw<{ amount: number; receivedAt: Date | null; actorName: string }[]>`
      SELECT r.amount, r.received_at AT TIME ZONE 'UTC' AS "receivedAt", actor.name AS "actorName"
      FROM payment_receipts r ${authorizedReceiptUsers(actorId)}
      WHERE r.id = ${receiptId}
      FOR UPDATE OF r FOR SHARE OF actor, practitioner, attributed`;
    if (!receipt) throw new PaymentActionError("Penerimaan tidak ditemukan.");

    const previous = await tx.paymentRefund.findUnique({ where: { id: requestId } });
    if (previous) {
      if (previous.receiptId === receiptId && previous.recordedById === actorId && previous.amount === amount &&
          previous.method === method && previous.reason === reason && format(previous.refundedAt, minuteFormat) === refundedAt) return previous.id;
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
      data: { id: requestId, receiptId, amount, method, reason, refundedAt: actualTime, recordedById: actorId, recordedByName: receipt.actorName },
      skipDuplicates: true,
    });
    // The same UUID may also have been submitted against a different receipt concurrently.
    if (!result.count) throw new PaymentActionError("Kode pencatatan ini sudah dipakai untuk pengembalian lain.");
    return requestId;
  }, { isolationLevel: "ReadCommitted" });
}
