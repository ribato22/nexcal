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
