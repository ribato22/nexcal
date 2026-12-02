import { buildICalendar } from "@/lib/ical-export";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const headers = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
  };
  const booking = token.length >= 10 ? await prisma.booking.findUnique({
    where: { managementToken: token, status: "CONFIRMED" },
    select: { calendarUid: true, startTime: true, endTime: true, updatedAt: true, rescheduleCount: true },
  }) : null;
  if (!booking) return new Response(null, { status: 404, headers });

  const calendar = buildICalendar([{
    uid: `${booking.calendarUid}@nexcal`,
    start: booking.startTime,
    end: booking.endTime,
    stamp: booking.updatedAt,
    sequence: booking.rescheduleCount,
    status: "CONFIRMED",
    summary: "Janji terkonfirmasi",
  }]);
  return new Response(calendar, { headers: {
    ...headers,
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": 'attachment; filename="janji-nexcal.ics"',
  } });
}
