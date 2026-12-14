"use server";

/**
 * NexCal v2.4 — Analytics & Business Intelligence Actions
 *
 * Fungsi agregasi data untuk dashboard analytics.
 * Semua fungsi mematuhi RBAC via getDataScope():
 *   OWNER → melihat seluruh organisasi
 *   STAFF → hanya data milik sendiri
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { pageWindow } from "@/lib/pagination";
import { getDataScope } from "@/lib/rbac";
import { receiptPeriodTotals, receiptReportQuery, receiptScope } from "@/lib/payment/receipt-report";
import { readDailyCashClosing, readMonthlyClosingHistory } from "@/lib/payment/cash-closing";
import { readRefundBalance } from "@/lib/payment/refunds";
import {
  startOfMonth,
  endOfMonth,
  subMonths,
  startOfDay,
  endOfDay,
  subDays,
  format,
} from "date-fns";
import { id as localeId } from "date-fns/locale";

// ============================================================
// Types
// ============================================================

export interface RevenueStats {
  currentMonth: number;   // Kas bruto diterima bulan ini
  previousMonth: number;  // Kas bruto diterima bulan lalu
  midtrans: number;
  cashier: number;
  growthPercent: number | null; // Perubahan terhadap bulan lalu, jika ada kas masuk
  paidCount: number;       // Reservasi berbayar terjadwal yang lunas
  unpaidCount: number;     // Reservasi berbayar terjadwal yang belum lunas
}

export interface BookingSummaryStats {
  totalCompleted: number;
  totalCancelled: number;
  totalNoShow: number;
  cancellationRate: number; // Persentase pembatalan
}

export interface TopService {
  serviceId: string;
  serviceName: string;
  serviceColor: string | null;
  bookingCount: number;
  revenue: number;
}

export interface ProviderPerformance {
  userId: string;
  userName: string;
  bookingCount: number;
  completedCount: number;
  revenue: number;
}

export interface DailyTrend {
  date: string;       // Format: yyyy-MM-dd
  label: string;      // Format: dd MMM
  bookings: number;
  revenue: number;
}

export interface AnalyticsDashboard {
  revenue: RevenueStats;
  bookingSummary: BookingSummaryStats;
  topServices: TopService[];
  providerPerformance: ProviderPerformance[];
  dailyTrend: DailyTrend[];
  isOwner: boolean;
}

// ============================================================
// Main Analytics Function
// ============================================================

export async function getAnalytics(): Promise<AnalyticsDashboard> {
  const scope = await getDataScope();
  if (!scope) throw new Error("Unauthorized");

  const now = new Date();
  const currentMonthStart = startOfMonth(now);
  const trendStart = startOfDay(subDays(now, 29));
  const baseFilter = scope.userFilter;
  const monthlyAppointments = {
    ...baseFilter,
    startTime: { gte: currentMonthStart, lte: endOfMonth(now) },
    status: { notIn: ["CANCELLED", "NO_SHOW"] },
  } satisfies Prisma.BookingWhereInput;

  const [receipts, previousReceipts, appointmentGroups, paymentGroups, finishedGroups, trendBookings] = await Promise.all([
    // A payment may arrive in a different month from the appointment, even after cancellation.
    prisma.paymentReceipt.findMany({
      where: {
        ...receiptScope(scope),
        receivedAt: { gte: new Date(Math.min(+trendStart, +currentMonthStart)), lte: now },
      },
      select: { amount: true, source: true, receivedAt: true, serviceTypeId: true, providerId: true },
    }),
    prisma.paymentReceipt.aggregate({
      where: { ...receiptScope(scope), receivedAt: { gte: startOfMonth(subMonths(now, 1)), lt: currentMonthStart } },
      _sum: { amount: true },
    }),
    prisma.booking.groupBy({
      by: ["serviceTypeId", "userId", "status"],
      where: monthlyAppointments,
      _count: true,
    }),
    prisma.booking.groupBy({
      by: ["paymentStatus"],
      where: { ...monthlyAppointments, totalPrice: { gt: 0 } },
      _count: true,
    }),
    prisma.booking.groupBy({
      by: ["status"],
      where: { ...baseFilter, status: { in: ["COMPLETED", "CANCELLED", "NO_SHOW"] } },
      _count: true,
    }),
    prisma.booking.findMany({
      where: { ...baseFilter, startTime: { gte: trendStart, lte: endOfDay(now) }, status: { not: "CANCELLED" } },
      select: { startTime: true },
    }),
  ]);

  const services = new Map<string, { bookingCount: number; revenue: number }>();
  const providers = new Map<string, { bookingCount: number; completedCount: number; revenue: number }>();
  function serviceTotals(id: string) {
    let entry = services.get(id);
    if (!entry) {
      entry = { bookingCount: 0, revenue: 0 };
      services.set(id, entry);
    }
    return entry;
  }
  function providerTotals(id: string) {
    let entry = providers.get(id);
    if (!entry) {
      entry = { bookingCount: 0, completedCount: 0, revenue: 0 };
      providers.set(id, entry);
    }
    return entry;
  }

  for (const group of appointmentGroups) {
    serviceTotals(group.serviceTypeId).bookingCount += group._count;
    const provider = providerTotals(group.userId);
    provider.bookingCount += group._count;
    if (group.status === "COMPLETED") provider.completedCount += group._count;
  }

  const trend = new Map<string, DailyTrend>();
  for (let i = 29; i >= 0; i--) {
    const day = subDays(now, i);
    const date = format(day, "yyyy-MM-dd");
    trend.set(date, { date, label: format(day, "dd MMM", { locale: localeId }), bookings: 0, revenue: 0 });
  }
  for (const booking of trendBookings) {
    const day = trend.get(format(booking.startTime, "yyyy-MM-dd"));
    if (day) day.bookings++;
  }

  let currentRevenue = 0;
  let midtrans = 0;
  let cashier = 0;
  for (const { amount, source, receivedAt, serviceTypeId, providerId } of receipts) {
    if (!receivedAt) continue;
    const day = trend.get(format(receivedAt, "yyyy-MM-dd"));
    if (day) day.revenue += amount;
    if (receivedAt >= currentMonthStart) {
      currentRevenue += amount;
      if (source === "MIDTRANS") midtrans += amount;
      if (source === "MANUAL") cashier += amount;
      serviceTotals(serviceTypeId).revenue += amount;
      providerTotals(providerId).revenue += amount;
    }
  }

  const rankedServices = Array.from(services).sort(([idA, a], [idB, b]) =>
    b.bookingCount - a.bookingCount || b.revenue - a.revenue || idA.localeCompare(idB)
  ).slice(0, 5);
  const [serviceDetails, userDetails] = await Promise.all([
    prisma.serviceType.findMany({
      where: { id: { in: rankedServices.map(([id]) => id) } },
      select: { id: true, name: true, color: true },
    }),
    prisma.user.findMany({
      where: { id: { in: Array.from(providers.keys()) } },
      select: { id: true, name: true },
    }),
  ]);
  const serviceById = new Map(serviceDetails.map(service => [service.id, service]));
  const previousRevenue = previousReceipts._sum.amount ?? 0;
  const payments = new Map(paymentGroups.map(group => [group.paymentStatus, group._count]));
  const finished = new Map(finishedGroups.map(group => [group.status, group._count]));
  const totalCompleted = finished.get("COMPLETED") ?? 0;
  const totalCancelled = finished.get("CANCELLED") ?? 0;
  const totalNoShow = finished.get("NO_SHOW") ?? 0;
  const totalFinished = totalCompleted + totalCancelled + totalNoShow;

  return {
    revenue: {
      currentMonth: currentRevenue,
      midtrans,
      cashier,
      previousMonth: previousRevenue,
      growthPercent: previousRevenue > 0
        ? Math.round(((currentRevenue - previousRevenue) / previousRevenue) * 100)
        : null,
      paidCount: payments.get("PAID") ?? 0,
      unpaidCount: (payments.get("UNPAID") ?? 0) + (payments.get("PARTIAL") ?? 0) + (payments.get("FAILED") ?? 0),
    },
    bookingSummary: {
      totalCompleted, totalCancelled, totalNoShow,
      cancellationRate: totalFinished ? Math.round(((totalCancelled + totalNoShow) / totalFinished) * 100) : 0,
    },
    topServices: rankedServices.map(([serviceId, totals]) => ({
      serviceId,
      serviceName: serviceById.get(serviceId)?.name ?? "Layanan",
      serviceColor: serviceById.get(serviceId)?.color ?? null,
      ...totals,
    })),
    providerPerformance: userDetails.map(user => ({
      userId: user.id, userName: user.name, ...providers.get(user.id)!,
    })).sort((a, b) => b.revenue - a.revenue || b.bookingCount - a.bookingCount || a.userName.localeCompare(b.userName)),
    dailyTrend: Array.from(trend.values()),
    isOwner: scope.role === "OWNER",
  };
}

// Use the dashboard's calendar and receipt timestamps for both date filters and totals.
export async function getReceiptReport(periodInput = "", bookingId = "", pageInput = 1, refundPageInput = 1) {
  const scope = await getDataScope();
  if (!scope) throw new Error("Unauthorized");
  const { where, orderBy, refundWhere, refundOrderBy, period, daily, start } = receiptReportQuery(periodInput, bookingId, scope);
  // A concurrent receipt must appear in both the totals and the ledger or in neither.
  return prisma.$transaction(async tx => {
    const totals = await receiptPeriodTotals(tx, where, refundWhere);
    const { pageCount, page, skip, take } = pageWindow(totals.count, pageInput);
    const rows = await tx.paymentReceipt.findMany({
      where, orderBy,
      skip, take,
      select: { id: true, amount: true, source: true, cashierMethod: true, receivedAt: true, bookingId: true,
        booking: { select: { patientName: true } }, serviceType: { select: { name: true } } },
    });
    const refundPages = pageWindow(totals.refundCount, refundPageInput);
    const refundRows = totals.refundCount ? await tx.paymentRefund.findMany({
      where: refundWhere, orderBy: refundOrderBy, skip: refundPages.skip, take: refundPages.take,
      select: { id: true, amount: true, method: true, refundedAt: true, reason: true, recordedByName: true,
        receipt: { select: { id: true, source: true, bookingId: true, booking: { select: { patientName: true } } } } },
    }) : [];

    // Bookings can be refunded in a different period from the original payment.
    const visibleReceipts = receiptScope(scope);
    const selected = bookingId ? await tx.booking.findFirst({
      where: { id: bookingId, user: { organizationId: scope.organizationId },
        OR: [scope.userFilter, { receipts: { some: visibleReceipts } }] },
      select: { patientName: true, serviceType: { select: { name: true } }, receipts: {
        where: { ...visibleReceipts, OR: [{ receivedAt: null }, { receivedAt: { lte: where.receivedAt.lte } }] },
        select: { id: true, source: true, cashierMethod: true, amount: true, receivedAt: true },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      } },
    }) : null;
    const balance = selected && await readRefundBalance(tx, bookingId);
    const selectedBooking = selected && balance && {
      operatorId: scope.currentUserId, patientName: selected.patientName, serviceName: selected.serviceType.name,
      balanceToken: balance.balanceToken,
      limitedBalance: selected.receipts.length !== balance.refunded.size,
      excess: selected.receipts.length === balance.refunded.size ? balance.excess : null,
      receipts: selected.receipts.map(receipt => ({ ...receipt, refunded: balance.refunded.get(receipt.id) ?? 0 })),
    };
    const closing = daily && !bookingId ? await readDailyCashClosing(tx, scope, period, where.receivedAt.lte) : null;
    const closingHistory = !daily && !bookingId ? await readMonthlyClosingHistory(tx, scope, start, where.receivedAt.lte) : null;
    return { period, daily, start, isOwner: scope.role === "OWNER", rows, ...totals, closing, closingHistory, page, pageCount, selectedBooking, refundRows,
      refundPage: refundPages.page, refundPageCount: refundPages.pageCount };
  }, { isolationLevel: "RepeatableRead" });
}
