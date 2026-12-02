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
import { getDataScope } from "@/lib/rbac";
import { receiptReportQuery } from "@/lib/payment/receipt-report";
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
        booking: baseFilter,
        receivedAt: { gte: new Date(Math.min(+trendStart, +currentMonthStart)), lte: now },
      },
      select: { amount: true, source: true, receivedAt: true, booking: { select: { serviceTypeId: true, userId: true } } },
    }),
    prisma.paymentReceipt.aggregate({
      where: { booking: baseFilter, receivedAt: { gte: startOfMonth(subMonths(now, 1)), lt: currentMonthStart } },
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
  for (const { amount, source, receivedAt, booking } of receipts) {
    if (!receivedAt) continue;
    const day = trend.get(format(receivedAt, "yyyy-MM-dd"));
    if (day) day.revenue += amount;
    if (receivedAt >= currentMonthStart) {
      currentRevenue += amount;
      if (source === "MIDTRANS") midtrans += amount;
      if (source === "MANUAL") cashier += amount;
      serviceTotals(booking.serviceTypeId).revenue += amount;
      providerTotals(booking.userId).revenue += amount;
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
function ledgerPage(count: number, requested: number) {
  const pageCount = Math.max(1, Math.ceil(count / 25));
  const page = Number.isSafeInteger(requested) ? Math.min(pageCount, Math.max(1, requested)) : 1;
  return { page, pageCount, skip: (page - 1) * 25, take: 25 };
}

export async function getReceiptReport(periodInput = "", bookingId = "", pageInput = 1, refundPageInput = 1) {
  const scope = await getDataScope();
  if (!scope) throw new Error("Unauthorized");
  const { where, orderBy, refundWhere, refundOrderBy, period, daily, start } = receiptReportQuery(periodInput, bookingId, scope);
  // A concurrent receipt must appear in both the totals and the ledger or in neither.
  return prisma.$transaction(async tx => {
    const groups = await tx.paymentReceipt.groupBy({
      by: ["source", "cashierMethod"], where, _sum: { amount: true }, _count: true,
    });
    const count = groups.reduce((sum, group) => sum + group._count, 0);
    const total = groups.reduce((sum, group) => sum + (group._sum.amount ?? 0), 0);
    const { pageCount, page, skip, take } = ledgerPage(count, pageInput);
    const rows = await tx.paymentReceipt.findMany({
      where, orderBy,
      skip, take,
      select: { id: true, amount: true, source: true, cashierMethod: true, receivedAt: true, bookingId: true,
        booking: { select: { patientName: true, serviceType: { select: { name: true } } } } },
    });
    const bySource = new Map<string, { source: string; amount: number; count: number }>();
    const cashier = { cash: 0, transfer: 0, unknown: 0 };
    for (const group of groups) {
      const amount = group._sum.amount ?? 0;
      const source = bySource.get(group.source) ?? { source: group.source, amount: 0, count: 0 };
      source.amount += amount;
      source.count += group._count;
      bySource.set(group.source, source);
      if (group.source === "MANUAL") {
        if (group.cashierMethod === "CASH") cashier.cash += amount;
        else if (group.cashierMethod === "BANK_TRANSFER") cashier.transfer += amount;
        else cashier.unknown += amount;
      }
    }
    const sources = [...bySource.values()];
    const refunds = await tx.paymentRefund.aggregate({ where: refundWhere, _sum: { amount: true }, _count: true });
    const refundTotal = refunds._sum.amount ?? 0;
    const refundPages = ledgerPage(refunds._count, refundPageInput);
    const refundRows = refunds._count ? await tx.paymentRefund.findMany({
      where: refundWhere, orderBy: refundOrderBy, skip: refundPages.skip, take: refundPages.take,
      select: { id: true, amount: true, refundedAt: true, reason: true, recordedByName: true,
        receipt: { select: { id: true, source: true, bookingId: true, booking: { select: { patientName: true } } } } },
    }) : [];

    // Bookings can be refunded in a different period from the original payment.
    const selected = bookingId ? await tx.booking.findFirst({
      where: { id: bookingId, ...scope.userFilter },
      select: { patientName: true, serviceType: { select: { name: true } }, receipts: {
        where: { OR: [{ receivedAt: null }, { receivedAt: { lte: where.receivedAt.lte } }] },
        select: { id: true, source: true, cashierMethod: true, amount: true, receivedAt: true },
        orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
      } },
    }) : null;
    const byReceipt = selected?.receipts.length ? await tx.paymentRefund.groupBy({
      by: ["receiptId"], where: { receiptId: { in: selected.receipts.map(r => r.id) } }, _sum: { amount: true },
    }) : [];
    const refundBalances = new Map(byReceipt.map(row => [row.receiptId, row._sum.amount ?? 0]));
    const selectedBooking = selected && {
      operatorId: scope.currentUserId, patientName: selected.patientName, serviceName: selected.serviceType.name,
      receipts: selected.receipts.map(receipt => ({ ...receipt, refunded: refundBalances.get(receipt.id) ?? 0 })),
    };
    return { period, daily, start, rows, count, total, sources, cashier, page, pageCount, selectedBooking,
      refundTotal, refundCount: refunds._count, net: total - refundTotal, refundRows,
      refundPage: refundPages.page, refundPageCount: refundPages.pageCount };
  }, { isolationLevel: "RepeatableRead" });
}
