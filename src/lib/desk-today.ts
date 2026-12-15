import { createHash } from "node:crypto";
import { auth } from "./auth";
import { bookingDayRange } from "./booking-date";
import { readDeskOpenings } from "./desk-openings";
import { handlingState, notificationFields } from "./notification-handling";
import { pageWindow } from "./pagination";
import { withinDepositWindow } from "./payment/deposit-hold";
import { prisma } from "./prisma";
import { getDeskBookingFilter } from "./rbac";

export type TodaySnapshot = NonNullable<Awaited<ReturnType<typeof readDeskToday>>>;

export async function readDeskToday() {
  const [session, scope] = await Promise.all([auth(), getDeskBookingFilter()]);
  const actor = session?.user;
  if (!actor?.id || !scope) return null;
  const now = new Date();
  const day = bookingDayRange(now);
  const today = { ...scope, startTime: day };
  // Keep calendar feed requests outside the database transaction. A dashboard
  // refresh must not expire holds, claim a case or change delivery state.
  const [[visits, earlier, messages], availability] = await Promise.all([
    prisma.$transaction([
      prisma.booking.findMany({
        where: { ...today, ...withinDepositWindow(), status: { in: ["PENDING", "CONFIRMED"] } },
        orderBy: [{ startTime: "asc" }, { id: "asc" }],
        select: {
          id: true, startTime: true, endTime: true, patientName: true, status: true,
          user: { select: { id: true, name: true } }, serviceType: { select: { name: true } },
          paymentGateway: true, paymentStatus: true, dpAmount: true, totalPrice: true,
          _count: { select: { receipts: true } },
        },
      }),
      // The open queue includes older visits and unresolved cancellations.
      // Use the same ordering as readNotifications for links to its unfiltered pages.
      prisma.whatsAppFollowUp.count({
        where: { reviewedAt: null, booking: { ...scope, startTime: { lt: day.gte } } },
      }),
      prisma.whatsAppFollowUp.findMany({
        where: { reviewedAt: null, booking: today }, select: notificationFields,
        orderBy: [{ booking: { startTime: "asc" } }, { openedAt: "asc" }, { id: "asc" }],
      }),
    ], { isolationLevel: "RepeatableRead" }),
    actor.organizationId ? readDeskOpenings(actor.id, actor.organizationId, now)
      : { openings: [], availabilityUnknown: false },
  ]);
  const { take } = pageWindow(earlier + messages.length, 1);
  return {
    viewer: createHash("sha256").update(JSON.stringify([actor.id, actor.role, actor.organizationId])).digest("hex"),
    now: +now, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, owner: actor.role === "OWNER",
    visits: visits.map(v => ({
      id: v.id, start: +v.startTime, end: +v.endTime, patient: v.patientName,
      practitioner: v.user.name, practitionerId: v.user.id, service: v.serviceType.name, status: v.status,
      pendingDeposit: v.paymentGateway === "MIDTRANS" && v.status === "PENDING" && v.paymentStatus === "UNPAID" &&
        v.dpAmount > 0 && v.dpAmount < v.totalPrice && v._count.receipts === 0,
    })),
    messages: messages.map((m, index) => {
      const { handler } = handlingState(m, actor.id, now);
      return {
        id: m.id, start: +m.booking.startTime, patient: m.booking.patientName, practitioner: m.booking.user.name,
        reminder: m.kind === "reminder", cancelled: m.booking.status === "CANCELLED",
        handler: handler && !handler.expired ? handler.name : null,
        mine: !!handler?.mine && !handler.expired, expired: !!handler?.expired,
        page: Math.floor((earlier + index) / take) + 1,
      };
    }),
    ...availability,
  };
}
