"use server";

import { prisma } from "@/lib/prisma";
import { BookingStatus, type CashierMethod, type Prisma } from "@prisma/client";
import { retryBookingLifecycle } from "@/lib/booking-lifecycle-queue";
import { handlingState, notificationFields } from "@/lib/notification-handling";
import { lockBookingForStaff } from "@/lib/booking-authorization";
import { bookingDayRange, toDatabaseDate } from "@/lib/booking-date";
import { seriesDefaults } from "@/lib/booking-series";
import { pageWindow } from "@/lib/pagination";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { addDays, startOfWeek, endOfWeek } from "date-fns";
import { getDashboardScope, getDataScope, getDeskBookingFilter } from "@/lib/rbac";
import { auth } from "@/lib/auth";
import { MidtransProvider } from "@/lib/payment/midtrans";
import { hasFullCashierReceipt, hasMidtransCashierPayment, openDepositRequest, ownerPaymentReviewFilter, pastDepositDeadline, paymentExpiredReason, pendingMidtransDeposit, withinDepositWindow } from "@/lib/payment/deposit-hold";
import { checkoutOptions, missingMidtransCheckoutFilter, openBookingCheckout, ownerBookingFilter, ownerMidtransBookingFilter } from "@/lib/payment/booking-checkout";
import { CalendarFeedError } from "@/lib/calendar-feed";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { canCloseOverpayment, clearReopenedDeskCheck, closeExpiredDeposit, closeMidtransRecovery, closeOverpayment, closeUnpaidDeposit, DepositReceivedError, expiredDepositState, recoveryDeadline, recoveryHistory, reviewReceipts } from "@/lib/payment/overpayment";
import { applyMidtransStatus, paymentOnCancellation, PaymentActionError, recordCashBalance, recordMidtransPayment, reconcileLegacyPayment, totalReceived, type LegacyDecision } from "@/lib/payment/receipts";

// ============================================================
// Tipe & Interface
// ============================================================

export type VisitDayFilter = "all" | "today" | "tomorrow" | "next-two-days";

export interface BookingFilters {
  visitId?: string;
  status?: string;
  search?: string;
  reviewOnly?: boolean;
  missingCheckout?: boolean;
  reminderAttention?: boolean;
  inactiveUpcoming?: boolean;
  day?: VisitDayFilter;
  page?: number;
}

export interface BookingWithService {
  canRequestDepositReview?: boolean;
  depositReviewRequest?: {
    requestedByName: string; requestedAt: Date;
    state: "pending" | "received" | "closed" | NonNullable<ReturnType<typeof openDepositRequest>>;
    deadline?: string;
    noReceiptDecision?: { reviewedByName: string; reviewedAt: Date; note: string };
  };
  canRetryMidtransCheckout?: boolean;
  hasActiveMidtransCheckout?: boolean;
  midtransRecoveryReview?: {
    deadline?: string;
    noReceiptDecision?: { reviewedByName: string; reviewedAt: Date; note: string };
  };
  midtransRecoveryChecks?: {
    attempt: number; scheduledFor: Date; startedAt: Date; outcome: string; needsReview: boolean;
  }[];
  canRescheduleAtDesk: boolean;
  canTransferAtDesk: boolean;
  returnVisitServiceId: string | null;
  series?: { firstDate: string; earliest: string; sourceVersion: string };
  seriesSourceId?: string;
  seriesSummaryIds?: string[];
  id: string;
  scheduleRevision: number;
  status: string;
  confirmationRequested: boolean;
  whatsappReminderOptIn: boolean;
  whatsappReminder: {
    status: string; scheduledFor: Date; sentAt: Date | null; failureReason: string | null;
    lastSentAt: Date | null; lastSentFor: Date | null;
  } | null;
  lifecycleJobs: {
    channel: string; kind: string; state: string; reason: string | null;
    followUpId?: string; followUpRevision?: string; handledBy?: string;
  }[];
  date: Date;
  startTime: Date;
  endTime: Date;
  patientName: string;
  patientPhone: string;
  cancelReason: string | null;
  createdAt: Date;
  paymentStatus: string;
  paymentGateway: string | null;
  totalPrice: number;
  dpAmount: number;
  amountReceived: number;
  amountRefunded: number;
  cancelledByPatient?: boolean;
  cancelledByClinic?: boolean;
  clinicCancellation?: { at: Date; name: string; role: "OWNER" | "STAFF" };
  canCloseOverpayment: boolean;
  overpaymentReview: { reviewedByName: string; reviewedAt: Date; note: string } | null;
  expiredDepositReview: { reviewedByName: string; reviewedAt: Date; note: string } | null;
  cashierCancellationReview?: { reviewedByName: string; reviewedAt: Date; note: string };
  expiredDepositState: ReturnType<typeof expiredDepositState>;
  mixedRefund?: { midtrans: number; cashier: number };
  cashierRefundMethod?: CashierMethod;
  legacyPaymentReview: boolean;
  serviceType: {
    name: string;
    duration: number;
    color: string | null;
  };
  user: {
    id: string;
    name: string;
    deactivatedAt: Date | null;
  };
  transfers: {
    recordedAt: Date; recordedByName: string; fromProviderName: string; toProviderName: string;
    oldStart: Date; newStart: Date; patientAgreed: boolean; previousCalendarNeedsReview: boolean;
  }[];
  whatsappHandlingEvents?: {
    id: number; kind: string; action: "claim" | "release" | "takeover"; actorName: string; at: Date;
  }[];
  seriesChanges?: {
    agreedAt: Date; actorName: string; fromStart: Date; toStart: Date | null; reason: string | null;
  }[];
}

