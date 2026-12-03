import { toDatabaseDate } from "./booking-date";
import { CalendarFeedError } from "./calendar-feed";
import { prisma } from "./prisma";
import { findNearestSlots, nearestSlotWindow } from "./provider-slots";
import type { DataScope } from "./rbac";

type PractitionerStep = { providerName: string; ownSchedule: boolean };
export type FirstBookingGuide =
  | { step: "service" }
  | ({ step: "schedule" | "calendar" } & PractitionerStep)
  | { step: "preview"; providerName: string; serviceName: string; date: string; startTime: string };

export async function readFirstBookingGuide(scope: DataScope): Promise<FirstBookingGuide | null> {
  if (scope.role !== "OWNER") return null;
  const booking = await prisma.booking.findFirst({ where: scope.userFilter, select: { id: true } });
  if (booking) return null;

  const window = nearestSlotWindow();
  const practitioners = await prisma.user.findMany({
    where: { id: scope.userFilter.userId, role: { not: "RECEPTIONIST" }, deactivatedAt: null, serviceTypes: { some: { isActive: true } } },
    select: {
      id: true, name: true, calendarFeedUrl: true,
      serviceTypes: {
        where: { isActive: true }, distinct: ["userId", "duration", "bufferTime"],
        orderBy: [{ duration: "asc" }, { id: "asc" }],
        select: { name: true, duration: true, bufferTime: true },
      },
      schedules: {
        where: { isActive: true }, select: { dayOfWeek: true, startTime: true, endTime: true },
      },
      dateOverrides: {
        where: { date: { gte: toDatabaseDate(window.today), lte: toDatabaseDate(window.lastDay) } },
        select: { date: true, isBlocked: true, startTime: true, endTime: true },
      },
    },
    orderBy: { id: "asc" },
  });
  if (!practitioners.length) return { step: "service" };

  // Each practitioner edits their own hours. Prefer a next step the owner can take directly.
  practitioners.sort((a, b) => Number(b.id === scope.currentUserId) - Number(a.id === scope.currentUserId));
  const first = practitioners[0];
  let nextStep: "schedule" | "calendar" = "schedule";
  for (const practitioner of practitioners) {
    const { schedules, dateOverrides, serviceTypes, calendarFeedUrl } = practitioner;
    if (!schedules.length && !dateOverrides.some(row => !row.isBlocked && row.startTime && row.endTime)) continue;
    // The clinic has no bookings yet. Share its schedule snapshot across equivalent and distinct services.
    const schedule = { sessions: schedules, overrides: dateOverrides, busy: [] };
    try {
      for (const service of serviceTypes) {
        const [slot] = await findNearestSlots(service, calendarFeedUrl, window, schedule, 1);
        if (slot) return { step: "preview", providerName: practitioner.name, serviceName: service.name, ...slot };
      }
    } catch (error) {
      if (!(error instanceof CalendarFeedError)) throw error;
      if (practitioner.id === first.id) nextStep = "calendar";
    }
  }

  return { step: nextStep, providerName: first.name, ownSchedule: first.id === scope.currentUserId };
}
