import { createHash } from "node:crypto";
import { auth } from "./auth";
import { bookingDayRange } from "./booking-date";
import { readDeskOpenings } from "./desk-openings";
import { handlingState, notificationFields } from "./notification-handling";
import { pageWindow } from "./pagination";
import { cancellationReason, hasFullCashierReceipt, hasMidtransCashierPayment, openDepositRequest, pastDepositDeadline, pendingMidtransDeposit, withinDepositWindow } from "./payment/deposit-hold";
import { expiredDepositState } from "./payment/overpayment";
import { totalReceived } from "./payment/receipts";
import { prisma } from "./prisma";
import { getDeskBookingFilter } from "./rbac";

export type TodaySnapshot = NonNullable<Awaited<ReturnType<typeof readDeskToday>>>;

export async function readDeskToday(pages?: { previous: number; upcoming: number }) {
  const [session, scope] = await Promise.all([auth(), getDeskBookingFilter()]);
  const actor = session?.user;
  if (!actor?.id || !scope) return null;
  const now = new Date();
  const day = bookingDayRange(now);
  const message = (m: Parameters<typeof handlingState>[0]) => {
    const { handler } = handlingState(m, actor.id, now);
    return {
      id: m.id, start: +m.booking.startTime, patient: m.booking.patientName, practitioner: m.booking.user.name,
      reminder: m.kind === "reminder", cancelled: m.booking.status === "CANCELLED",
      handler: handler && !handler.expired ? handler.name : null,
      expiresAt: handler && !handler.expired ? +handler.expiresAt : null,
      mine: !!handler?.mine && !handler.expired, expired: !!handler?.expired,
    };
  };
  // Keep calendar feed requests outside the database transaction. A dashboard
  // refresh must not expire holds, claim a case or change delivery state.
  const [{ bookings, messages, otherCount, handoff }, availability] = await Promise.all([
    prisma.$transaction(async tx => {
      const bookings = await tx.booking.findMany({
        // Expired and cancelled bookings can receive money on another day.
        // A desk request and the receipt still belong to one booking and one task.
        where: { ...scope, OR: [
          { startTime: day, ...withinDepositWindow(), status: { in: ["PENDING", "CONFIRMED"] } },
          ...(actor.role === "OWNER" ? [
            { status: "CANCELLED", paymentStatus: "REVIEW", paymentGateway: "MIDTRANS",
              midtransReviewReason: "EXPIRED_DEPOSIT" },
            { status: "CANCELLED", paymentStatus: "REVIEW", paymentGateway: "MIDTRANS",
              midtransReviewReason: "PATIENT_CANCELLED", patientCancelledAt: { not: null } },
            { status: "CANCELLED", paymentStatus: "REVIEW", paymentGateway: "MIDTRANS",
              midtransReviewReason: "CLINIC_CANCELLED", clinicCancelledAt: { not: null } },
            { status: "CANCELLED", paymentStatus: "REVIEW", paymentGateway: null, paymentRefId: null,
              paymentDueAt: null, paymentExpiredAt: null, midtransReviewReason: null, legacyPaymentReview: false },
          ] as const : []),
          { status: { in: ["PENDING", "CANCELLED"] }, paymentStatus: { in: ["UNPAID", "FAILED", "REVIEW"] },
            paymentGateway: "MIDTRANS", depositReviewRequest: { isNot: null } },
        ] },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        select: {
          id: true, startTime: true, endTime: true, patientName: true, status: true,
          user: { select: { id: true, name: true, organizationId: true } }, serviceType: { select: { name: true } },
          paymentGateway: true, paymentRefId: true, paymentStatus: true, dpAmount: true, totalPrice: true,
          paymentDueAt: true, paymentExpiredAt: true, patientCancelledAt: true, clinicCancelledAt: true,
          cancelReason: true, midtransReviewReason: true, legacyPaymentReview: true,
          depositReviewRequest: { select: { requestedByName: true, organizationId: true,
            decisions: { select: { deadline: true } } } },
          receipts: { select: { amount: true, source: true, receivedAt: true, cashierMethod: true,
            refunds: { select: { amount: true } } } },
        },
      });
      const open = (startTime: { lt?: Date; gte?: Date }) =>
        ({ reviewedAt: null, booking: { ...scope, startTime } });
      const orderBy = [{ booking: { startTime: "asc" } }, { openedAt: "asc" }, { id: "asc" }] as const;
      const messages = await tx.whatsAppFollowUp.findMany({
        where: open(day), select: notificationFields, orderBy: [...orderBy],
      });
      // Keep the regular polling payload small. Only fetch other dates when the shift dialog is open.
      if (!pages) {
        const otherCount = await tx.whatsAppFollowUp.count({
          where: { reviewedAt: null, booking: { ...scope, NOT: { startTime: day } } },
        });
        return { bookings, messages, otherCount, handoff: null };
      }
      const group = async (period: keyof typeof pages) => {
        const where = open(period === "previous" ? { lt: day.gte } : { gte: day.lt });
        const total = await tx.whatsAppFollowUp.count({ where });
        const { page, pageCount, take, skip } = pageWindow(total, pages[period]);
        const rows = total ? await tx.whatsAppFollowUp.findMany({
          where, select: notificationFields, orderBy: [...orderBy], skip, take,
        }) : [];
        return { total, page, pageCount, items: rows.map(message) };
      };
      const previous = await group("previous");
      const upcoming = await group("upcoming");
      return { bookings, messages, otherCount: previous.total + upcoming.total, handoff: { previous, upcoming } };
    }, { isolationLevel: "RepeatableRead" }),
    actor.organizationId ? readDeskOpenings(actor.id, actor.organizationId, now)
      : { openings: [], availabilityUnknown: false },
  ]);
  const visits = [];
  const depositTasks = [];
  for (const v of bookings) {
    const scheduledToday = v.startTime >= day.gte && v.startTime < day.lt;
    const pendingDeposit = pendingMidtransDeposit(v, v.receipts.length, now);
    const summary = { id: v.id, start: +v.startTime, patient: v.patientName, practitioner: v.user.name };
    const request = v.depositReviewRequest?.organizationId === v.user.organizationId ? v.depositReviewRequest : null;
    const cancellation = cancellationReason(v);
    const offline = actor.role === "OWNER" && cancellation && v.paymentStatus === "REVIEW" && hasFullCashierReceipt(v);
    // Match the owner's booking detail. A deadline alone is not evidence of a payment.
    const latePayment = actor.role === "OWNER" && v.midtransReviewReason === "EXPIRED_DEPOSIT" &&
      expiredDepositState(v) !== null;
    const requested = request || cancellation
      ? openDepositRequest(v, v.receipts.length, now, request?.decisions ?? []) : null;
    const followUp = latePayment ? "late" : offline ? "cancelled" : requested;
    const released = v.status === "CANCELLED" || (v.paymentGateway === "MIDTRANS" && pastDepositDeadline(v, v.receipts.length, now));
    if (scheduledToday && !released) visits.push({ ...summary, end: +v.endTime, practitionerId: v.user.id,
      service: v.serviceType.name, status: v.status, pendingDeposit });
    if (followUp || (pendingDeposit && (scheduledToday || request))) {
      const mixed = followUp === "cancelled" && v.receipts.length === 2;
      // A checkout on the booking is not evidence that the deposit arrived.
      const awaitingDeposit = followUp === "cancelled" && v.receipts.length === 1 && hasMidtransCashierPayment(v);
      const cashierMethod = actor.role === "OWNER" && (offline || awaitingDeposit) ? v.receipts[0].cashierMethod : null;
      const gross = totalReceived(v.receipts);
      depositTasks.push({ ...summary, requestedByName: request?.requestedByName ?? null,
        dpAmount: v.dpAmount || v.totalPrice, today: scheduledToday,
        ...((mixed || awaitingDeposit) && actor.role !== "OWNER" && { showDepositOnly: true }),
        ...(cashierMethod && { cashierMethod }),
        ...(latePayment && gross === v.totalPrice && { fullPayment: true }),
        ...((latePayment || mixed || cashierMethod) && actor.role === "OWNER" && {
          refund: { gross, remaining: gross - totalReceived(v.receipts.flatMap(r => r.refunds)) },
        }),
        ...(v.clinicCancelledAt && { cancelledByClinic: true }),
        state: (cancellation && followUp === "expired") || (awaitingDeposit && actor.role !== "OWNER")
          ? "cancelledPending" : followUp ?? "pending" } as const);
    }
  }
  return {
    viewer: createHash("sha256").update(JSON.stringify([actor.id, actor.role, actor.organizationId])).digest("hex"),
    now: +now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, owner: actor.role === "OWNER",
    visits, depositTasks, messages: messages.map(message), otherCount, handoff,
    dayStart: +day.gte, dayEnd: +day.lt,
    ...availability,
  };
}