// ============================================================
// getBookings — Ambil daftar reservasi dengan filter (RBAC)
// ============================================================

export async function getBookings(filters?: BookingFilters) {
  const scope = await getDataScope();
  const bookingFilter = scope?.userFilter ?? await getDeskBookingFilter();
  if (!bookingFilter) throw new Error("Unauthorized");

  const where: Prisma.BookingWhereInput = { ...bookingFilter };
  if (filters?.visitId !== undefined) {
    const visit = z.string().min(1).max(128).safeParse(filters.visitId);
    if (!visit.success) return { rows: [], total: 0, page: 1, pageCount: 1, hasInactiveUpcoming: false };
    where.id = visit.data;
  }
  const conditions: Prisma.BookingWhereInput[] = [];
  if (filters?.missingCheckout === true) {
    if (scope?.role !== "OWNER") return { rows: [], total: 0, page: 1, pageCount: 1, hasInactiveUpcoming: false };
    conditions.push(missingMidtransCheckoutFilter(scope.currentUserId));
  }
  if (filters?.reviewOnly === true) {
    conditions.push(scope?.role === "OWNER" ? ownerPaymentReviewFilter : { paymentStatus: "REVIEW" });
  }
  if (filters?.reminderAttention === true) where.whatsappFollowUps = { some: { kind: "reminder", reviewedAt: null } };
  const status = z.enum(BookingStatus).safeParse(filters?.status);
  if (status.success) where.status = status.data;
  const day = filters?.day;
  const hasDateRange = day === "today" || day === "tomorrow" || day === "next-two-days";
  if (hasDateRange) {
    const now = new Date();
    where.startTime = bookingDayRange(day === "tomorrow" ? addDays(now, 1) : now, day === "next-two-days" ? 2 : 1);
  }
  const upcomingWithInactiveProvider: Prisma.BookingWhereInput = {
    user: { deactivatedAt: { not: null } }, startTime: { gt: new Date() }, status: { in: ["PENDING", "CONFIRMED"] },
  };
  if (filters?.inactiveUpcoming) conditions.push(upcomingWithInactiveProvider);
  if (conditions.length) where.AND = conditions;

  // Filter pencarian (nama / nomor WA)
  if (filters?.search && filters.search.trim() !== "") {
    const term = filters.search.trim();
    where.OR = [
      { patientName: { contains: term, mode: "insensitive" } },
      { patientPhone: { contains: term, mode: "insensitive" } },
    ];
  }

  return prisma.$transaction(async tx => {
    const total = await tx.booking.count({ where });
    const { page, pageCount, skip, take } = pageWindow(total, filters?.page ?? 1);
    const order = hasDateRange || filters?.inactiveUpcoming || filters?.missingCheckout ? "asc" : "desc";
    const canScheduleSeries = !scope || (scope.role === "OWNER" && Boolean(scope.organizationId));
    const rows = await findBookingRows(where, order, scope?.role ?? "DESK", scope?.currentUserId, tx, { skip, take }, canScheduleSeries);
    const hasInactiveUpcoming = scope?.role === "STAFF" ? false : Boolean(await tx.booking.findFirst({
      where: { AND: [bookingFilter, upcomingWithInactiveProvider] }, select: { id: true },
    }));
    return { rows, total, page, pageCount, hasInactiveUpcoming };
  }, { isolationLevel: "RepeatableRead" });
}

