"use server";

/**
 * NexCal v2.5 — Patient Self-Service Portal Actions
 *
 * Token-based (no auth required). Patients access via `/booking/manage/[token]`.
 * Business Rules:
 * - Cancel/Reschedule only if >= 24h before startTime
 * - One patient reschedule per booking. Desk moves advance the revision but preserve this allowance.
 */

import { prisma } from "@/lib/prisma";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { toDatabaseDate } from "@/lib/booking-date";
import { earliestPatientChange, patientBookingPermissions } from "@/lib/patient-booking-policy";
import { lockProviderSchedule, readProviderSlots } from "@/lib/provider-slots";
import { paymentOnPatientCancellation, totalReceived } from "@/lib/payment/receipts";
import { activeSnapUrl } from "@/lib/payment/checkout-link";
import { expireDepositHolds, withinDepositWindow } from "@/lib/payment/deposit-hold";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import type { ExistingBooking } from "@/lib/slots";
import type { Prisma } from "@prisma/client";
import { parse, addMinutes, format } from "date-fns";
import { revalidatePath } from "next/cache";

// ============================================================
// Types
// ============================================================

export interface ManagedBooking {
  id: string;
  status: string;
  confirmationRequested: boolean;
  whatsappReminderOptIn: boolean;
  date: Date;
  startTime: Date;
  endTime: Date;
  patientName: string;
  patientPhone: string;
  patientNotes: string | null;
  paymentStatus: string;
  paymentGateway: string | null;
  paymentDueAt: Date | null;
  totalPrice: number;
  dpAmount: number;
  amountReceived: number;
  amountRefunded: number;
  cancelReason: string | null;
  meetingUrl: string | null;
  paymentUrl: string | null;
  rescheduleCount: number;
  scheduleRevision: number;
  managementToken: string;
  createdAt: Date;
  serviceType: {
    name: string;
    duration: number;
    color: string | null;
    isVirtual: boolean;
  };
  user: {
    name: string;
    clinicName: string | null;
    phone: string | null;
  };
  practitionerInactive: boolean;
}

// ============================================================
// getBookingByToken — Fetch booking for patient portal
// ============================================================

export async function getBookingByToken(token: string): Promise<ManagedBooking | null> {
  if (!token || token.length < 10) return null;
  await expireDepositHolds(prisma, { managementToken: token });

  const booking = await prisma.booking.findUnique({
    where: { managementToken: token },
    select: {
      id: true,
      status: true,
      confirmationRequested: true,
      whatsappReminderOptIn: true,
      startTime: true,
      endTime: true,
      patientName: true,
      patientPhone: true,
      patientNotes: true,
      paymentStatus: true,
      paymentDueAt: true,
      totalPrice: true,
      dpAmount: true,
      receipts: { select: { amount: true, refunds: { select: { amount: true } } } },
      cancelReason: true,
      meetingUrl: true,
      googleEventId: true,
      paymentUrl: true,
      paymentGateway: true,
      rescheduleCount: true, deskRescheduleCount: true,
      managementToken: true,
      createdAt: true,
      serviceType: {
        select: { name: true, duration: true, color: true, isVirtual: true },
      },
      user: {
        select: { name: true, clinicName: true, phone: true, deactivatedAt: true },
      },
    },
  });

  // Older installations may have saved the preceding day in the DATE column.
  if (!booking) return null;
  const { receipts, paymentUrl, paymentGateway, googleEventId, deskRescheduleCount, user, ...details } = booking;
  // New confirmations bind the visit mode at booking time. The service catalogue can change later.
  const bound = googleEventId && (details.confirmationRequested || details.status === "CONFIRMED");
  const isVirtual = bound ? details.confirmationRequested || Boolean(details.meetingUrl) : details.serviceType.isVirtual;
  const amountReceived = totalReceived(receipts);
  const checkoutUrl = activeSnapUrl({ ...details, paymentUrl, paymentGateway }, receipts.length > 0);
  return {
    ...details,
    practitionerInactive: Boolean(user.deactivatedAt),
    user: { name: user.name, clinicName: user.clinicName, phone: user.deactivatedAt ? null : user.phone },
    rescheduleCount: details.rescheduleCount - deskRescheduleCount,
    scheduleRevision: details.rescheduleCount,
    serviceType: { ...details.serviceType, isVirtual },
    meetingUrl: details.status === "CONFIRMED" && isVirtual ? details.meetingUrl : null,
    date: toDatabaseDate(booking.startTime),
    amountReceived,
    amountRefunded: totalReceived(receipts.flatMap(receipt => receipt.refunds)),
    paymentGateway,
    paymentUrl: checkoutUrl ? `/booking/manage/${encodeURIComponent(token)}/pay` : null,
  };
}

