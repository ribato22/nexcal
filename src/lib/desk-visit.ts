import type { Prisma } from "@prisma/client";
import { addMinutes, format, parse, startOfDay } from "date-fns";
import { toDatabaseDate } from "./booking-date";
import { reminderScheduledFor } from "./booking-reminder-time";
import { getCalendarBusyPeriods } from "./calendar-feed";
import { prisma } from "./prisma";
import { lockProviderSchedule, readProviderSlots } from "./provider-slots";

export class DeskVisitError extends Error {}

const changed = "Layanan atau akses sudah berubah. Muat ulang jadwal dan periksa kembali.";

export async function loadClinicService(serviceTypeId: string, actorId?: string) {
  const service = await prisma.serviceType.findFirst({
    where: {
      id: serviceTypeId, isActive: true, isVirtual: false,
      user: {
        deactivatedAt: null, role: { not: "RECEPTIONIST" }, organizationId: { not: null },
        ...(actorId !== undefined && { organization: { members: { some: {
          id: actorId, deactivatedAt: null, role: { in: ["RECEPTIONIST", "OWNER"] },
        } } } }),
      },
    },
    select: {
      id: true, userId: true, name: true, duration: true, bufferTime: true, price: true,
      user: { select: { name: true, organizationId: true, calendarFeedUrl: true } },
    },
  });
  if (!service?.user.organizationId) throw new DeskVisitError(changed);
  const { user, ...details } = service;
  return { ...details, organizationId: service.user.organizationId, providerName: user.name, calendarFeedUrl: user.calendarFeedUrl };
}

type ClinicService = Awaited<ReturnType<typeof loadClinicService>>;
export type DeskService = ClinicService & { actorId: string };

export async function loadDeskService(actorId: string, serviceTypeId: string): Promise<DeskService> {
  if (!actorId) throw new DeskVisitError(changed);
  return { ...await loadClinicService(serviceTypeId, actorId), actorId };
}

export async function prepareDeskSlots(service: DeskService, dates: Date[], fresh = false) {
  return Promise.all(dates.map(async value => {
    const date = startOfDay(value);
    const busy = await getCalendarBusyPeriods(service.calendarFeedUrl, date, service.bufferTime, fresh);
    return { date, busy, slots: await readProviderSlots(date, service, busy) };
  }));
}

// Calendar I/O happens before the transaction. Pin the provider, feed and quoted terms
// before checking local occupancy, just as for a regular booking.
export async function lockClinicService(tx: Prisma.TransactionClient, service: ClinicService, actorId?: string) {
  if (actorId) {
    // Match the stable lock order used when a visit moves between providers.
    await tx.$queryRaw`SELECT id FROM users WHERE id IN (${actorId}, ${service.userId}) ORDER BY id FOR NO KEY UPDATE`;
  } else {
    await lockProviderSchedule(tx, service.userId);
  }
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM service_types s JOIN users p ON p.id = s.user_id
    WHERE s.id = ${service.id} AND p.id = ${service.userId} AND p.organization_id = ${service.organizationId}
      AND p.deactivated_at IS NULL AND p.role <> 'RECEPTIONIST' AND p.name = ${service.providerName}
      AND p.calendar_feed_url IS NOT DISTINCT FROM ${service.calendarFeedUrl}
      AND s.is_active AND NOT s.is_virtual AND s.name = ${service.name}
      AND s.price = ${service.price} AND s.duration = ${service.duration} AND s.buffer_time = ${service.bufferTime}
    FOR SHARE OF s`;
  if (!rows.length) throw new DeskVisitError(changed);
}

export async function lockDeskService(tx: Prisma.TransactionClient, actorId: string, service: DeskService) {
  if (service.actorId !== actorId) throw new DeskVisitError(changed);
  await lockClinicService(tx, service, actorId);
  const actor = await tx.user.findFirst({
    where: { id: actorId, organizationId: service.organizationId, role: { in: ["OWNER", "RECEPTIONIST"] }, deactivatedAt: null },
    select: { id: true },
  });
  if (!actor) throw new DeskVisitError(changed);
}

export async function createDeskVisit(
  tx: Prisma.TransactionClient, service: DeskService,
  day: Awaited<ReturnType<typeof prepareDeskSlots>>[number], clock: string,
  patient: { patientName: string; patientPhone: string },
  series?: { seriesSourceId: string; reminderOptIn: boolean },
) {
  const startTime = parse(clock, "HH:mm", day.date);
  const slots = await readProviderSlots(day.date, service, day.busy, tx);
  if (!slots.some(slot => slot.available && slot.startTime === clock) ||
      startTime <= new Date() || format(startTime, "HH:mm") !== clock) {
    throw new DeskVisitError("Jam ini sudah terisi atau tidak tersedia. Periksa jadwal terbaru.");
  }
  const date = toDatabaseDate(day.date);
  const { id, whatsappReminderOptIn } = await tx.booking.create({
    data: {
      userId: service.userId, serviceTypeId: service.id, date, startTime, endTime: addMinutes(startTime, service.duration),
      patientName: patient.patientName, patientPhone: patient.patientPhone,
      status: "PENDING", totalPrice: service.price, paymentStatus: service.price ? "UNPAID" : "PAID",
      deskCreatedById: service.actorId, deskAgreedAt: new Date(),
      ...(series && { seriesSourceId: series.seriesSourceId, seriesScheduledFor: date,
        whatsappReminderOptIn: series.reminderOptIn,
        whatsappReminderOrganizationId: series.reminderOptIn ? service.organizationId : null }),
    },
    select: { id: true, whatsappReminderOptIn: true },
  });
  // The consent trigger rejects a disabled or incomplete clinic configuration.
  if (series?.reminderOptIn && (!whatsappReminderOptIn || reminderScheduledFor(startTime) < new Date())) {
    throw new DeskVisitError("Pengingat WhatsApp tidak lagi tersedia. Periksa jadwal dan persetujuan pasien lagi.");
  }
  // The transition queues the same lifecycle jobs as a standard confirmation.
  return tx.booking.update({ where: { id }, data: { status: "CONFIRMED" }, select: { id: true } });
}
