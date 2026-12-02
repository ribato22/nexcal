"use server";

/**
 * NexCal v2.5 — Patient Self-Service Portal Actions
 *
 * Token-based (no auth required). Patients access via `/booking/manage/[token]`.
 * Business Rules:
 * - Cancel/Reschedule only if >= 24h before startTime
 * - Max 1 reschedule per booking (rescheduleCount < 1)
 */

import { prisma } from "@/lib/prisma";
import { isBookingSlotConflict } from "@/lib/booking-conflict";
import { bookingDayRange, toDatabaseDate } from "@/lib/booking-date";
import { totalReceived } from "@/lib/payment/receipts";
import { activeSnapUrl } from "@/lib/payment/checkout-link";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { getAvailableSlots, ScheduleSession, DateOverrideData, ExistingBooking } from "@/lib/slots";
import { parse, startOfDay, addMinutes } from "date-fns";
import { revalidatePath } from "next/cache";

// ============================================================
// Types
// ============================================================

export interface ManagedBooking {
  id: string;
  status: string;
  date: Date;
  startTime: Date;
  endTime: Date;
  patientName: string;
  patientPhone: string;
  patientNotes: string | null;
  paymentStatus: string;
  totalPrice: number;
  dpAmount: number;
  amountReceived: number;
  cancelReason: string | null;
  meetingUrl: string | null;
  paymentUrl: string | null;
  rescheduleCount: number;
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
}

// ============================================================
// getBookingByToken — Fetch booking for patient portal
// ============================================================

export async function getBookingByToken(token: string): Promise<ManagedBooking | null> {
  if (!token || token.length < 10) return null;

  const booking = await prisma.booking.findUnique({
    where: { managementToken: token },
    select: {
      id: true,
      status: true,
      startTime: true,
      endTime: true,
      patientName: true,
      patientPhone: true,
      patientNotes: true,
      paymentStatus: true,
      totalPrice: true,
      dpAmount: true,
      receipts: { select: { amount: true } },
      cancelReason: true,
      meetingUrl: true,
      paymentUrl: true,
      paymentGateway: true,
      rescheduleCount: true,
      managementToken: true,
      createdAt: true,
      serviceType: {
        select: { name: true, duration: true, color: true, isVirtual: true },
      },
      user: {
        select: { name: true, clinicName: true, phone: true },
      },
    },
  });

  // Older installations may have saved the preceding day in the DATE column.
  if (!booking) return null;
  const { receipts, paymentUrl, paymentGateway, ...details } = booking;
  const amountReceived = totalReceived(receipts);
  const checkoutUrl = activeSnapUrl({ ...details, paymentUrl, paymentGateway }, receipts.length > 0);
  return {
    ...details,
    date: toDatabaseDate(booking.startTime),
    amountReceived,
    paymentUrl: checkoutUrl ? `/booking/manage/${encodeURIComponent(token)}/pay` : null,
  };
}

// ============================================================
// canModifyBooking — Check 24h rule + status (private, used by server actions below)
// ============================================================

async function canModifyBooking(booking: ManagedBooking): Promise<{
  canCancel: boolean;
  canReschedule: boolean;
  reason?: string;
}> {
  const isActive = ["PENDING", "CONFIRMED"].includes(booking.status);
  if (!isActive) {
    return { canCancel: false, canReschedule: false, reason: "Booking sudah tidak aktif." };
  }
  const now = new Date();
  const hoursUntilStart = (new Date(booking.startTime).getTime() - now.getTime()) / (1000 * 60 * 60);
  if (hoursUntilStart < 24) {
    return {
      canCancel: false,
      canReschedule: false,
      reason: "Perubahan hanya bisa dilakukan minimal 24 jam sebelum jadwal.",
    };
  }
  const canReschedule = booking.rescheduleCount < 1;
  return {
    canCancel: true,
    canReschedule,
    reason: canReschedule ? undefined : "Batas perubahan jadwal telah habis. Silakan hubungi admin.",
  };
}

// ============================================================
// cancelBookingByPatient
// ============================================================

export async function cancelBookingByPatient(
  token: string
): Promise<{ success: boolean; error?: string }> {
  const booking = await getBookingByToken(token);
  if (!booking) return { success: false, error: "Booking tidak ditemukan." };

  const { canCancel, reason } = await canModifyBooking(booking);
  if (!canCancel) return { success: false, error: reason };

  await prisma.booking.update({
    where: { id: booking.id },
    data: {
      status: "CANCELLED",
      cancelReason: "Dibatalkan oleh pasien melalui portal",
    },
  });

  revalidatePath(`/booking/manage/${token}`);
  return { success: true };
}