export async function disablePatientReminder(token: string): Promise<boolean> {
  if (typeof token !== "string" || token.length < 10) return false;
  const result = await prisma.booking.updateMany({
    where: { managementToken: token },
    data: { whatsappReminderOptIn: false },
  });
  if (!result.count) return false;
  revalidatePath(`/booking/manage/${encodeURIComponent(token)}`);
  revalidatePath("/admin/bookings");
  return true;
}

type ChangeResult = { success: boolean; error?: string; scheduleChanged?: true };
type TimesResult = { times: string[]; error: string | null; scheduleChanged?: true };
const scheduleChanged = { scheduleChanged: true, error: "Jadwal reservasi telah berubah. Periksa jadwal terbaru sebelum melanjutkan." } as const;
const changeRejected = { success: false, error: "Reservasi telah berubah. Muat ulang halaman untuk melihat jadwal terbaru." };

async function scheduleChangedSince(db: Prisma.TransactionClient, where: Prisma.BookingWhereInput, revision: number) {
  const current = await db.booking.findFirst({ where, select: { rescheduleCount: true } });
  return current?.rescheduleCount !== revision;
}

export async function cancelBookingByPatient(token: string, scheduleRevision: number): Promise<ChangeResult> {
  if (typeof token !== "string" || token.length < 10) return { success: false, error: "Reservasi tidak ditemukan." };
  const booking = await prisma.booking.findUnique({
    where: { managementToken: token }, select: { id: true, status: true, startTime: true, rescheduleCount: true },
  });
  if (!booking) return { success: false, error: "Reservasi tidak ditemukan." };
  if (booking.rescheduleCount !== scheduleRevision) return { success: false, ...scheduleChanged };
  const displayed = { managementToken: token, rescheduleCount: scheduleRevision };
  const expired = await expireDepositHolds(prisma, displayed);
  if (expired.count) return { success: false, error: "Reservasi sudah tidak aktif." };
  const { canCancel, reason } = patientBookingPermissions(booking);
  if (!canCancel) return { success: false, error: reason };

  const result = await prisma.$transaction(async tx => {
    const payment = await paymentOnPatientCancellation(tx, booking.id);
    return tx.booking.updateMany({
      where: {
        ...displayed, ...withinDepositWindow(), id: booking.id, status: { in: ["PENDING", "CONFIRMED"] },
        startTime: { equals: booking.startTime, gte: earliestPatientChange() },
      },
      data: {
        status: "CANCELLED", cancelReason: "Dibatalkan oleh pasien melalui portal", patientCancelledAt: new Date(),
        confirmationRequested: false, meetingUrl: null, paymentUrl: null, ...payment,
      },
    });
  }, { isolationLevel: "ReadCommitted" });
  if (!result.count) return await scheduleChangedSince(prisma, { id: booking.id }, scheduleRevision) ? { success: false, ...scheduleChanged } : changeRejected;
  revalidatePath(`/booking/manage/${token}`);
  revalidatePath("/admin/bookings");
  revalidatePath("/admin/today");
  revalidatePath("/admin/dashboard");
  return { success: true };
}

type RescheduleTarget = { where: Prisma.BookingWhereInput; scheduleRevision: number } & ({ desk: true; displayedStart: Date } | { desk: false });

function patientTarget(token: string, scheduleRevision: number): RescheduleTarget | null {
  return typeof token === "string" && token.length >= 10 ? { where: { managementToken: token }, desk: false, scheduleRevision } : null;
}

