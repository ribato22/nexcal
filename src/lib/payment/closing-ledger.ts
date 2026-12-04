import { Prisma, type CashierMethod, type RefundMethod } from "@prisma/client";
import { addDays, parseISO } from "date-fns";
import type { DataScope } from "@/lib/rbac";
import { cashierMethodLabel, receiptSourceLabel } from "./receipt-report";
import { refundMethodLabel } from "./refund-method";

type Clinic = Pick<DataScope, "currentUserId" | "organizationId">;
interface LedgerRow {
  kind: "receipt" | "refund"; id: string; bookingId: string; effectiveAt: Date;
  source: string; method: string | null; amount: number; cashImpact: number | null;
}

export interface DayLedger {
  period: string; membershipToken: string; entryKeys: string[];
  count: number; total: bigint; refundCount: number; refundTotal: bigint;
  cashIn: bigint; cashOut: bigint; unknownReceipts: bigint; unknownRefunds: bigint;
}

// Use the same clinic calendar and receipt attribution as the report. Date boundaries are
// calculated in the application because the SQL session may use a different time zone.
function ledgerQuery(clinic: Clinic, periods: string[], asOf: Date) {
  const windows = periods.map(period => {
    const start = parseISO(period);
    return Prisma.sql`(${period}::text, ${start.toISOString()}::timestamptz, ${addDays(start, 1).toISOString()}::timestamptz)`;
  });
  const attributed = clinic.organizationId
    ? Prisma.sql`p.organization_id = ${clinic.organizationId}`
    : Prisma.sql`p.id = ${clinic.currentUserId} AND p.organization_id IS NULL`;
  return Prisma.sql`
    WITH days(period, starts, ends) AS (VALUES ${Prisma.join(windows)}),
    visible AS NOT MATERIALIZED (
      SELECT r.* FROM payment_receipts r JOIN users p ON p.id = r.provider_id
      JOIN bookings b ON b.id = r.booking_id JOIN users practitioner ON practitioner.id = b.user_id
      WHERE ${attributed} AND practitioner.organization_id IS NOT DISTINCT FROM ${clinic.organizationId}::text
    ),
    entries AS (
      SELECT d.period, 'receipt'::text kind, r.id, r.booking_id AS "bookingId",
        r.received_at AT TIME ZONE 'UTC' AS "effectiveAt", r.source, r.cashier_method::text method, r.amount,
        CASE WHEN r.source = 'MANUAL' AND r.cashier_method = 'CASH' THEN r.amount
             WHEN r.source = 'MIDTRANS' OR (r.source = 'MANUAL' AND r.cashier_method = 'BANK_TRANSFER') THEN 0 END AS "cashImpact"
      FROM days d JOIN visible r ON r.received_at >= (d.starts AT TIME ZONE 'UTC') AND r.received_at < (d.ends AT TIME ZONE 'UTC')
      WHERE r.received_at <= (${asOf.toISOString()}::timestamptz AT TIME ZONE 'UTC')
      UNION ALL
      SELECT d.period, 'refund'::text, f.id::text, r.booking_id, f.refunded_at, r.source, f.method::text, f.amount,
        CASE WHEN f.method = 'CASH' THEN -f.amount WHEN f.method IS NOT NULL THEN 0 END
      FROM days d JOIN payment_refunds f ON f.refunded_at >= d.starts AND f.refunded_at < d.ends
      JOIN visible r ON r.id = f.receipt_id WHERE f.refunded_at <= ${asOf.toISOString()}::timestamptz
    )`;
}

// Monthly reads return at most one summary per closed date. Only a saved checkpoint needs
// to persist the actual member IDs. A transaction effective today can be inserted tomorrow.
export async function closingLedgers(tx: Prisma.TransactionClient, clinic: Clinic, periods: string[], asOf: Date, includeKeys = false) {
  if (!periods.length) return new Map<string, DayLedger>();
  const summaries = await tx.$queryRaw<DayLedger[]>`${ledgerQuery(clinic, periods, asOf)}
    SELECT d.period,
      encode(sha256(convert_to(coalesce(string_agg(jsonb_build_array(e.kind, e.id, e."bookingId", e.source,
        e.method, e.amount, extract(epoch FROM e."effectiveAt"))::text, ',' ORDER BY e.kind COLLATE "C", e.id COLLATE "C")
        FILTER (WHERE e.id IS NOT NULL), ''), 'UTF8')), 'hex') AS "membershipToken",
      ${includeKeys ? Prisma.sql`coalesce(array_agg(e.kind || ':' || e.id) FILTER (WHERE e.id IS NOT NULL), ARRAY[]::text[])` : Prisma.sql`ARRAY[]::text[]`} AS "entryKeys",
      (count(*) FILTER (WHERE e.kind = 'receipt'))::int AS "count",
      coalesce(sum(e.amount) FILTER (WHERE e.kind = 'receipt'), 0) AS total,
      (count(*) FILTER (WHERE e.kind = 'refund'))::int AS "refundCount",
      coalesce(sum(e.amount) FILTER (WHERE e.kind = 'refund'), 0) AS "refundTotal",
      coalesce(sum(e."cashImpact") FILTER (WHERE e.kind = 'receipt'), 0) AS "cashIn",
      -coalesce(sum(e."cashImpact") FILTER (WHERE e.kind = 'refund'), 0) AS "cashOut",
      coalesce(sum(e.amount) FILTER (WHERE e.kind = 'receipt' AND e."cashImpact" IS NULL), 0) AS "unknownReceipts",
      coalesce(sum(e.amount) FILTER (WHERE e.kind = 'refund' AND e."cashImpact" IS NULL), 0) AS "unknownRefunds"
    FROM days d LEFT JOIN entries e ON d.period = e.period GROUP BY d.period`;
  return new Map(summaries.map(row => [row.period, row]));
}

export async function addedClosingEntries(tx: Prisma.TransactionClient, clinic: Clinic, period: string, asOf: Date, baseline: string[]) {
  // Bind the array as one parameter even for days with thousands of entries.
  const rows = await tx.$queryRaw<LedgerRow[]>`${ledgerQuery(clinic, [period], asOf)}
    SELECT kind, id, "bookingId", "effectiveAt", source, method, amount, "cashImpact" FROM entries
    WHERE NOT ((kind || ':' || id) = ANY(${baseline}::text[]))
    ORDER BY "effectiveAt" DESC, kind, id`;
  return rows.map(row => ({
    kind: row.kind, id: row.id, bookingId: row.bookingId, effectiveAt: row.effectiveAt.toISOString(),
    methodLabel: row.kind === "refund" ? refundMethodLabel(row.method as RefundMethod | null)
      : row.source === "MANUAL" ? cashierMethodLabel(row.method as CashierMethod | null) : receiptSourceLabel(row.source),
    amount: String(row.amount), cashImpact: row.cashImpact === null ? null : String(row.cashImpact),
  }));
}