async function findBookingRows(
  where: Prisma.BookingWhereInput,
  order: "asc" | "desc",
  access: "OWNER" | "DESK" | "STAFF",
  retryActor: string | undefined,
  db: Pick<Prisma.TransactionClient, "booking"> = prisma,
  pagination?: { skip: number; take: number },
  canScheduleSeries = access === "OWNER",
): Promise<BookingWithService[]> {
  const owner = access === "OWNER";
  const bookings = await db.booking.findMany({
    where,
    ...pagination,
    select: {
      id: true,
      rescheduleCount: true,
      seriesSource: { select: { id: true, user: { select: { organizationId: true } } } },
      _count: canScheduleSeries && { select: { seriesVisits: true } },
      seriesChanges: canScheduleSeries && {
        orderBy: [{ agreedAt: "desc" }, { id: "desc" }],
        select: { agreedAt: true, actorName: true, fromStart: true, toStart: true, reason: true },
      },
      updatedAt: true,
      status: true,
      confirmationRequested: true,
      whatsappReminderOptIn: true,
      whatsappReminder: { select: { status: true, scheduledFor: true, sentAt: true, failureReason: true, lastSentAt: true, lastSentFor: true } },
      whatsappFollowUps: { where: { kind: { not: "reminder" }, reviewedAt: null }, select: notificationFields, take: 1 },
      // A retry or replacement retires the old issue. Keep its actions visible only on that visit.
      whatsappHandlingEvents: access !== "STAFF" && {
        where: { followUpId: null }, orderBy: { id: "asc" },
        select: { id: true, kind: true, action: true, actorName: true, at: true },
      },
      lifecycleJobs: { where: { state: { in: ["pending", "failed", "attention"] } },
        select: { channel: true, kind: true, state: true, reason: true }, orderBy: { channel: "asc" } },
      startTime: true,
      endTime: true,
      patientName: true,
      patientPhone: true,
      cancelReason: true,
      createdAt: true,
      paymentStatus: true,
      paymentGateway: true,
      paymentDueAt: true,
      paymentExpiredAt: true,
      patientCancelledAt: true,
      clinicCancelledAt: true,
      clinicCancelledByName: owner,
      clinicCancelledByRole: owner,
      paymentRefId: true,
      paymentUrl: true,
      totalPrice: true,
      dpAmount: true,
      legacyPaymentReview: true,
      receipts: reviewReceipts,
      depositReviewRequest: {
        select: { organizationId: true, requestedByName: access !== "STAFF", requestedAt: access !== "STAFF",
          decisions: { orderBy: { reviewedAt: "desc" }, select: {
            deadline: true, reviewedByName: owner, reviewedAt: owner, note: owner,
          } } },
      },
      midtransReviewReason: true,
      midtransNextCheckAt: owner,
      midtransRecoveryChecks: owner && recoveryHistory,
      overpaymentReview: owner && { select: { reviewedAt: true, reviewedByName: true, note: true } },
      expiredDepositReview: owner && { select: { reviewedAt: true, reviewedByName: true, note: true } },
      cashierCancellationReview: owner && { select: { reviewedAt: true, reviewedByName: true, note: true } },
      transfers: { orderBy: [{ recordedAt: "desc" }, { requestId: "desc" }],
        select: { recordedAt: true, recordedByName: true, fromProviderName: true, toProviderName: true,
          oldStart: true, newStart: true, patientAgreed: true, previousCalendarNeedsReview: true } },
      serviceType: {
        select: { id: true, userId: true, name: true, duration: true, color: true, isActive: true, isVirtual: true },
      },
      // OWNER sees provider name per booking
      user: {
        select: { id: true, name: true, deactivatedAt: true, role: true, organizationId: true },
      },
    },
    orderBy: [{ startTime: order }, { id: "asc" }],
  });

  // Older rows can have a shifted SQL DATE. Use the scheduled start for the admin calendar day.
  return bookings.map(({ receipts, paymentUrl, paymentDueAt, paymentExpiredAt, patientCancelledAt, paymentRefId, rescheduleCount, updatedAt,
    clinicCancelledAt, clinicCancelledByName, clinicCancelledByRole,
    midtransRecoveryChecks, midtransNextCheckAt,
    midtransReviewReason, overpaymentReview, expiredDepositReview, cashierCancellationReview, depositReviewRequest,
    seriesSource, _count, whatsappFollowUps, ...booking }) => {
    const amountRefunded = totalReceived(receipts.flatMap(row => row.refunds));
    const { organizationId, ...user } = booking.user;
    const now = new Date();
    // Until the expiry sweep runs, hide actions that would attempt to collect or move a released slot.
    const released = booking.paymentGateway === "MIDTRANS" && pastDepositDeadline({ ...booking, paymentDueAt }, receipts.length, now);
    const upcoming = !released && ["PENDING", "CONFIRMED"].includes(booking.status) && booking.startTime > now;
    const pending = pendingMidtransDeposit({ ...booking, paymentDueAt }, receipts.length, now);
    const request = access !== "STAFF" && depositReviewRequest?.organizationId === organizationId ? depositReviewRequest : null;
    const payment = { ...booking, paymentDueAt, paymentExpiredAt, patientCancelledAt, clinicCancelledAt, midtransReviewReason };
    const reviewPayment = { ...payment, receipts, paymentRefId };
    const pendingDepositReceipt = receipts.length === 1 && hasMidtransCashierPayment(reviewPayment);
    // A previous excess or cashier-only decision cannot settle a new cancellation balance.
    const reviewState = owner && !expiredDepositReview && !(cashierCancellationReview && receipts.length === 1)
      ? expiredDepositState(reviewPayment) : null;
    const cashierRefundMethod = owner && (reviewState || expiredDepositReview || cashierCancellationReview)
      && (pendingDepositReceipt || hasFullCashierReceipt(reviewPayment))
      ? receipts[0].cashierMethod : null;
    const mixed = reviewState && receipts.length === 2;
    const midtrans = mixed && receipts.find(r => r.source === "MIDTRANS");
    const cashier = mixed && receipts.find(r => r.source === "MANUAL");
    const expired = request && openDepositRequest(payment, receipts.length, now, request.decisions);
    const decision = owner && request?.decisions[0];
    const last = owner ? midtransRecoveryChecks.at(-1) : undefined;
    const deadline = owner && (!depositReviewRequest || cashierCancellationReview) && last?.needsReview
      ? recoveryDeadline({ ...reviewPayment, cashierCancellationReview, midtransNextCheckAt, midtransRecoveryChecks }, now) : undefined;
    // A follow-up can itself be the starting point of a separate series.
    const seriesSummaryIds: string[] = [];
    if (canScheduleSeries && organizationId) {
      if (seriesSource?.user.organizationId === organizationId) seriesSummaryIds.push(seriesSource.id);
      if (_count?.seriesVisits) seriesSummaryIds.push(booking.id);
    }
    const { id: serviceId, userId: serviceProviderId, isVirtual, ...serviceType } = booking.serviceType;
    const canBookReturn = serviceType.isActive && serviceProviderId === booking.user.id
      && !booking.user.deactivatedAt && booking.user.role !== "RECEPTIONIST";
    return { ...booking, user, serviceType, ...checkoutOptions({ ...payment, paymentUrl, paymentRefId }, receipts.length > 0),
      ...(released && { status: "CANCELLED", paymentStatus: "FAILED", cancelReason: paymentExpiredReason }),
      ...(patientCancelledAt && { cancelledByPatient: true }),
      ...(clinicCancelledAt && { cancelledByClinic: true }),
      ...(owner && clinicCancelledAt && clinicCancelledByName && (clinicCancelledByRole === "OWNER" || clinicCancelledByRole === "STAFF") &&
        { clinicCancellation: { at: clinicCancelledAt, name: clinicCancelledByName, role: clinicCancelledByRole } }),
      canRequestDepositReview: access === "DESK" && !!organizationId && pending && !depositReviewRequest,
      ...(owner && { midtransRecoveryChecks: midtransRecoveryChecks.map(
        ({ attempt, scheduledFor, startedAt, outcome, needsReview }) => ({ attempt, scheduledFor, startedAt, outcome, needsReview })) }),
      ...(deadline && { midtransRecoveryReview: { deadline: deadline.toISOString() } }),
      ...(last?.reviewedAt && last.reviewedByName !== null && last.reviewNote !== null && {
        midtransRecoveryReview: { noReceiptDecision: {
          reviewedAt: last.reviewedAt, reviewedByName: last.reviewedByName, note: last.reviewNote,
        } },
      }),
      ...(request && { depositReviewRequest: {
        requestedByName: request.requestedByName, requestedAt: request.requestedAt,
        ...(owner && expired === "expired" && { deadline: (paymentDueAt ?? paymentExpiredAt)?.toISOString() }),
        ...(decision && { noReceiptDecision: {
          reviewedByName: decision.reviewedByName, reviewedAt: decision.reviewedAt, note: decision.note,
        } }),
        state: expired === "cancelled" && pendingDepositReceipt ? "cancelledPending" : expired ?? (pending ? "pending" :
          ["PARTIAL", "PAID"].includes(booking.paymentStatus) && receipts.some(r => r.source === "MIDTRANS") ? "received" : "closed"),
      } }),
      lifecycleJobs: booking.lifecycleJobs.flatMap(job => {
        if (job.channel !== "whatsapp" || job.state === "pending") return [job];
        return whatsappFollowUps.map(issue => {
          const { revision, handler } = handlingState(issue, retryActor ?? "", new Date());
          const blocked = handler && (!handler.mine || handler.expired);
          return { ...job, followUpId: issue.id, handledBy: blocked ? handler.name : undefined,
            followUpRevision: retryActor && !blocked ? revision : undefined };
        });
      }),
      amountRefunded, overpaymentReview: overpaymentReview ?? null,
      expiredDepositReview: expiredDepositReview ?? null,
      ...(owner && cashierCancellationReview && { cashierCancellationReview }),
      expiredDepositState: reviewState,
      ...(cashierRefundMethod && { cashierRefundMethod }),
      ...(midtrans && cashier && { mixedRefund: {
        midtrans: midtrans.amount - totalReceived(midtrans.refunds),
        cashier: cashier.amount - totalReceived(cashier.refunds),
      } }),
      canCloseOverpayment: owner && !overpaymentReview && canCloseOverpayment({ ...booking, midtransReviewReason, receipts }, amountRefunded),
      scheduleRevision: rescheduleCount, returnVisitServiceId: canBookReturn ? serviceId : null,
      ...(seriesSummaryIds.length > 0 && { seriesSummaryIds }),
      ...(canScheduleSeries && upcoming && booking.status === "CONFIRMED" && organizationId &&
        seriesSource?.user.organizationId === organizationId && { seriesSourceId: seriesSource.id }),
      ...(canScheduleSeries && canBookReturn && !isVirtual && ["CONFIRMED", "COMPLETED"].includes(booking.status) && {
        series: { ...seriesDefaults(booking.startTime), sourceVersion: updatedAt.toISOString() },
      }),
      canRescheduleAtDesk: upcoming && !booking.user.deactivatedAt,
      canTransferAtDesk: upcoming && Boolean(booking.user.deactivatedAt),
      date: toDatabaseDate(booking.startTime), amountReceived: totalReceived(receipts) };
  });
}

