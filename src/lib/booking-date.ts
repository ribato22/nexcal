import { addDays, formatISO, parseISO, startOfDay } from "date-fns";

// Prisma represents a PostgreSQL DATE as midnight UTC. Scheduling uses the local calendar.
export function toDatabaseDate(localDate: Date): Date {
  return new Date(formatISO(localDate, { representation: "date" }));
}

export function fromDatabaseDate(date: Date): Date {
  return parseISO(date.toISOString().slice(0, 10));
}

// Slots are generated in the scheduling server's time zone. Pass that zone explicitly to clients.
export function formatBookingTime(value: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

export function bookingDayRange(day: Date, days = 1) {
  return { gte: startOfDay(day), lt: startOfDay(addDays(day, days)) };
}
