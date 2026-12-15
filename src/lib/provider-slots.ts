import type { Prisma } from "@prisma/client";
import { addDays, addMinutes, format, startOfDay, subDays } from "date-fns";
import { toDatabaseDate } from "./booking-date";
import { getCalendarBusyPeriods } from "./calendar-feed";
import { prisma } from "./prisma";
import { expireDepositHolds } from "./payment/deposit-hold";
import { getAvailableSlots, type ExistingBooking } from "./slots";

type ServiceSchedule = { userId: string; duration: number; bufferTime: number };

// Serialize allocation across a practitioner's services, including buffers around adjacent visits.
export async function lockProviderSchedule(tx: Prisma.TransactionClient, userId: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
}

async function readScheduleRange(
  firstDay: Date,
  lastDay: Date,
  service: ServiceSchedule,
  db: Prisma.TransactionClient,
  excludeBookingId?: string,
  expireHolds = true,
) {
  const { userId, bufferTime } = service;
  if (expireHolds) await expireDepositHolds(db, { userId });
  const [sessions, overrides, bookings] = await Promise.all([
    db.schedule.findMany({
      where: { userId, isActive: true },
      select: { dayOfWeek: true, startTime: true, endTime: true },
    }),
    db.dateOverride.findMany({
      where: { userId, date: { gte: toDatabaseDate(firstDay), lte: toDatabaseDate(lastDay) } },
      select: { date: true, isBlocked: true, startTime: true, endTime: true },
    }),
    db.booking.findMany({
      where: {
        userId, status: { in: ["PENDING", "CONFIRMED"] },
        ...(excludeBookingId && { id: { not: excludeBookingId } }),
        // A late visit's buffer can reach the next day in either direction.
        startTime: { gte: subDays(startOfDay(firstDay), 1), lt: addMinutes(addDays(startOfDay(lastDay), 1), bufferTime) },
      },
      select: { startTime: true, endTime: true, serviceType: { select: { bufferTime: true } } },
    }),
  ]);
  const busy = bookings.map(({ startTime, endTime, serviceType }) => ({
    startTime, endTime, bufferTime: serviceType.bufferTime,
  }));
  return { sessions, overrides, busy };
}

export async function readProviderSlots(
  date: Date, service: ServiceSchedule, calendarBusy: ExistingBooking[],
  db: Prisma.TransactionClient = prisma, excludeBookingId?: string,
  options?: { expireHolds: boolean },
) {
  const { sessions, overrides, busy } = await readScheduleRange(date, date, service, db, excludeBookingId, options?.expireHolds);
  return getAvailableSlots(date, sessions, overrides, [...busy, ...calendarBusy], service.duration, service.bufferTime);
}

export function nearestSlotWindow() {
  const today = startOfDay(new Date());
  return { today, lastDay: addDays(today, 29) };
}

export async function readNearestProviderSlots(service: ServiceSchedule, feedUrl: string | null) {
  const window = nearestSlotWindow();
  const schedule = await readScheduleRange(window.today, window.lastDay, service, prisma);
  return findNearestSlots(service, feedUrl, window, schedule, 3);
}

export async function findNearestSlots(
  service: Pick<ServiceSchedule, "duration" | "bufferTime">,
  feedUrl: string | null,
  { today, lastDay }: ReturnType<typeof nearestSlotWindow>,
  { sessions, overrides, busy }: Awaited<ReturnType<typeof readScheduleRange>>,
  limit: number,
) {
  const suggestions: { date: string; startTime: string }[] = [];
  for (let day = today; day <= lastDay && suggestions.length < limit; day = addDays(day, 1)) {
    const override = overrides.find(row => +row.date === +toDatabaseDate(day));
    if (override?.isBlocked || (!override?.startTime && !sessions.some(s => s.dayOfWeek === day.getDay()))) continue;
    const calendar = await getCalendarBusyPeriods(feedUrl, day, service.bufferTime);
    const slots = getAvailableSlots(day, sessions, overrides, [...busy, ...calendar], service.duration, service.bufferTime);
    const times = [...new Set(slots.filter(slot => slot.available).map(slot => slot.startTime))].sort();
    const date = format(day, "yyyy-MM-dd");
    suggestions.push(...times.slice(0, limit - suggestions.length).map(startTime => ({ date, startTime })));
  }
  return suggestions;
}