// A linked visit can be outside the current page or filters. Check both ends of the series.
export async function getSeriesVisitDetail(sourceId: string, visitId: string) {
  if (typeof sourceId !== "string" || !sourceId || typeof visitId !== "string" || !visitId) return null;
  const scope = await getDeskBookingFilter();
  if (!scope) return null;
  const [visit] = await findBookingRows({
    ...scope, id: visitId, seriesSource: { ...scope, id: sourceId },
  }, "asc", "DESK", undefined, prisma, undefined, true);
  return visit ?? null;
}

export async function retryDeliveryAction(id: string, channel: string, followUpId?: string, followUpRevision?: string) {
  const scope = await getDataScope();
  if (!scope || (channel !== "calendar" && channel !== "whatsapp")) return false;
  const retried = await retryBookingLifecycle(id, channel, scope.currentUserId, followUpId, followUpRevision);
  revalidatePath("/admin/bookings");
  return retried;
}

const depositRequestInput = z.object({
  bookingId: z.string().min(1).max(128), scheduleRevision: z.number().int().nonnegative(), dpAmount: z.number().int().positive(),
});

export async function requestDepositReviewAction(input: z.input<typeof depositRequestInput>) {
  const actorId = (await auth())?.user?.id;
  const parsed = depositRequestInput.safeParse(input);
  const unavailable = { success: false as const, error: "DP tidak dapat ditandai. Periksa kembali detail reservasi." };
  if (!actorId || !parsed.success) return unavailable;
  const { bookingId, scheduleRevision, dpAmount } = parsed.data;
  const accepted = await prisma.$transaction(async tx => {
    // Serialize with the cashier, webhook and other desk sessions. A login can outlive clinic membership.
    const [desk] = await tx.$queryRaw<{ name: string; organizationId: string }[]>`
      SELECT actor.name, actor.organization_id AS "organizationId" FROM bookings b
      JOIN users provider ON provider.id = b.user_id
      JOIN users actor ON actor.id = ${actorId} AND actor.organization_id = provider.organization_id
      WHERE b.id = ${bookingId} AND actor.role = 'RECEPTIONIST' AND actor.deactivated_at IS NULL
      FOR UPDATE OF b FOR SHARE OF actor, provider`;
    if (!desk) return false;
    const visit = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, select: {
      status: true, paymentGateway: true, paymentStatus: true, totalPrice: true, dpAmount: true, paymentDueAt: true,
      legacyPaymentReview: true, rescheduleCount: true, _count: { select: { receipts: true } },
      depositReviewRequest: { select: { organizationId: true } },
    } });
    if (visit.rescheduleCount !== scheduleRevision || visit.dpAmount !== dpAmount ||
        !pendingMidtransDeposit(visit, visit._count.receipts, new Date())) return false;
    if (visit.depositReviewRequest) return visit.depositReviewRequest.organizationId === desk.organizationId;
    await tx.depositReviewRequest.create({ data: {
      bookingId, organizationId: desk.organizationId, requestedById: actorId, requestedByName: desk.name,
    } });
    return true;
  });
  if (!accepted) return unavailable;
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/today");
  return { success: true as const };
}

