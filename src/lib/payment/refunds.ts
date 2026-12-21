import { createHash } from "node:crypto";
import { format, isValid, parseISO } from "date-fns";
import { Prisma, RefundMethod } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { PaymentActionError } from "./receipts";

const refundInput = z.object({
  requestId: z.uuid("Kode pencatatan tidak valid."),
  balanceToken: z.string().regex(/^[a-f0-9]{64}$/).catch(""),
  separateRefund: z.boolean().optional(),
  receiptId: z.string().min(1, "Pilih penerimaan asal.").max(128),
  amount: z.number().int().positive().max(2_147_483_647),
  method: z.enum(RefundMethod, "Pilih cara pengembalian dana."),
  reason: z.string().trim().min(1, "Isi alasan pengembalian.").max(500, "Alasan paling banyak 500 karakter."),
  refundedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Isi tanggal dan jam pengembalian."),
});

export type RefundInput = z.infer<typeof refundInput>;

export class RefundBalanceChanged extends PaymentActionError {
  constructor() {
    super("Saldo reservasi berubah. Pencatatan ini tidak disimpan. Periksa pengembalian yang sudah tercatat sebelum melanjutkan.");
  }
}

// Read the whole booking, including receipts attributed to a previous practitioner.
// Only the opaque token and balances within the operator's scope go to the browser.
export async function readRefundBalance(tx: Prisma.TransactionClient, bookingId: string) {
  const rows = await tx.$queryRaw<{
    id: string; amount: number; refunded: number; price: number; status: string; payment: string; reviewed: boolean; cancelledReturn: boolean;
  }[]>`
    SELECT r.id, r.amount, coalesce(sum(f.amount), 0)::int AS refunded,
           b.total_price AS price, b.status, b.payment_status AS payment, v.booking_id IS NOT NULL AS reviewed,
           (b.status = 'CANCELLED' AND b.payment_status = 'REVIEW' AND
             ((b.midtrans_review_reason = 'PATIENT_CANCELLED' AND b.patient_cancelled_at IS NOT NULL) OR
              (b.midtrans_review_reason = 'CLINIC_CANCELLED' AND b.clinic_cancelled_at IS NOT NULL))) IS TRUE AS "cancelledReturn"
    FROM bookings b
    JOIN payment_receipts r ON r.booking_id = b.id
    LEFT JOIN payment_refunds f ON f.receipt_id = r.id
    LEFT JOIN overpayment_reviews v ON v.booking_id = b.id
    WHERE b.id = ${bookingId}
    GROUP BY b.id, r.id, v.booking_id ORDER BY r.id`;
  const gross = rows.reduce((sum, row) => sum + row.amount, 0);
  const returned = rows.reduce((sum, row) => sum + row.refunded, 0);
  const price = rows[0]?.price ?? 0;
  return {
    balanceToken: createHash("sha256").update(JSON.stringify([bookingId, rows])).digest("hex"),
    refunded: new Map(rows.map(row => [row.id, row.refunded])),
    // During a cancellation, return each entire receipt instead of limiting refunds to the excess.
    excess: gross > price && !rows[0].cancelledReturn ? Math.max(0, gross - price - returned) : null,
  };
}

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
    // Lock in the same order as owner review: booking first, then its receipts.
    const [receipt] = await tx.$queryRaw<{ bookingId: string; amount: number; receivedAt: Date | null; actorName: string }[]>`
      SELECT b.id AS "bookingId", r.amount, r.received_at AT TIME ZONE 'UTC' AS "receivedAt", actor.name AS "actorName"
      FROM payment_receipts r ${authorizedReceiptUsers(actorId)}
      WHERE r.id = ${receiptId}
      FOR UPDATE OF b FOR SHARE OF actor, practitioner, attributed`;
    if (!receipt) throw new PaymentActionError("Penerimaan tidak ditemukan.");
    await tx.$queryRaw`SELECT id FROM payment_receipts WHERE booking_id = ${receipt.bookingId} ORDER BY id FOR UPDATE`;

    // A lost response can be retried even though the successful write changed the balance.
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
    const balance = await readRefundBalance(tx, receipt.bookingId);
    if (parsed.data.balanceToken !== balance.balanceToken) throw new RefundBalanceChanged();
    if (amount > receipt.amount - (balance.refunded.get(receiptId) ?? 0)) {
      throw new PaymentActionError("Nominal melebihi sisa penerimaan yang bisa dikembalikan.");
    }
    if (balance.excess !== null && amount > balance.excess && !parsed.data.separateRefund) {
      throw new PaymentActionError("Periksa bukti pengembalian dan konfirmasi transaksi ini sebelum menyimpan.");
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
