import { Prisma } from "@prisma/client";
import type { ReminderStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { normalizeReminderPhone } from "./reminder-phone";
import { clinicReminderConfig, reminderConfigFields, sendBookingReminder, WhatsAppDeliveryUncertainError, WhatsAppRateLimitError } from "./whatsapp";

const lateWindowMs = 60 * 60_000;
const retryMinutes = [1, 5];
type Claim = { bookingId: string; claimId: string | null };

async function claimReminder(bookingId?: string) {
  // Commit the send intent before touching the gateway. A process that dies
  // after this point cannot safely assume the remote message was rejected.
  const [job] = await prisma.$queryRaw<Claim[]>`
    WITH candidate AS (
      SELECT booking_id, status FROM booking_reminders
      WHERE ((status = 'SCHEDULED' AND scheduled_for <= CURRENT_TIMESTAMP AND next_attempt_at <= CURRENT_TIMESTAMP)
        OR (status = 'SENDING' AND claimed_at < CURRENT_TIMESTAMP - INTERVAL '2 minutes'))
        ${bookingId ? Prisma.sql`AND booking_id = ${bookingId}` : Prisma.empty}
      ORDER BY next_attempt_at, booking_id LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE booking_reminders r SET
      status = CASE WHEN c.status = 'SENDING' THEN 'FAILED' ELSE 'SENDING' END::"ReminderStatus",
      claim_id = CASE WHEN c.status = 'SCHEDULED' THEN gen_random_uuid() END,
      claimed_at = CASE WHEN c.status = 'SCHEDULED' THEN CURRENT_TIMESTAMP END,
      attempts = r.attempts + CASE WHEN c.status = 'SCHEDULED' THEN 1 ELSE 0 END,
      failure_reason = CASE WHEN c.status = 'SENDING' THEN 'delivery_unknown' END
    FROM candidate c WHERE r.booking_id = c.booking_id
    RETURNING r.booking_id AS "bookingId", r.claim_id AS "claimId"`;
  return job;
}

export async function dispatchNextBookingReminder(bookingId?: string): Promise<boolean> {
  if (process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED === "true" || process.env.NEXCAL_REMINDER_DELIVERY_DISABLED === "true") return false;
  const claim = await claimReminder(bookingId);
  if (!claim) return false;
  if (!claim.claimId) return true;
  const { bookingId: id, claimId } = claim;

  await prisma.$transaction(async tx => {
    // Match the settings and reschedule write order: practice, user, booking,
    // reminder. Hold these locks across the bounded send so a committed
    // cancellation or withdrawal cannot be followed by a stale message.
    await tx.$queryRaw`SELECT o.id FROM organizations o JOIN bookings b ON b.whatsapp_reminder_organization_id = o.id
      WHERE b.id = ${id} FOR SHARE OF o`;
    await tx.$queryRaw`SELECT u.id FROM users u JOIN bookings b ON b.user_id = u.id WHERE b.id = ${id} FOR SHARE OF u`;
    await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${id} FOR SHARE`;
    const locked = await tx.$queryRaw<{ booking_id: string }[]>`SELECT booking_id FROM booking_reminders
      WHERE booking_id = ${id} AND status = 'SENDING' AND claim_id = ${claimId}::uuid FOR UPDATE`;
    if (!locked.length) return;

    const reminder = await tx.bookingReminder.findUniqueOrThrow({
      where: { bookingId: id },
      select: { scheduledFor: true, attempts: true, booking: { select: {
        status: true, startTime: true, patientPhone: true, whatsappReminderOptIn: true, whatsappReminderOrganizationId: true,
        user: { select: { organizationId: true, organization: { select: { ...reminderConfigFields, name: true } } } },
      } } },
    });
    const { booking } = reminder;
    const finish = (status: ReminderStatus, failureReason: string | null = null, nextAttemptAt?: Date) => {
      const sentAt = status === "SENT" ? new Date() : null;
      return tx.bookingReminder.update({ where: { bookingId: id }, data: {
        status, failureReason, claimId: null, claimedAt: null, nextAttemptAt, sentAt,
        ...(sentAt && { lastSentFor: booking.startTime, lastSentAt: sentAt }),
      } });
    };
    if (!booking.whatsappReminderOptIn || booking.status !== "CONFIRMED" || booking.user.organizationId !== booking.whatsappReminderOrganizationId) {
      await finish("CANCELLED");
      return;
    }
    const now = Date.now();
    if (+booking.startTime <= now || now - +reminder.scheduledFor > lateWindowMs) {
      await finish("SKIPPED", "window_passed");
      return;
    }
    const org = booking.user.organization;
    const config = clinicReminderConfig(org);
    if (!org || !config) {
      await finish("FAILED", "not_configured");
      return;
    }
    const recipient = normalizeReminderPhone(booking.patientPhone);
    if (!recipient) {
      await finish("FAILED", "invalid_phone");
      return;
    }
    try {
      await sendBookingReminder(recipient, booking.startTime, org.name, config);
    } catch (error) {
      const wait = retryMinutes[reminder.attempts - 1];
      if (error instanceof WhatsAppRateLimitError && wait !== undefined) {
        await finish("SCHEDULED", null, new Date(now + wait * 60_000));
      } else {
        await finish("FAILED", error instanceof WhatsAppDeliveryUncertainError ? "delivery_unknown" : "provider_rejected");
      }
      return;
    }
    // If persisting success fails, the committed SENDING intent remains.
    // Its expiry becomes delivery_unknown; a second transport is never tried.
    await finish("SENT");
  }, { maxWait: 5_000, timeout: 20_000 });
  return true;
}

const runtime = globalThis as typeof globalThis & { nexcalReminderWorker?: boolean };

export function startBookingReminderWorker() {
  if (runtime.nexcalReminderWorker) return;
  runtime.nexcalReminderWorker = true;
  let stopped = false;
  let timer: NodeJS.Timeout;
  async function poll() {
    let processed = 0;
    try {
      while (!stopped && processed < 10 && await dispatchNextBookingReminder()) processed++;
    } catch {
      console.error("[Reminders] Queue unavailable. Will check again.");
    }
    if (!stopped) timer = setTimeout(poll, processed === 10 ? 100 : 30_000).unref();
  }
  function stop() { stopped = true; clearTimeout(timer); }
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  timer = setTimeout(poll, 1000).unref();
}