type MidtransCheckResult =
  | { success: true; message: string; booking: BookingWithService }
  | { success: false; error: string; canCheckDana?: boolean };

export async function retryMidtransCheckoutAction(bookingId: string): Promise<
  { success: true; booking: BookingWithService; paymentPath: string; message: string } | { success: false; error: string }
> {
  try {
    const ownerId = (await auth())?.user?.id;
    if (!ownerId || typeof bookingId !== "string" || !bookingId || bookingId.length > 128) {
      return { success: false, error: "Reservasi Midtrans tidak ditemukan atau akses pemilik diperlukan." };
    }
    const paymentPath = await openBookingCheckout(bookingId, ownerId);
    const [booking] = await findBookingRows(ownerMidtransBookingFilter(bookingId, ownerId), "asc", "OWNER", ownerId);
    if (!booking?.hasActiveMidtransCheckout) return { success: false, error: "Status reservasi berubah. Muat ulang detail pembayaran." };
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true, booking, paymentPath, message: "Tautan pembayaran siap dibagikan kepada pasien." };
  } catch (error) {
    if (isBookingSlotConflict(error)) return { success: false, error: "Jadwal semula sudah terisi." };
    return { success: false, error: error instanceof PaymentActionError || error instanceof CalendarFeedError ? error.message :
      "Pembuatan tautan belum selesai. Periksa status Midtrans sebelum mencoba kembali." };
  }
}

