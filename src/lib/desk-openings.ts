import { format } from "date-fns";
import { bookingDayRange } from "./booking-date";
import { CalendarFeedError, getCalendarBusyPeriods } from "./calendar-feed";
import { DeskVisitError, loadDeskService } from "./desk-visit";
import { prisma } from "./prisma";
import { readProviderSlots } from "./provider-slots";
import { conflictingContact, priority, readHandlers, waitlistPageSize } from "./waitlist-contact";

async function availableTimes(actorId: string, serviceId: string, day: Date) {
  const service = await loadDeskService(actorId, serviceId);
  const busy = await getCalendarBusyPeriods(service.calendarFeedUrl, day, service.bufferTime);
  // Polling the dashboard must never cancel a pending booking.
  const slots = await readProviderSlots(day, service, busy, prisma, undefined, { expireHolds: false });
  return { service, times: new Set(slots.filter(s => s.available).map(s => s.startTime)) };
}

export async function readDeskOpenings(actorId: string, organizationId: string, now: Date) {
  const { gte: day, lt } = bookingDayRange(now);
  const entries = await prisma.waitlistEntry.findMany({
    where: { organizationId, serviceType: { user: { organizationId } }, startTime: { gt: now, lt } },
    orderBy: [{ startTime: "asc" }, ...priority],
    select: { id: true, startTime: true, serviceTypeId: true, serviceType: { select: { userId: true } } },
  });
  // Keep the head's position in the full future list, including occupied and inactive rows.
  const queues = new Map<string, { head: typeof entries[number]; page: number; waiting: number }>();
  entries.forEach((head, index) => {
    const key = head.serviceTypeId + ":" + +head.startTime;
    const queue = queues.get(key);
    if (queue) queue.waiting++;
    else queues.set(key, { head, page: 1 + Math.floor(index / waitlistPageSize), waiting: 1 });
  });

  const providers = [...new Set(entries.map(row => row.serviceType.userId))];
  const handlers = await readHandlers(prisma, organizationId, providers, now);
  const schedules = new Map<string, ReturnType<typeof availableTimes>>();
  let availabilityUnknown = false;
  const results = await Promise.all(Array.from(queues.values(), async ({ head, page, waiting }) => {
    const { serviceTypeId, startTime } = head;
    const schedule = schedules.get(serviceTypeId) ?? availableTimes(actorId, serviceTypeId, day);
    schedules.set(serviceTypeId, schedule);
    try {
      const { service, times } = await schedule;
      if (service.organizationId !== organizationId || !times.has(format(startTime, "HH:mm"))) return null;
      if (handlers.some(row => row.id === head.id) ||
          conflictingContact(handlers, { id: head.id, startTime, serviceType: service })) return null;
      return {
        start: +startTime, practitioner: service.providerName, practitionerId: service.userId,
        service: service.name, entryId: head.id, waiting, page,
      };
    } catch (error) {
      if (error instanceof CalendarFeedError) availabilityUnknown = true;
      else if (!(error instanceof DeskVisitError)) throw error;
      return null;
    }
  }));
  return { openings: results.filter(row => row !== null), availabilityUnknown };
}
