import type { CashierMethod, Prisma } from "@prisma/client";
import { addDays, addMonths, format, isValid, parseISO, startOfMonth } from "date-fns";
import type { DataScope } from "@/lib/rbac";

export function receiptScope(scope: DataScope): Prisma.PaymentReceiptWhereInput {
  return { providerId: scope.userFilter.userId, booking: { user: { organizationId: scope.organizationId } } };
}

/** Both the ledger and its download use the server's local calendar and receipt dates. */
export function receiptReportQuery(periodInput: string, bookingId: string, scope: DataScope) {
  const now = new Date();
  const parsed = /^\d{4}-\d{2}(-\d{2})?$/.test(periodInput) ? parseISO(periodInput) : null;
  const valid = parsed && isValid(parsed) && format(parsed, periodInput.length === 10 ? "yyyy-MM-dd" : "yyyy-MM") === periodInput;
  const daily = Boolean(valid && periodInput.length === 10);
  const start = valid ? parsed : startOfMonth(now);
  const period = format(start, daily ? "yyyy-MM-dd" : "yyyy-MM");
  const until = daily ? addDays(start, 1) : addMonths(start, 1);
  const dates = { gte: start, lt: until, lte: now };
  const where = {
    ...receiptScope(scope),
    ...(bookingId && { bookingId }),
    receivedAt: dates,
  } satisfies Prisma.PaymentReceiptWhereInput;
  const orderBy = [{ receivedAt: "desc" }, { id: "desc" }] satisfies Prisma.PaymentReceiptOrderByWithRelationInput[];
  const refundWhere = {
    receipt: { ...receiptScope(scope), ...(bookingId && { bookingId }) }, refundedAt: dates,
  } satisfies Prisma.PaymentRefundWhereInput;
  const refundOrderBy = [{ refundedAt: "desc" }, { id: "desc" }] satisfies Prisma.PaymentRefundOrderByWithRelationInput[];
  return { where, orderBy, refundWhere, refundOrderBy, start, daily, period };
}

// The report, CSV export and daily drawer comparison use the same totals across all pages.
export async function receiptPeriodTotals(
  tx: Prisma.TransactionClient, where: Prisma.PaymentReceiptWhereInput, refundWhere: Prisma.PaymentRefundWhereInput,
) {
  const [receipts, refunds] = await Promise.all([
    tx.paymentReceipt.groupBy({ by: ["source", "cashierMethod"], where, _sum: { amount: true }, _count: true }),
    tx.paymentRefund.groupBy({ by: ["method"], where: refundWhere, _sum: { amount: true }, _count: true }),
  ]);
  const bySource = new Map<string, { source: string; amount: number; count: number }>();
  const cashier = { cash: 0, transfer: 0, unknown: 0 };
  let total = 0;
  let count = 0;
  let otherUnknown = 0;
  for (const row of receipts) {
    const amount = row._sum.amount ?? 0;
    count += row._count;
    total += amount;
    const source = bySource.get(row.source) ?? { source: row.source, amount: 0, count: 0 };
    source.amount += amount;
    source.count += row._count;
    bySource.set(row.source, source);
    if (row.source === "MANUAL") {
      if (row.cashierMethod === "CASH") cashier.cash += amount;
      else if (row.cashierMethod === "BANK_TRANSFER") cashier.transfer += amount;
      else cashier.unknown += amount;
    } else if (row.source !== "MIDTRANS") {
      otherUnknown += amount;
    }
  }

  let refundCount = 0;
  let refundTotal = 0;
  let cashOut = 0;
  let unknownRefunds = 0;
  for (const row of refunds) {
    const amount = row._sum.amount ?? 0;
    refundCount += row._count;
    refundTotal += amount;
    if (row.method === "CASH") cashOut += amount;
    if (row.method === null) unknownRefunds += amount;
  }
  const cashMovement = {
    cashIn: cashier.cash, cashOut, net: cashier.cash - cashOut,
    unknownReceipts: cashier.unknown + otherUnknown, unknownRefunds,
  };
  return { count, total, sources: [...bySource.values()], cashier, refundCount, refundTotal, net: total - refundTotal, cashMovement };
}

export function receiptSourceLabel(source: string) {
  if (source === "MIDTRANS") return "Midtrans";
  if (source === "MANUAL") return "Kasir";
  if (source === "LEGACY") return "Historis";
  return source;
}

export function cashierMethodLabel(method: CashierMethod | null) {
  if (method === "CASH") return "Tunai";
  if (method === "BANK_TRANSFER") return "Transfer bank";
  return "Metode belum tercatat";
}