async function deskTarget(id: string, displayedStart: string, scheduleRevision: number): Promise<RescheduleTarget | null> {
  if (typeof id !== "string" || !id || typeof displayedStart !== "string") return null;
  const startTime = new Date(displayedStart);
  if (!Number.isFinite(+startTime)) return null;
  const { getDeskBookingFilter } = await import("@/lib/rbac");
  const filter = await getDeskBookingFilter();
  return filter ? { where: { ...filter, id }, desk: true, displayedStart: startTime, scheduleRevision } : null;
}

async function findReschedulableBooking(target: RescheduleTarget) {
  return prisma.booking.findFirst({
    where: { ...target.where, ...withinDepositWindow() },
    select: {
      id: true, status: true, startTime: true, rescheduleCount: true, deskRescheduleCount: true, userId: true,
      user: { select: { calendarFeedUrl: true, deactivatedAt: true } }, serviceType: { select: { duration: true, bufferTime: true } },
    },
  });
}

function parsePortalDate(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = parse(value, "yyyy-MM-dd", new Date());
  return Number.isFinite(+day) && format(day, "yyyy-MM-dd") === value ? day : null;
}

type RescheduleBooking = NonNullable<Awaited<ReturnType<typeof findReschedulableBooking>>>;
function displayedScheduleChanged(target: RescheduleTarget, booking: RescheduleBooking) {
  return booking.rescheduleCount !== target.scheduleRevision || (target.desk && +booking.startTime !== +target.displayedStart);
}

const inactivePractitionerMessage = "Praktisi sudah nonaktif. Hubungi klinik untuk memilih praktisi lain.";
function rescheduleError(booking: RescheduleBooking | null, desk: boolean) {
  if (!booking) return "Reservasi tidak ditemukan.";
  if (booking.user.deactivatedAt) return inactivePractitionerMessage;
  if (desk) return ["PENDING", "CONFIRMED"].includes(booking.status) && +booking.startTime > Date.now()
    ? null : "Hanya kunjungan aktif yang belum dimulai dapat dijadwalkan ulang.";
  const { canReschedule, reason } = patientBookingPermissions({
    ...booking, rescheduleCount: booking.rescheduleCount - booking.deskRescheduleCount,
  });
  if (!canReschedule) return reason ?? "Batas perubahan jadwal telah habis. Silakan hubungi pengelola.";
  return null;
}

async function availableTimes(booking: RescheduleBooking, day: Date, calendarBusy: ExistingBooking[], db: Prisma.TransactionClient, desk: boolean) {
  const service = { userId: booking.userId, ...booking.serviceType };
  const slots = await readProviderSlots(day, service, calendarBusy, db, booking.id);
  const earliest = desk ? new Date() : earliestPatientChange();
  const times = slots.filter(slot => {
    if (!slot.available) return false;
    const start = parse(slot.startTime, "HH:mm", day);
    return start >= earliest && +start !== +booking.startTime && format(start, "HH:mm") === slot.startTime;
  }).map(slot => slot.startTime);
  return [...new Set(times)].sort();
}

export async function getRescheduleTimes(token: string, newDate: string, scheduleRevision: number): Promise<TimesResult> {
  return getTimes(patientTarget(token, scheduleRevision), newDate);
}

export async function getReceptionTimes(id: string, displayedStart: string, newDate: string, scheduleRevision: number) {
  return getTimes(await deskTarget(id, displayedStart, scheduleRevision), newDate);
}

