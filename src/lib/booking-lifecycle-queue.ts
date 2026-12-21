import { format } from "date-fns";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma";
import { reconcileBookingCalendar } from "./gcal";
import { sendLifecycleWhatsApp, WhatsAppDeliveryUncertainError } from "./whatsapp";
import { normalizeReminderPhone } from "./reminder-phone";
import { paymentAllowsMeeting } from "./payment/receipts";
import { lockBookingForStaff } from "./booking-authorization";
import { handlingState, notificationFields } from "./notification-handling";

type Channel = "calendar" | "whatsapp";
type Job = {
  bookingId: string;
  channel: Channel;
  kind: string;
  revision: number;
  attempts: number;
  leaseId: string | null;
  state: string;
};

const transports = { calendar: reconcileBookingCalendar, whatsapp: sendLifecycleWhatsApp };
const retryMinutes = [1, 5, 30, 120];
const maxAttempts = retryMinutes.length + 1;

export async function queueBookingReceived(tx: Prisma.TransactionClient, bookingId: string) {
  await tx.bookingLifecycleJob.create({ data: { bookingId, channel: "whatsapp", kind: "received" } });
}

export async function retryBookingLifecycle(bookingId: string, channel: Channel, actorId: string, followUpId?: string, followUpRevision?: string) {
  return prisma.$transaction(async tx => {
    if (!(await lockBookingForStaff(tx, bookingId, actorId))) return false;
    if (channel === "whatsapp") {
      if (!z.string().uuid().safeParse(followUpId).success || typeof followUpRevision !== "string") return false;
      // The visit lock serializes this with all handling actions. A claim and
      // subsequent release must still invalidate a retry from an old tab.
      const issue = await tx.whatsAppFollowUp.findFirst({
        where: { id: followUpId, bookingId, kind: { not: "reminder" }, reviewedAt: null }, select: notificationFields,
      });
      if (!issue) return false;
      const { revision, handler } = handlingState(issue, actorId, new Date());
      if (revision !== followUpRevision || (handler && (!handler.mine || handler.expired))) return false;
    }
    const changed = await tx.bookingLifecycleJob.updateMany({
      where: { bookingId, channel, state: "failed",
        ...(channel === "whatsapp" && { booking: { whatsappFollowUps: { some: { id: followUpId, kind: { not: "reminder" }, reviewedAt: null } } } }) },
      data: { state: "pending", attempts: 0, nextAttemptAt: new Date(), reason: null },
    });
    return changed.count === 1;
  });
}

async function claim(bookingId?: string) {
  // A WhatsApp worker can die between handing the request to MultiWA and
  // recording success. Reclaiming that particular revision could send twice.
  const [job] = await prisma.$queryRaw<Job[]>`
    WITH candidate AS (
      SELECT booking_id, channel,
             channel = 'whatsapp' AND sending_revision IS NOT DISTINCT FROM revision AS uncertain,
             attempts >= ${maxAttempts} AS exhausted
        FROM booking_lifecycle_jobs
       WHERE state = 'pending' AND next_attempt_at <= CURRENT_TIMESTAMP
         AND (lease_until IS NULL OR lease_until <= CURRENT_TIMESTAMP)
         ${bookingId ? Prisma.sql`AND booking_id = ${bookingId}` : Prisma.empty}
       ORDER BY next_attempt_at, booking_id, channel
       LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE booking_lifecycle_jobs j SET
      state = CASE WHEN c.uncertain THEN 'attention' WHEN c.exhausted THEN 'failed' ELSE 'pending' END,
      reason = CASE WHEN c.uncertain THEN 'delivery_unknown' WHEN c.exhausted THEN j.channel || '_unavailable' END,
      lease_id = CASE WHEN NOT (c.uncertain OR c.exhausted) THEN gen_random_uuid() END,
      lease_until = CASE WHEN NOT (c.uncertain OR c.exhausted) THEN CURRENT_TIMESTAMP + interval '2 minutes' END,
      attempts = j.attempts + CASE WHEN c.uncertain OR c.exhausted THEN 0 ELSE 1 END,
      sending_revision = NULL
    FROM candidate c WHERE j.booking_id = c.booking_id AND j.channel = c.channel
    RETURNING j.booking_id AS "bookingId", j.channel, j.kind, j.state, j.revision,
              j.attempts, j.lease_id AS "leaseId"`;
  return job;
}