// ============================================================
// rescheduleBookingByPatient
// ============================================================

export async function rescheduleBookingByPatient(
  token: string,
  newDate: string,   // "YYYY-MM-DD"
  newTime: string    // "HH:mm"
): Promise<{ success: boolean; error?: string }> {
  const booking = await getBookingByToken(token);
  if (!booking) return { success: false, error: "Booking tidak ditemukan." };

  const { canReschedule, reason } = await canModifyBooking(booking);
  if (!canReschedule) return { success: false, error: reason };

  // Parse new datetime
  const refDate = startOfDay(parse(newDate, "yyyy-MM-dd", new Date()));
  const slotStart = parse(`${newDate} ${newTime}`, "yyyy-MM-dd HH:mm", new Date());
  const slotEnd = addMinutes(slotStart, booking.serviceType.duration);
  if (!Number.isFinite(+slotStart)) return { success: false, error: "Tanggal atau waktu tidak valid." };

  // Verify new slot is in the future (>= 24h from now)
  const now = new Date();
  if (slotStart.getTime() - now.getTime() < 24 * 60 * 60 * 1000) {
    return { success: false, error: "Jadwal baru harus minimal 24 jam dari sekarang." };
  }

  // Get the provider's userId from the booking
  const fullBooking = await prisma.booking.findUnique({
    where: { managementToken: token },
    select: {
      id: true, userId: true,
      user: { select: { calendarFeedUrl: true } },
      serviceType: { select: { bufferTime: true } },
    },
  });
  if (!fullBooking) return { success: false, error: "Booking tidak ditemukan." };

  const dayOfWeek = refDate.getDay();
  const buffer = fullBooking.serviceType.bufferTime;
  let calendarBusy: ExistingBooking[];
  try {
    calendarBusy = await getCalendarBusyPeriods(fullBooking.user.calendarFeedUrl, refDate, buffer, true);
  } catch (error) {
    if (error instanceof CalendarFeedError) return { success: false, error: error.message };
    throw error;
  }

  // Get schedules, overrides, and existing bookings for the new date
  const [userSchedules, dateOverrides, existingBookings] = await Promise.all([
    prisma.schedule.findMany({
      where: { userId: fullBooking.userId, dayOfWeek, isActive: true },
      select: { dayOfWeek: true, startTime: true, endTime: true },
    }),
    prisma.dateOverride.findMany({
      where: { userId: fullBooking.userId, date: toDatabaseDate(refDate) },
      select: { date: true, isBlocked: true, startTime: true, endTime: true },
    }),
    prisma.booking.findMany({
      where: {
        userId: fullBooking.userId,
        startTime: bookingDayRange(refDate),
        status: { in: ["PENDING", "CONFIRMED"] },
        id: { not: fullBooking.id }, // Exclude current booking from conflict check
      },
      select: { startTime: true, endTime: true, serviceType: { select: { bufferTime: true } } },
    }),
  ]);

  // Check slot availability
  const sessions: ScheduleSession[] = userSchedules.map((s) => ({
    dayOfWeek: s.dayOfWeek,
    startTime: s.startTime,
    endTime: s.endTime,
  }));

  const overrides: DateOverrideData[] = dateOverrides.map((o) => ({
    date: o.date,
    isBlocked: o.isBlocked,
    startTime: o.startTime,
    endTime: o.endTime,
  }));

  const booked: ExistingBooking[] = existingBookings.map((b) => ({
    startTime: b.startTime,
    endTime: b.endTime,
    bufferTime: b.serviceType.bufferTime,
  }));

  const slots = getAvailableSlots(refDate, sessions, overrides, [...booked, ...calendarBusy], booking.serviceType.duration, buffer);
  const isAvailable = slots.some((s) => s.startTime === newTime && s.available);

  if (!isAvailable) {
    return { success: false, error: "Slot yang dipilih tidak tersedia. Silakan pilih waktu lain." };
  }

  // Update booking with new datetime + increment rescheduleCount
  try {
    await prisma.booking.update({
      where: { id: fullBooking.id },
      data: {
        date: toDatabaseDate(refDate),
        startTime: slotStart,
        endTime: slotEnd,
        rescheduleCount: { increment: 1 },
      },
    });
  } catch (error) {
    return {
      success: false,
      error: isBookingSlotConflict(error)
        ? "Slot ini baru saja dipesan oleh orang lain."
        : "Terjadi kesalahan sistem. Silakan coba lagi.",
    };
  }

  revalidatePath(`/booking/manage/${token}`);
  return { success: true };
}