export async function checkMidtransStatusAction(bookingId: string, danaTransactionId?: string): Promise<MidtransCheckResult> {
  try {
    const ownerId = (await auth())?.user?.id;
    if (!ownerId || typeof bookingId !== "string" || !bookingId || bookingId.length > 128) {
      return { success: false, error: "Reservasi Midtrans tidak ditemukan atau akses pemilik diperlukan." };
    }
    const where = ownerMidtransBookingFilter(bookingId, ownerId);
    const booking = await prisma.booking.findFirst({ where,
      select: { totalPrice: true, dpAmount: true, paymentDueAt: true, paymentRefId: true, user: { select: { organizationId: true } } },
    });
    if (!booking) return { success: false, error: "Reservasi Midtrans tidak ditemukan atau akses pemilik diperlukan." };
    const organizationId = booking.user.organizationId;
    const checked = await new MidtransProvider(organizationId).checkStatus(
      bookingId, booking.dpAmount || booking.totalPrice, danaTransactionId,
    );
    const actor = { ownerId, organizationId };
    let message: string;
    switch (checked.status) {
      case "NOT_FOUND":
        if (danaTransactionId === undefined && await clearReopenedDeskCheck(bookingId, ownerId, booking)) {
          message = "Transaksi tetap tidak ditemukan. Keputusan pemilik sebelumnya berlaku. Tanda pemeriksaan ulang dihapus.";
          break;
        }
        return { success: false, canCheckDana: true, error: "Transaksi belum ditemukan di Midtrans. Periksa riwayat transaksi atau coba lagi setelah pasien membayar." };
      case "REJECTED":
      case "IGNORED":
      case "UNAVAILABLE":
        return { success: false, error: "Status pembayaran belum dapat diverifikasi. Periksa detail transaksi di Midtrans, lalu coba lagi." };
      case "PAID":
        await recordMidtransPayment(bookingId, checked.amount, checked.receivedAt, actor);
        message = "Pembayaran Midtrans terverifikasi.";
        break;
      case "PENDING":
        message = "Midtrans masih menunggu penyelesaian pembayaran.";
        break;
      default: {
        const messages = {
          EXPIRED: "Transaksi di Midtrans sudah kedaluwarsa.",
          DENIED_OR_CANCELLED: "Midtrans melaporkan transaksi ditolak atau dibatalkan.",
          FAILED: "Midtrans melaporkan transaksi gagal.",
          REVIEW: "Transaksi Midtrans memerlukan peninjauan.",
          REFUND_NOTICE: "Midtrans melaporkan pengembalian. Cocokkan dengan bukti pengembalian pada kuitansi asal.",
        };
        message = messages[checked.status];
        await applyMidtransStatus(bookingId, checked.status, actor);
      }
    }
    const [fresh] = await findBookingRows({ AND: [where, { user: { organizationId } }] }, "asc", "OWNER", ownerId);
    if (!fresh) return { success: false, error: "Reservasi atau akses pemilik telah berubah. Muat ulang daftar reservasi." };
    if (fresh.paymentStatus === "REFUNDED" && !fresh.cashierRefundMethod) {
      message = "Dana sudah dikembalikan. Reservasi tetap dibatalkan.";
    } else if (checked.status === "PAID" && fresh.status === "CANCELLED") {
      message = "Pembayaran Midtrans tercatat pada reservasi yang dibatalkan. Tinjau penerimaan ini sebelum menyepakati jadwal baru.";
    }
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/reports");
    revalidatePath("/admin/today");
    revalidatePath("/admin/health");
    return { success: true, message, booking: fresh };
  } catch (error) {
    return { success: false, error: error instanceof PaymentActionError ? error.message :
      "Pemeriksaan belum selesai. Silakan cek status Midtrans kembali." };
  }
}

// ============================================================
// updateBookingStatus — Ubah status reservasi (RBAC)
// ============================================================

const updateStatusSchema = z.object({
  bookingId: z.string().min(1, "Booking ID wajib diisi."),
  scheduleRevision: z.string().regex(/^(0|[1-9]\d*)$/).transform(Number).pipe(z.int32().nonnegative()),
  status: z.enum(["CONFIRMED", "CANCELLED", "COMPLETED", "NO_SHOW"]),
  cancelReason: z.string().max(500).optional(),
});

export interface UpdateStatusResult {
  success: boolean;
  error: string | null;
}

const scheduleChanged = { success: false, scheduleChanged: true, error: "Jadwal reservasi berubah. Periksa jadwal terbaru sebelum memilih tindakan lagi." } as const;