async function getTimes(target: RescheduleTarget | null, newDate: string): Promise<TimesResult> {
  if (!target) return { times: [], error: "Reservasi tidak ditemukan atau telah berubah." };
  const day = parsePortalDate(newDate);
  if (!day) return { times: [], error: "Tanggal tidak valid." };
  try {
    const booking = await findReschedulableBooking(target);
    if (booking && displayedScheduleChanged(target, booking)) return { times: [], ...scheduleChanged };
    const error = rescheduleError(booking, target.desk);
    if (!booking || error) return { times: [], error };
    const busy = await getCalendarBusyPeriods(booking.user.calendarFeedUrl, day, booking.serviceType.bufferTime);
    const times = await availableTimes(booking, day, busy, prisma, target.desk);
    if (await scheduleChangedSince(prisma, target.where, target.scheduleRevision)) return { times: [], ...scheduleChanged };
    return { times, error: null };
  } catch (error) {
    return { times: [], error: error instanceof CalendarFeedError ? error.message : "Jadwal belum dapat dimuat. Silakan coba lagi." };
  }
}

export async function rescheduleBookingByPatient(
  token: string, newDate: string, newTime: string, scheduleRevision: number,
): Promise<ChangeResult> {
  const result = await moveBooking(patientTarget(token, scheduleRevision), newDate, newTime);
  if (result.success) revalidatePath(`/booking/manage/${token}`);
  return result;
}

export async function rescheduleBookingAtDesk(id: string, displayedStart: string, newDate: string, newTime: string, scheduleRevision: number) {
  return moveBooking(await deskTarget(id, displayedStart, scheduleRevision), newDate, newTime);
}

async function moveBooking(target: RescheduleTarget | null, newDate: string, newTime: string): Promise<ChangeResult> {
  if (!target) return { success: false, error: "Reservasi tidak ditemukan atau telah berubah." };
  const day = parsePortalDate(newDate);
  if (!day || typeof newTime !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(newTime)) {
    return { success: false, error: "Tanggal atau waktu tidak valid." };
  }
  const start = parse(newTime, "HH:mm", day);
  try {
    const booking = await findReschedulableBooking(target);
    if (!booking) return { success: false, error: "Reservasi tidak ditemukan." };
    if (displayedScheduleChanged(target, booking)) return { success: false, ...scheduleChanged };
    const error = rescheduleError(booking, target.desk);
    if (error) return { success: false, error };
    if (!target.desk && start < earliestPatientChange()) return { success: false, error: "Jadwal baru harus minimal 24 jam dari sekarang." };

    const busy = await getCalendarBusyPeriods(booking.user.calendarFeedUrl, day, booking.serviceType.bufferTime, true);
    const result = await prisma.$transaction(async tx => {
      await lockProviderSchedule(tx, booking.userId);
      if (await scheduleChangedSince(tx, target.where, target.scheduleRevision)) return { success: false, ...scheduleChanged };
      const provider = await tx.user.findUniqueOrThrow({ where: { id: booking.userId }, select: { deactivatedAt: true } });
      if (provider.deactivatedAt) return { success: false, error: inactivePractitionerMessage };
      const times = await availableTimes(booking, day, busy, tx, target.desk);
      if (!times.includes(newTime)) return { success: false, error: "Waktu tersebut sudah tidak tersedia. Silakan pilih waktu lain." };
      const updated = await tx.booking.updateMany({
        where: {
          ...target.where, ...withinDepositWindow(), id: booking.id, status: { in: ["PENDING", "CONFIRMED"] }, rescheduleCount: target.scheduleRevision,
          startTime: { equals: booking.startTime, gte: target.desk ? new Date() : earliestPatientChange() },
        },
        data: {
          date: toDatabaseDate(day), startTime: start, endTime: addMinutes(start, booking.serviceType.duration),
          rescheduleCount: { increment: 1 },
          ...(target.desk && { deskRescheduleCount: { increment: 1 } }),
        },
      });
      if (updated.count) return { success: true };
      if (await scheduleChangedSince(tx, target.where, target.scheduleRevision)) return { success: false, ...scheduleChanged };
      return changeRejected;
    });
    if (result.success) {
      revalidatePath("/admin/bookings");
      revalidatePath("/admin/dashboard");
    }
    return result;
  } catch (error) {
    if (error instanceof CalendarFeedError) return { success: false, error: error.message };
    return { success: false, error: isBookingSlotConflict(error) ? "Waktu tersebut baru saja dipesan pasien lain." : "Jadwal belum dapat disimpan. Silakan coba lagi." };
  }
}
