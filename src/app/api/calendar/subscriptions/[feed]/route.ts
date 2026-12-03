import { subscriptionHash } from "@/lib/calendar-subscription";
import { buildICalendar } from "@/lib/ical-export";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const privateHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

export async function GET(_request: Request, { params }: { params: Promise<{ feed: string }> }) {
  const hash = subscriptionHash((await params).feed);
  if (!hash) return new Response(null, { status: 404, headers: privateHeaders });
  const user = await prisma.user.findUnique({
    where: { calendarSubscriptionHash: hash, deactivatedAt: null, role: { not: "RECEPTIONIST" } },
    select: { bookings: {
      where: { status: "CONFIRMED" },
      select: { calendarUid: true, startTime: true, endTime: true, updatedAt: true, rescheduleCount: true },
      orderBy: [{ startTime: "asc" }, { calendarUid: "asc" }],
    } },
  });
  if (!user) return new Response(null, { status: 404, headers: privateHeaders });
  const events = user.bookings.map(booking => ({
    uid: booking.calendarUid + "@nexcal",
    start: booking.startTime, end: booking.endTime, stamp: booking.updatedAt,
    summary: "Janji terkonfirmasi", sequence: booking.rescheduleCount,
  }));
  return new Response(buildICalendar(events), { headers: {
    ...privateHeaders, "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'inline; filename="nexcal.ics"',
  } });
}