export async function updateBookingStatus(
  formData: FormData
): Promise<UpdateStatusResult & { scheduleChanged?: true }> {
  try {
    const scope = await getDataScope();
    if (!scope) {
      return { success: false, error: "Sesi tidak valid. Silakan login ulang." };
    }

    const raw = {
      bookingId: formData.get("bookingId") as string,
      scheduleRevision: formData.get("scheduleRevision"),
      status: formData.get("status") as string,
      cancelReason: (formData.get("cancelReason") as string) || undefined,
    };

    const parsed = updateStatusSchema.safeParse(raw);
    if (!parsed.success) {
      if (parsed.error.issues.some(issue => issue.path[0] === "scheduleRevision")) return scheduleChanged;
      return {
        success: false,
        error: parsed.error.issues[0]?.message || "Data tidak valid.",
      };
    }

    const { bookingId, status, cancelReason, scheduleRevision } = parsed.data;
    const result = await prisma.$transaction(async tx => {
      if (!(await lockBookingForStaff(tx, bookingId, scope.currentUserId))) {
        return { success: false, error: "Reservasi tidak ditemukan atau akses telah berubah." };
      }
      // The receptionist may have moved the visit away and back to the original time.
      const booking = await tx.booking.findUniqueOrThrow({
        where: { id: bookingId },
        select: {
          status: true, startTime: true, rescheduleCount: true,
          dpAmount: true, totalPrice: true, paymentStatus: true, paymentGateway: true,
          paymentRefId: true, paymentDueAt: true, paymentExpiredAt: true,
          legacyPaymentReview: true, midtransReviewReason: true,
          receipts: { select: { amount: true, source: true, receivedAt: true, cashierMethod: true } },
          serviceType: { select: { isVirtual: true } },
        },
      });
      if (booking.rescheduleCount !== scheduleRevision) return scheduleChanged;
      if (booking.status === status) return { success: true, error: null };
      if (status === "CONFIRMED" && booking.status !== "PENDING") {
        return { success: false, error: "Hanya reservasi yang menunggu dapat dikonfirmasi." };
      }
      const closesVisit = status === "COMPLETED" || status === "NO_SHOW";
      if ((status === "CANCELLED" && booking.status !== "PENDING" && booking.status !== "CONFIRMED") ||
          (closesVisit && booking.status !== "CONFIRMED")) {
        return { success: false, error: "Status reservasi telah berubah. Muat ulang daftar reservasi." };
      }
      // Use the locked schedule and the clinic server's clock, even if the device clock is ahead.
      if (closesVisit && Date.now() < booking.startTime.getTime()) {
        return { success: false, error: "Kunjungan belum dimulai menurut jam klinik. Coba lagi saat jadwal dimulai." };
      }

      const depositReceived = booking.paymentStatus === "PARTIAL" && booking.dpAmount > 0 &&
        totalReceived(booking.receipts) >= booking.dpAmount;
      if (status === "CONFIRMED" && booking.totalPrice > 0 && booking.paymentStatus !== "PAID" && !depositReceived) {
        return { success: false, error: "Catat pembayaran atau verifikasi DP sebelum mengonfirmasi reservasi." };
      }

      // The authorization lock above also protects the actor's role and name.
      // The cancellation note is patient-facing and never identifies the actor.
      const actor = status === "CANCELLED" ? await tx.user.findUniqueOrThrow({
        where: { id: scope.currentUserId }, select: { id: true, name: true, role: true },
      }) : null;
      const requiresMeet = status === "CONFIRMED" && booking.serviceType.isVirtual;
      const updated = await tx.booking.updateMany({
        where: {
          // A stale cancellation must not replace a payment expiry with an ordinary cancellation.
          ...withinDepositWindow(),
          id: bookingId, status: booking.status, rescheduleCount: scheduleRevision,
          ...(status === "CONFIRMED" && { paymentStatus: booking.paymentStatus, serviceType: { isVirtual: booking.serviceType.isVirtual } }),
        },
        data: {
          status: requiresMeet ? "PENDING" : status,
          confirmationRequested: requiresMeet,
          ...((status === "CONFIRMED" || status === "CANCELLED") && { meetingUrl: null }),
          cancelReason: status === "CANCELLED" ? (cancelReason || null) : null,
          ...(actor && {
            clinicCancelledAt: new Date(), clinicCancelledById: actor.id, clinicCancelledByRole: actor.role,
            clinicCancelledByName: actor.name.trim() || (actor.role === "OWNER" ? "Pemilik" : "Praktisi"),
            paymentUrl: null, ...paymentOnCancellation(booking, "CLINIC_CANCELLED"),
          }),
        },
      });
      return updated.count === 1 ? { success: true, error: null }
        : { success: false, error: "Status reservasi atau akses telah berubah. Muat ulang daftar reservasi." };
    });
    if (!result.success) return result;

    revalidatePath("/admin/bookings");
    revalidatePath("/admin/today");
    revalidatePath("/admin/dashboard");

    return { success: true, error: null };
  } catch {
    return { success: false, error: "Terjadi kesalahan sistem." };
  }
}

// ============================================================
// markAsPaid — Admin marks booking as paid (cash at counter)
// ============================================================

export async function markAsPaidAction(bookingId: string, displayedBalance: number, method: CashierMethod): Promise<UpdateStatusResult> {
  return applyCashierAction(bookingId, { kind: "collect", amount: displayedBalance, method });
}

export async function reconcileLegacyPaymentAction(bookingId: string, decision: LegacyDecision, displayedReceived: number): Promise<UpdateStatusResult> {
  return applyCashierAction(bookingId, { kind: "reconcile", decision, amount: displayedReceived });
}

export async function closeOverpaymentAction(bookingId: string, note: string) {
  return closeReviewAction(bookingId, note, closeOverpayment);
}