function ownership(job: Job) {
  return { bookingId: job.bookingId, channel: job.channel, revision: job.revision, leaseId: job.leaseId, state: "pending" };
}

async function finish(job: Job, state: "pending" | "done" | "failed" | "attention", reason: string | null = null) {
  const wait = state === "pending" ? retryMinutes[job.attempts - 1] : undefined;
  const changed = await prisma.bookingLifecycleJob.updateMany({
    where: ownership(job),
    data: {
      state: state === "pending" && wait === undefined ? "failed" : state,
      reason, leaseId: null, leaseUntil: null, sendingRevision: null,
      ...(wait !== undefined && { nextAttemptAt: new Date(Date.now() + wait * 60_000) }),
    },
  });
  if (!changed.count) {
    // A new revision inherited this lease so its work could not overtake ours.
    await prisma.bookingLifecycleJob.updateMany({
      where: { bookingId: job.bookingId, channel: job.channel, leaseId: job.leaseId },
      data: { leaseId: null, leaseUntil: null, sendingRevision: null },
    });
  }
}

const details = {
  select: {
    id: true, status: true, paymentStatus: true, totalPrice: true, dpAmount: true,
    receipts: { select: { amount: true } }, confirmationRequested: true,
    startTime: true, endTime: true, patientName: true, patientPhone: true, managementToken: true,
    meetingUrl: true, googleEventGrantId: true, googleEventId: true, cancelReason: true,
    userId: true, user: { select: { name: true, organizationId: true, clinicName: true, googleCalendarGrantId: true } },
    serviceType: { select: { name: true } },
  },
} satisfies Prisma.BookingDefaultArgs;
type Booking = Prisma.BookingGetPayload<typeof details>;

function mayConfirm(booking: Booking) {
  return booking.status === "PENDING" && booking.confirmationRequested && paymentAllowsMeeting(booking);
}

