import type { Prisma } from "@prisma/client";
import { addMinutes, subDays } from "date-fns";
import { bookingDayRange, toDatabaseDate } from "./booking-date";
import { prisma } from "./prisma";
import { getAvailableSlots, type ExistingBooking } from "./slots";

type ServiceSchedule = { userId: string; duration: number; bufferTime: number };

// Serialize allocation across a practitioner's services, including buffers around adjacent visits.
export async function lockProviderSchedule(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
}

export async function readProviderSlots(
  date: Date,
  service: ServiceSchedule,
  calendarBusy: ExistingBooking[],
  db: Prisma.TransactionClient = prisma,
  excludeBookingId?: string,
) {
  const { userId, bufferTime } = service;
  const { gte: dayStart, lt: nextDay } = bookingDayRange(date);
  const [sessions, overrides, bookings] = await Promise.all([
    db.schedule.findMany({
      where: { userId, dayOfWeek: date.getDay(), isActive: true },
      select: { dayOfWeek: true, startTime: true, endTime: true },
    }),
    db.dateOverride.findMany({
      where: { userId, date: toDatabaseDate(date) },
      select: { date: true, isBlocked: true, startTime: true, endTime: true },
    }),
    db.booking.findMany({
      where: {
        userId, status: { in: ["PENDING", "CONFIRMED"] },
        ...(excludeBookingId && { id: { not: excludeBookingId } }),
        // A late visit's buffer can reach the next day in either direction.
        startTime: { gte: subDays(dayStart, 1), lt: addMinutes(nextDay, bufferTime) },
      },
      select: { startTime: true, endTime: true, serviceType: { select: { bufferTime: true } } },
    }),
  ]);
  const busy = bookings.map(({ startTime, endTime, serviceType }) => ({
    startTime, endTime, bufferTime: serviceType.bufferTime,
  }));
  return getAvailableSlots(date, sessions, overrides, [...busy, ...calendarBusy], service.duration, bufferTime);
}