export async function closeExpiredDepositAction(bookingId: string, note: string, displayedGross: number) {
  return closeReviewAction(bookingId, note, (id, actor, reason) => {
    if (!Number.isSafeInteger(displayedGross)) throw new PaymentActionError("Muat ulang dan periksa kembali seluruh kuitansi.");
    return closeExpiredDeposit(id, actor, reason, displayedGross);
  });
}

export async function closeMidtransRecoveryAction(bookingId: string, deadline: string, note: string) {
  return closeReviewAction(bookingId, note, (id, actor, reason) => closeMidtransRecovery(id, actor, reason, deadline));
}

export async function closeUnpaidDepositAction(bookingId: string, deadline: string, note: string) {
  return closeReviewAction(bookingId, note, (id, actor, reason) => closeUnpaidDeposit(id, actor, reason, deadline));
}

async function closeReviewAction(bookingId: string, note: string, close: typeof closeOverpayment): Promise<
  { success: true; booking: BookingWithService } | { success: false; error: string; booking?: BookingWithService }
> {
  try {
    const ownerId = (await auth())?.user?.id;
    if (!ownerId) return { success: false, error: "Masuk sebagai pemilik untuk menutup peninjauan." };
    let paymentNotice: string | undefined;
    try {
      await close(bookingId, ownerId, note);
    } catch (error) {
      if (!(error instanceof DepositReceivedError)) throw error;
      paymentNotice = error.message;
    }
    revalidatePath("/admin/today");
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    revalidatePath("/admin/reports");
    revalidatePath("/admin/health");
    const [booking] = await findBookingRows(ownerBookingFilter(bookingId, ownerId), "asc", "OWNER", ownerId);
    if (!booking) return { success: false, error: "Akses reservasi berubah. Muat ulang daftar reservasi." };
    if (paymentNotice) return { success: false, error: paymentNotice, booking };
    return { success: true, booking };
  } catch (error) {
    return { success: false, error: error instanceof PaymentActionError ? error.message :
      "Hasil peninjauan belum dapat dipastikan. Periksa kembali detail reservasi." };
  }
}

async function applyCashierAction(bookingId: string, action: { kind: "collect"; amount: number; method: CashierMethod } | { kind: "reconcile"; decision: LegacyDecision; amount: number }): Promise<UpdateStatusResult> {
  try {
    const scope = await getDataScope();
    if (!scope) return { success: false, error: "Unauthorized" };

    if (action.kind === "collect") await recordCashBalance(bookingId, scope.currentUserId, action.amount, action.method);
    else await reconcileLegacyPayment(bookingId, scope.currentUserId, action.decision, action.amount);
    revalidatePath("/admin/reports");
    revalidatePath("/admin/bookings");
    revalidatePath("/admin/dashboard");
    return { success: true, error: null };
  } catch (error) {
    return { success: false, error: error instanceof PaymentActionError ? error.message : "Terjadi kesalahan sistem." };
  }
}

// ============================================================
// getDashboardStats — Statistik dashboard real-time (RBAC)
// ============================================================

export interface DashboardStats {
  pendingCount: number;
  missingCheckoutCount: number;
  paymentReviewCount: number;
  todayCount: number;
  completedThisWeek: number;
}

export async function getDashboardStats(): Promise<DashboardStats> {
  const scope = await getDashboardScope();
  if (!scope) throw new Error("Unauthorized");

  const now = new Date();
  const weekStart = startOfWeek(now, { weekStartsOn: 1 });
  const weekEnd = endOfWeek(now, { weekStartsOn: 1 });

  const [pendingCount, todayCount, completedThisWeek, missingCheckoutCount, paymentReviewCount] =
    await Promise.all([
      // Reservasi PENDING — scope by role
      prisma.booking.count({
        where: { ...scope.userFilter, status: "PENDING" },
      }),
      // Jadwal hari ini (PENDING + CONFIRMED)
      prisma.booking.count({
        where: {
          ...scope.userFilter,
          startTime: bookingDayRange(now),
          status: { in: ["PENDING", "CONFIRMED"] },
        },
      }),
      // Selesai minggu ini
      prisma.booking.count({
        where: {
          ...scope.userFilter,
          status: "COMPLETED",
          updatedAt: { gte: weekStart, lte: weekEnd },
        },
      }),
      scope.role === "OWNER" ? prisma.booking.count({ where: missingMidtransCheckoutFilter(scope.currentUserId, now) }) : 0,
      scope.role === "OWNER" ? prisma.booking.count({ where: { ...scope.userFilter, ...ownerPaymentReviewFilter } }) : 0,
    ]);

  return { pendingCount, todayCount, completedThisWeek, missingCheckoutCount, paymentReviewCount };
}

// ============================================================
// getTodayBookings — Booking hari ini untuk dashboard (RBAC)
// ============================================================

export async function getTodayBookings(): Promise<BookingWithService[]> {
  const scope = await getDashboardScope();
  if (!scope) throw new Error("Unauthorized");

  const now = new Date();

  return findBookingRows({
    ...scope.userFilter,
    startTime: bookingDayRange(now),
    status: { in: ["PENDING", "CONFIRMED"] },
  }, "asc", scope.role, scope.currentUserId);
}
