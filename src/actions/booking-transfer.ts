"use server";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { addMinutes, format, parse } from "date-fns";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { toDatabaseDate } from "@/lib/booking-date";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { withinDepositWindow } from "@/lib/payment/deposit-hold";
import { paymentAllowsMeeting } from "@/lib/payment/receipts";
import { prisma } from "@/lib/prisma";
import { readProviderSlots } from "@/lib/provider-slots";

const unavailable = "Kunjungan tidak tersedia untuk dialihkan. Muat ulang daftar reservasi.";
const changed = "Pilihan pengganti sudah berubah. Periksa kembali praktisi dan jadwal.";
const occupied = "Waktu ini sudah terisi atau tidak tersedia. Pilih waktu lain.";
const paymentReview = "Periksa pembayaran kunjungan ini sebelum mengalihkan dan menyiapkan Google Meet yang baru.";
const requestSchema = z.object({
  bookingId: z.string().min(1), displayedStart: z.iso.datetime(), displayedProviderId: z.string().min(1),
  serviceId: z.string().min(1), date: z.iso.date(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  patientAgreed: z.boolean(), requestId: z.uuid(),
});
type TransferRequest = z.infer<typeof requestSchema>;
type TransferResult = { success: boolean; error: string | null };

async function operator(db: Prisma.TransactionClient, id?: string) {
  if (!id) return null;
  const user = await db.user.findFirst({
    where: { id, role: { in: ["OWNER", "RECEPTIONIST"] }, deactivatedAt: null, organizationId: { not: null } },
    select: { id: true, name: true, organizationId: true },
  });
  return user?.organizationId ? { ...user, organizationId: user.organizationId } : null;
}

async function readSource(db: Prisma.TransactionClient, clinic: string, bookingId: string, displayedStart: string) {
  const start = new Date(displayedStart);
  if (!Number.isFinite(+start) || +start <= Date.now()) return null;
  const visit = await db.booking.findFirst({
    where: { id: bookingId, startTime: start, user: { organizationId: clinic, deactivatedAt: { not: null } },
      status: { in: ["PENDING", "CONFIRMED"] }, ...withinDepositWindow() },
    select: { id: true, startTime: true, endTime: true, status: true, totalPrice: true, userId: true, serviceTypeId: true,
      paymentStatus: true, dpAmount: true, receipts: { select: { amount: true } },
      confirmationRequested: true, googleEventId: true, googleEventGrantId: true, meetingUrl: true,
      user: { select: { name: true } }, serviceType: { select: { name: true, isVirtual: true } } },
  });
  if (!visit) return null;
  const minutes = (+visit.endTime - +visit.startTime) / 60000;
  return Number.isInteger(minutes) && minutes > 0 ? visit : null;
}

type Visit = NonNullable<Awaited<ReturnType<typeof readSource>>>;
function isVirtualVisit(visit: Visit) {
  // When confirmed, the stored meeting choice can differ from today's catalogue.
  const bound = visit.googleEventId && (visit.confirmationRequested || visit.status === "CONFIRMED");
  return visit.confirmationRequested || Boolean(visit.meetingUrl) || (!bound && visit.serviceType.isVirtual);
}

function needsPaymentReview(visit: Visit) {
  return (visit.status === "CONFIRMED" || visit.confirmationRequested) && isVirtualVisit(visit) && !paymentAllowsMeeting(visit);
}

function replacementCriteria(visit: Visit, clinic: string): Prisma.ServiceTypeWhereInput {
  const isVirtual = isVirtualVisit(visit);
  return {
    isActive: true, name: visit.serviceType.name, isVirtual,
    duration: (+visit.endTime - +visit.startTime) / 60000, price: visit.totalPrice,
    user: { organizationId: clinic, role: { not: "RECEPTIONIST" }, deactivatedAt: null,
      ...(isVirtual && (visit.status === "CONFIRMED" || visit.confirmationRequested) && { googleCalendarGrantId: { not: null } }) },
  };
}

const replacementSelect = {
  id: true, userId: true, duration: true, bufferTime: true, isVirtual: true,
  user: { select: { name: true, calendarFeedUrl: true, googleCalendarGrantId: true } },
} satisfies Prisma.ServiceTypeSelect;

async function readChoice(db: Prisma.TransactionClient, clinic: string, visit: Visit, serviceId: string) {
  return db.serviceType.findFirst({ where: { id: serviceId, ...replacementCriteria(visit, clinic) }, select: replacementSelect });
}

function visitDay(date: string) {
  if (!z.iso.date().safeParse(date).success) return null;
  const day = parse(date, "yyyy-MM-dd", new Date());
  return Number.isFinite(+day) && format(day, "yyyy-MM-dd") === date ? day : null;
}

export async function getTransferOptions(bookingId: string, displayedStart: string) {
  const actor = await operator(prisma, (await auth())?.user?.id);
  const visit = actor && await readSource(prisma, actor.organizationId, bookingId, displayedStart);
  if (!visit || !actor) return { options: [], error: unavailable };
  if (needsPaymentReview(visit)) return { options: [], error: paymentReview };
  const services = await prisma.serviceType.findMany({
    where: replacementCriteria(visit, actor.organizationId), distinct: ["userId"],
    select: { id: true, user: { select: { name: true } } },
    orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
  });
  return { options: services.map(s => ({ serviceId: s.id, providerName: s.user.name })), error: null };
}

export async function getTransferTimes(bookingId: string, displayedStart: string, serviceId: string, date: string) {
  const day = visitDay(date);
  if (!day) return { times: [], error: "Tanggal tidak valid." };
  const actor = await operator(prisma, (await auth())?.user?.id);
  const visit = actor && await readSource(prisma, actor.organizationId, bookingId, displayedStart);
  if (visit && needsPaymentReview(visit)) return { times: [], error: paymentReview };
  const choice = actor && visit && await readChoice(prisma, actor.organizationId, visit, serviceId);
  if (!choice) return { times: [], error: unavailable };
  try {
    const busy = await getCalendarBusyPeriods(choice.user.calendarFeedUrl, day, choice.bufferTime);
    const slots = await readProviderSlots(day, choice, busy);
    return { times: slots.filter(s => s.available && +parse(s.startTime, "HH:mm", day) > Date.now()).map(s => s.startTime), error: null };
  } catch (error) {
    return { times: [], error: error instanceof CalendarFeedError ? error.message : "Jadwal belum dapat dimuat." };
  }
}

async function replay(db: Prisma.TransactionClient, request: TransferRequest, actorId: string, clinic: string, start: Date): Promise<TransferResult | null> {
  const prior = await db.bookingTransfer.findUnique({ where: { requestId: request.requestId },
    select: { bookingId: true, fromProviderId: true, oldStart: true, newStart: true, toServiceId: true, recordedById: true,
      booking: { select: { user: { select: { organizationId: true } } } } } });
  if (!prior) return null;
  const same = prior.booking.user.organizationId === clinic && prior.bookingId === request.bookingId && prior.recordedById === actorId &&
    prior.fromProviderId === request.displayedProviderId && +prior.oldStart === +new Date(request.displayedStart) &&
    prior.toServiceId === request.serviceId && +prior.newStart === +start;
  return same ? { success: true, error: null } : { success: false, error: unavailable };
}

export async function transferBooking(input: TransferRequest): Promise<TransferResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: "Periksa kembali rincian pengalihan." };
  const request = parsed.data;
  if (!request.patientAgreed) return { success: false, error: "Catat persetujuan pasien sebelum mengalihkan kunjungan." };
  const actor = await operator(prisma, (await auth())?.user?.id);
  const day = visitDay(request.date);
  if (!actor || !day) return { success: false, error: unavailable };
  const start = parse(request.time, "HH:mm", day);
  if (format(start, "yyyy-MM-dd HH:mm") !== request.date + " " + request.time) return { success: false, error: occupied };
  const fail = (error: string) => ({ success: false, error });
  try {
    const prior = await replay(prisma, request, actor.id, actor.organizationId, start);
    if (prior) return prior;
    const source = await readSource(prisma, actor.organizationId, request.bookingId, request.displayedStart);
    if (!source || source.userId !== request.displayedProviderId) {
      return await replay(prisma, request, actor.id, actor.organizationId, start) ?? fail(unavailable);
    }
    const candidate = await readChoice(prisma, actor.organizationId, source, request.serviceId);
    if (!candidate) return fail(changed);
    const busy = await getCalendarBusyPeriods(candidate.user.calendarFeedUrl, day, candidate.bufferTime, true);
    const result = await prisma.$transaction(async tx => {
      // Take the scheduling lock on both providers, in stable order, before the booking lock.
      // Staff deactivation, cashier operations, slot allocation and transfers share these rows.
      await tx.$queryRaw`SELECT id FROM users WHERE id IN (${Prisma.join([actor.id, source.userId, candidate.userId])})
        ORDER BY id FOR NO KEY UPDATE`;
      const currentActor = await operator(tx, actor.id);
      if (currentActor?.organizationId !== actor.organizationId) return fail(unavailable);
      await tx.$queryRaw`SELECT id FROM bookings WHERE id = ${source.id} FOR UPDATE`;
      const previous = await replay(tx, request, actor.id, actor.organizationId, start);
      if (previous) return previous;
      await tx.$queryRaw`SELECT id FROM service_types WHERE id IN (${Prisma.join([source.serviceTypeId, request.serviceId])})
        ORDER BY id FOR SHARE`;
      const visit = await readSource(tx, actor.organizationId, source.id, request.displayedStart);
      if (!visit || visit.userId !== request.displayedProviderId || visit.serviceTypeId !== source.serviceTypeId) return fail(unavailable);
      if (needsPaymentReview(visit)) return fail(paymentReview);
      const choice = await readChoice(tx, actor.organizationId, visit, request.serviceId);
      if (!choice || choice.userId !== candidate.userId || choice.bufferTime !== candidate.bufferTime ||
          choice.user.calendarFeedUrl !== candidate.user.calendarFeedUrl) return fail(changed);
      const slots = await readProviderSlots(day, choice, busy, tx);
      if (+start <= Date.now() || !slots.some(s => s.available && s.startTime === request.time)) return fail(occupied);
      const end = addMinutes(start, choice.duration);
      const wasConfirmed = visit.status === "CONFIRMED";
      const prepareMeeting = choice.isVirtual && (wasConfirmed || visit.confirmationRequested);
      const bindEvent = wasConfirmed || prepareMeeting;
      await tx.booking.update({ where: { id: visit.id }, data: {
        userId: choice.userId, serviceTypeId: choice.id, startTime: start, endTime: end, date: toDatabaseDate(day),
        rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 },
        status: prepareMeeting ? "PENDING" : visit.status, confirmationRequested: prepareMeeting, meetingUrl: null,
        googleEventId: bindEvent ? randomUUID().replaceAll("-", "") : null,
        googleEventGrantId: bindEvent ? choice.user.googleCalendarGrantId : null,
      } });
      // A same-time transfer also changes the calendar destination. Supersede any source lease.
      if (bindEvent) {
        await tx.$queryRaw`SELECT 1 FROM queue_booking_change(${visit.id}, 'calendar', ${prepareMeeting ? "prepare" : "rescheduled"})`;
      } else if (visit.googleEventId) {
        await tx.$queryRaw`SELECT 1 FROM queue_booking_change(${visit.id}, 'calendar', 'skip')`;
      }
      if (+start === +visit.startTime && !prepareMeeting) {
        await tx.$queryRaw`SELECT 1 FROM queue_booking_change(${visit.id}, 'whatsapp', 'rescheduled')`;
      }
      await tx.bookingTransfer.create({ data: {
        requestId: request.requestId, bookingId: visit.id, oldStart: visit.startTime, oldEnd: visit.endTime, newStart: start, newEnd: end,
        fromProviderId: visit.userId, fromProviderName: visit.user.name, fromServiceId: visit.serviceTypeId,
        toProviderId: choice.userId, toProviderName: choice.user.name, toServiceId: choice.id,
        recordedById: currentActor.id, recordedByName: currentActor.name, patientAgreed: true,
        // Confirmations from before calendar event IDs were stored may still have a remote event.
        previousCalendarNeedsReview: Boolean(visit.googleEventGrantId || visit.meetingUrl || (wasConfirmed && !visit.googleEventId)),
      } });
      return { success: true, error: null };
    });
    if (result.success) {
      revalidatePath("/admin/bookings");
      revalidatePath("/admin/dashboard");
    }
    return result;
  } catch (error) {
    if (error instanceof CalendarFeedError) return fail(error.message);
    return fail(isBookingSlotConflict(error) ? occupied : "Pengalihan belum tersimpan. Muat ulang reservasi dan coba lagi.");
  }
}
