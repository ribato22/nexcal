import { subMinutes } from "date-fns";
import { readBackupHealth, readRecoveryHealth } from "./backup-health";
import { ownerPaymentReviewFilter } from "./payment/deposit-hold";
import { getMidtransConfig } from "./payment/midtrans-config";
import { prisma } from "./prisma";
import { clinicReminderConfig, reminderConfigFields } from "./whatsapp";

// Never pass the organization, grants, raw delivery errors or patient details to the page.
export async function readClinicHealth(actorId: string) {
  const owner = await prisma.user.findFirst({
    where: { id: actorId, role: "OWNER", deactivatedAt: null },
    select: { organizationId: true, organization: { select: {
      ...reminderConfigFields, midtransServerKey: true, midtransClientKey: true, midtransSignatureSecretKey: true,
      outboundWebhook: { select: { id: true } },
    } } },
  });
  if (!owner) return null;
  const { organizationId, organization } = owner;
  const members = organizationId ? { organizationId } : { id: actorId, organizationId: null };
  const booking = { user: members };
  const practitioners = { ...members, deactivatedAt: null, role: { not: "RECEPTIONIST" as const } };
  const endpoint = organization?.outboundWebhook;
  const attention = { booking, state: { in: ["failed", "attention"] } };
  const now = new Date();
  const [backup, recovery, merchant, review, overdue, linked, total, calendarJobs, messages, failed] = await Promise.all([
    readBackupHealth(), readRecoveryHealth(), getMidtransConfig(organizationId),
    prisma.booking.count({ where: { ...booking, ...ownerPaymentReviewFilter } }),
    prisma.booking.count({ where: { ...booking, midtransNextCheckAt: { lt: subMinutes(now, 10) } } }),
    prisma.user.count({ where: { ...practitioners, googleRefreshToken: { not: null }, googleCalendarGrantId: { not: null } } }),
    prisma.user.count({ where: practitioners }),
    prisma.bookingLifecycleJob.count({ where: { ...attention, channel: "calendar" } }),
    prisma.whatsAppFollowUp.count({ where: { booking, reviewedAt: null } }),
    endpoint ? prisma.webhookDelivery.count({ where: { endpointId: endpoint.id, state: "failed" } }) : 0,
  ]);
  const paused = process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED === "true";
  const hasKeys = organization?.midtransServerKey || organization?.midtransClientKey ||
    organization?.midtransSignatureSecretKey || process.env.MIDTRANS_SERVER_KEY ||
    process.env.MIDTRANS_CLIENT_KEY || process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
  const mode = merchant ? (merchant.isProduction ? "production" : "sandbox") : hasKeys ? "invalid" : "off";
  const reminderMode = !organization?.whatsappRemindersEnabled ? "off"
    : clinicReminderConfig(organization) ? "configured" : "incomplete";
  return {
    checkedAt: now, backup, recovery,
    midtrans: { mode, paused: paused || process.env.NEXCAL_MIDTRANS_RECONCILIATION_DISABLED === "true", overdue, review },
    calendar: { linked, total, failed: calendarJobs, paused },
    whatsapp: { mode: reminderMode, paused: paused || process.env.NEXCAL_REMINDER_DELIVERY_DISABLED === "true",
      failed: messages },
    webhook: { configured: !!endpoint, paused: process.env.NEXCAL_WEBHOOK_DELIVERY_DISABLED === "true", failed },
  } as const;
}