async function deliverCalendar(job: Job, booking: Booking, send: typeof reconcileBookingCalendar) {
  if (job.kind === "legacy") return finish(job, "attention", "legacy_calendar");
  if (job.kind === "prepare" && !mayConfirm(booking)) return finish(job, "failed", "payment_review");
  const grantId = booking.user.googleCalendarGrantId;
  if (booking.googleEventGrantId && grantId !== booking.googleEventGrantId) {
    return finish(job, "attention", "calendar_relinked");
  }
  if (!booking.googleEventId) return finish(job, "attention", "legacy_calendar");
  if (!booking.googleEventGrantId) {
    // Only a pending virtual appointment can opt in to a newly linked calendar.
    if (job.kind !== "prepare") return finish(job, "done");
    if (!grantId) return finish(job, "failed", "calendar_unlinked");
    const bound = await prisma.booking.updateMany({
      where: { id: booking.id, confirmationRequested: true, status: "PENDING", googleEventGrantId: null,
        user: { googleCalendarGrantId: grantId }, lifecycleJobs: { some: ownership(job) } },
      data: { googleEventGrantId: grantId },
    });
    if (!bound.count) return finish(job, "pending", "calendar_unavailable");
  }
  if (!grantId) return finish(job, "failed", "calendar_unlinked");
  const cancelling = job.kind === "cancelled";
  const isVirtual = job.kind === "prepare" || Boolean(booking.meetingUrl);
  const { meetingUrl } = await send({
    userId: booking.userId, organizationId: booking.user.organizationId, grantId,
    eventId: booking.googleEventId, revision: job.revision, startTime: booking.startTime, endTime: booking.endTime,
    operation: cancelling ? "delete" : "upsert", isVirtual,
  });
  if (cancelling || !isVirtual) return finish(job, "done");
  if (!meetingUrl) return finish(job, "pending", "calendar_unavailable");

  // Match slot allocation's provider-before-booking lock order. Recheck the
  // receipt ledger, queue revision and OAuth grant after the remote call.
  const saved = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${booking.userId} FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${booking.id} FOR UPDATE`;
    await tx.$queryRaw`SELECT booking_id FROM booking_lifecycle_jobs
      WHERE booking_id = ${job.bookingId} AND channel = ${job.channel} FOR UPDATE`;
    const latest = await tx.booking.findFirst({
      where: { id: booking.id, lifecycleJobs: { some: { ...ownership(job), leaseUntil: { gt: new Date() } } } }, ...details,
    });
    if (!latest) return false;
    if (latest.user.googleCalendarGrantId !== grantId) throw new Error("Calendar connection changed");
    if (job.kind === "prepare" && !mayConfirm(latest)) throw new Error("Confirmation conditions changed");
    await tx.booking.update({
      where: { id: booking.id },
      data: { meetingUrl, ...(job.kind === "prepare" && { status: "CONFIRMED", confirmationRequested: false }) },
    });
    await tx.bookingLifecycleJob.updateMany({
      where: ownership(job), data: { state: "done", reason: null, leaseId: null, leaseUntil: null },
    });
    return true;
  });
  if (!saved) await finish(job, "pending", "calendar_unavailable");
}

async function deliverWhatsApp(job: Job, booking: Booking, send: typeof sendLifecycleWhatsApp) {
  const kind = job.kind;
  if (kind !== "received" && kind !== "confirmed" && kind !== "rescheduled" && kind !== "cancelled") return finish(job, "done");
  const valid = kind === "received" ? booking.status === "PENDING"
    : kind === "confirmed" ? booking.status === "CONFIRMED"
    : kind === "cancelled" ? booking.status === "CANCELLED"
    : booking.status === "PENDING" || booking.status === "CONFIRMED";
  if (!valid) return finish(job, "done");
  // Older bookings may predate phone validation. Hold them before recording
  // a send attempt or building a message with the private management link.
  if (!normalizeReminderPhone(booking.patientPhone)) return finish(job, "attention", "invalid_phone");
  const sending = await prisma.bookingLifecycleJob.updateMany({
    where: { ...ownership(job), leaseUntil: { gt: new Date() } }, data: { sendingRevision: job.revision },
  });
  if (!sending.count) return finish(job, "pending", "whatsapp_unavailable");
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const info = {
    patientName: booking.patientName, patientPhone: booking.patientPhone, serviceName: booking.serviceType.name,
    providerName: booking.user.name,
    date: booking.startTime, startTime: format(booking.startTime, "HH:mm"), status: booking.status,
    duration: Math.round((+booking.endTime - +booking.startTime) / 60_000),
    clinicName: booking.user.clinicName ?? undefined, organizationId: booking.user.organizationId,
    manageUrl: new URL("/booking/manage/" + encodeURIComponent(booking.managementToken), appUrl).href,
    isVirtual: Boolean(booking.meetingUrl) || booking.confirmationRequested,
  };
  try {
    await send(kind, info, booking.cancelReason ?? undefined);
  } catch (error) {
    if (error instanceof WhatsAppDeliveryUncertainError) return finish(job, "attention", "delivery_unknown");
    return finish(job, "pending", "whatsapp_unavailable");
  }
  await finish(job, "done");
}

// Dependency injection and a booking filter let integration tests run against
// real SQL locks with isolated records and zero requests to external providers.
export async function dispatchNextBookingLifecycle(delivery = transports, bookingId?: string) {
  if (process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED === "true") return false;
  const job = await claim(bookingId);
  if (!job) return false;
  if (!job.leaseId) return true;
  const booking = await prisma.booking.findFirst({
    where: { id: job.bookingId, lifecycleJobs: { some: ownership(job) } }, ...details,
  });
  if (!booking || job.kind === "skip") {
    await finish(job, "done");
    return true;
  }
  // Keep persistence errors outside transport failure classification: if an
  // acknowledged WhatsApp send cannot be recorded, the lease signals ambiguity.
  if (job.channel === "whatsapp") {
    await deliverWhatsApp(job, booking, delivery.whatsapp);
  } else {
    try { await deliverCalendar(job, booking, delivery.calendar); }
    catch { await finish(job, "pending", "calendar_unavailable"); }
  }
  return true;
}
