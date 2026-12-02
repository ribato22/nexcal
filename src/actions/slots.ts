"use server";

import { prisma } from "@/lib/prisma";
import { bookingDayRange, toDatabaseDate } from "@/lib/booking-date";
import { CalendarFeedError, getCalendarBusyPeriods } from "@/lib/calendar-feed";
import { getAvailableSlots, type TimeSlot, type ScheduleSession, type DateOverrideData, type ExistingBooking } from "@/lib/slots";
import { parse } from "date-fns";

/**
 * Mengambil daftar provider (staf/praktisi) untuk halaman publik booking.
 * Hanya menampilkan user yang memiliki layanan aktif.
 */
export async function getProviders(): Promise<
  Array<{ id: string; name: string; clinicName: string | null }>
> {
  return prisma.user.findMany({
    where: {
      serviceTypes: { some: { isActive: true } },
    },
    select: {
      id: true,
      name: true,
      clinicName: true,
    },
    orderBy: { name: "asc" },
  });
}

/**
 * Mengambil slot yang tersedia untuk tanggal dan layanan tertentu.
 * Dipanggil dari halaman publik booking (tanpa auth).
 */
export async function getAvailableSlotsAction(
  dateStr: string,
  serviceTypeId: string
): Promise<{ slots: TimeSlot[]; error: string | null }> {
  try {
    const service = await prisma.serviceType.findUnique({
      where: { id: serviceTypeId, isActive: true },
      select: { duration: true, bufferTime: true, userId: true, user: { select: { calendarFeedUrl: true } } },
    });

    if (!service) {
      return { slots: [], error: "Layanan sudah tidak tersedia. Muat ulang halaman untuk memilih layanan lain." };
    }

    const targetDate = parse(dateStr, "yyyy-MM-dd", new Date());
    if (!Number.isFinite(+targetDate)) return { slots: [], error: "Tanggal tidak valid." };
    const userId = service.userId;

    const [schedules, overrides, bookings, calendarBusy] = await Promise.all([
      prisma.schedule.findMany({
        where: { userId, isActive: true },
        select: { dayOfWeek: true, startTime: true, endTime: true },
      }),
      prisma.dateOverride.findMany({
        where: { userId, date: toDatabaseDate(targetDate) },
        select: { date: true, isBlocked: true, startTime: true, endTime: true },
      }),
      prisma.booking.findMany({
        where: {
          userId,
          startTime: bookingDayRange(targetDate),
          status: { in: ["PENDING", "CONFIRMED"] },
        },
        select: { startTime: true, endTime: true, serviceType: { select: { bufferTime: true } } },
      }),
      getCalendarBusyPeriods(service.user.calendarFeedUrl, targetDate, service.bufferTime),
    ]);

    const scheduleSessions: ScheduleSession[] = schedules.map((s: { dayOfWeek: number; startTime: string; endTime: string }) => ({
      dayOfWeek: s.dayOfWeek,
      startTime: s.startTime,
      endTime: s.endTime,
    }));

    const dateOverrides: DateOverrideData[] = overrides.map((o: { date: Date; isBlocked: boolean; startTime: string | null; endTime: string | null }) => ({
      date: o.date,
      isBlocked: o.isBlocked,
      startTime: o.startTime,
      endTime: o.endTime,
    }));

    const existingBookings: ExistingBooking[] = bookings.map((b: { startTime: Date; endTime: Date; serviceType: { bufferTime: number } }) => ({
      startTime: b.startTime,
      endTime: b.endTime,
      bufferTime: b.serviceType.bufferTime,
    }));

    const slots = getAvailableSlots(
      targetDate,
      scheduleSessions,
      dateOverrides,
      [...existingBookings, ...calendarBusy],
      service.duration,
      service.bufferTime
    );

    return { slots, error: null };
  } catch (error) {
    return { slots: [], error: error instanceof CalendarFeedError ? error.message : "Gagal memuat slot. Silakan coba lagi." };
  }
}

/**
 * Mengambil daftar layanan aktif milik provider tertentu (untuk halaman publik).
 */
export async function getActiveServices(providerId?: string) {
  return prisma.serviceType.findMany({
    where: {
      isActive: true,
      ...(providerId ? { userId: providerId } : {}),
    },
    select: {
      id: true,
      name: true,
      duration: true,
      price: true,
      dpPercentage: true,
      description: true,
      color: true,
      userId: true,
      user: { select: { name: true } },
    },
    orderBy: { name: "asc" },
  });
}
