import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDays, addWeeks, format, nextMonday } from "date-fns";
import nextCache from "next/cache";

test("Google Calendar receives private appointments at the correct instants, including virtual bookings", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { pushBookingToCalendar } = await import("../src/lib/gcal");
  const { prisma } = await import("../src/lib/prisma");
  const fixture = randomUUID();
  const clinic = await prisma.organization.create({
    data: {
      name: "Calendar fixture", slug: fixture, gcalClientId: "fixture", gcalClientSecret: "fixture",
      members: { create: {
        name: "Provider", email: `${fixture}@example.invalid`, hashedPassword: "unused",
        googleAccessToken: "fixture", googleRefreshToken: "fixture", googleTokenExpiry: addDays(new Date(), 1),
      } },
    },
    select: { id: true, members: { select: { id: true } } },
  });
  const userId = clinic.members[0].id;
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: userId } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const startTime = new Date(2035, 0, 9, 0, 15);
  const endTime = new Date(2035, 0, 9, 0, 45);
  const timeZone = "Asia/Jakarta";
  const service = await prisma.serviceType.create({ data: { userId, name: "Private consultation", duration: 30, isVirtual: true } });
  const booking = await prisma.booking.create({ data: {
    userId, serviceTypeId: service.id, date: startTime, startTime, endTime,
    patientName: "Private patient", patientPhone: "0000000000", patientNotes: "Sensitive fixture note",
  } });
  const details = {
    userId, organizationId: clinic.id, startTime, endTime, bookingId: booking.id,
    patientName: booking.patientName, patientPhone: booking.patientPhone, serviceName: service.name,
    notes: booking.patientNotes, clinicName: "Private clinic",
  };
  const createEventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const mockMeetUrl = "https://meet.google.com/fixture";
  const post = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.method, "POST");
    assert.ok(url === createEventsUrl || url === createEventsUrl + "?conferenceDataVersion=1");
    return Response.json({ hangoutLink: mockMeetUrl });
  });
  const expected = {
    summary: "Janji terkonfirmasi", visibility: "private",
    start: { dateTime: startTime.toISOString(), timeZone }, end: { dateTime: endTime.toISOString(), timeZone },
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
  };
  assert.equal(await pushBookingToCalendar(details), null);
  assert.equal(post.mock.calls[0].arguments[0], createEventsUrl);
  assert.deepEqual(JSON.parse(String(post.mock.calls[0].arguments[1]?.body)), expected);

  assert.equal(await pushBookingToCalendar({ ...details, isVirtual: true }), mockMeetUrl);
  assert.equal(post.mock.calls[1].arguments[0], createEventsUrl + "?conferenceDataVersion=1");
  const virtualEvent = JSON.parse(String(post.mock.calls[1].arguments[1]?.body));
  const requestId = virtualEvent.conferenceData?.createRequest?.requestId;
  assert.ok(typeof requestId === "string" && requestId.length > 0 && !requestId.includes(booking.id));
  assert.deepEqual(virtualEvent, {
    ...expected, conferenceData: { createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
  });
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).meetingUrl, mockMeetUrl);
  assert.equal(post.mock.callCount(), 2);
});

test("booking and rescheduling preserve the selected calendar date in PostgreSQL", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.MULTIWA_API_URL = "";
  const { createBookingAction } = await import("../src/actions/booking");
  const { getBookingByToken, rescheduleBookingByPatient } = await import("../src/actions/booking-manage");
  const { getAvailableSlotsAction } = await import("../src/actions/slots");
  const { prisma } = await import("../src/lib/prisma");
  // Next normally invalidates the portal cache inside a request context.
  t.mock.method(nextCache, "revalidatePath", () => {});
  t.after(() => prisma.$disconnect());
  const provider = await prisma.user.create({
    data: {
      email: `calendar-date-${randomUUID()}@example.invalid`,
      name: "Calendar date fixture",
      hashedPassword: "unused",
      serviceTypes: { create: { name: "Free appointment", duration: 30 } },
      schedules: { create: [1, 2].map(dayOfWeek => ({ dayOfWeek, startTime: "09:00", endTime: "10:00" })) },
    },
    include: { serviceTypes: true },
  });
  const serviceId = provider.serviceTypes[0].id;
  const monday = nextMonday(addWeeks(new Date(), 1));
  const firstDate = format(monday, "yyyy-MM-dd");
  const newDate = format(addDays(monday, 1), "yyyy-MM-dd");

  async function isAvailable(date: string) {
    const result = await getAvailableSlotsAction(date, serviceId);
    assert.equal(result.error, null);
    const slot = result.slots.find(item => item.startTime === "09:00");
    assert.ok(slot);
    return slot.available;
  }

  try {
    const form = new FormData();
    form.set("serviceTypeId", serviceId);
    form.set("date", firstDate);
    form.set("startTime", "09:00");
    form.set("patientName", "Calendar Test");
    form.set("patientPhone", "0000000000");
    const result = await createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
    assert.equal(result.error, null);
    assert.ok(result.bookingId);
    assert.equal(result.summary?.date, firstDate);
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: result.bookingId } });
    assert.equal(booking.date.toISOString().slice(0, 10), firstDate);
    assert.equal(await isAvailable(firstDate), false);

    // Some earlier installations stored the previous calendar date for this same time slot.
    const legacyDate = format(addDays(monday, -1), "yyyy-MM-dd");
    await prisma.booking.update({ where: { id: booking.id }, data: { date: new Date(legacyDate) } });
    const legacy = await getBookingByToken(booking.managementToken);
    assert.equal(legacy?.date.toISOString().slice(0, 10), firstDate);
    assert.equal(await isAvailable(firstDate), false);

    const holiday = await prisma.dateOverride.create({
      data: { userId: provider.id, date: new Date(newDate), isBlocked: true },
    });
    assert.deepEqual(await getAvailableSlotsAction(newDate, serviceId), { slots: [], error: null });
    const refused = await rescheduleBookingByPatient(booking.managementToken, newDate, "09:00");
    assert.equal(refused.success, false);
    await prisma.dateOverride.delete({ where: { id: holiday.id } });

    const moved = await rescheduleBookingByPatient(booking.managementToken, newDate, "09:00");
    assert.equal(moved.success, true, moved.error);
    const stored = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    assert.equal(stored.date.toISOString().slice(0, 10), newDate);
    const portal = await getBookingByToken(booking.managementToken);
    assert.ok(portal);
    assert.equal(portal.date.toISOString().slice(0, 10), newDate);
    assert.equal(portal.rescheduleCount, 1);
    assert.equal(await isAvailable(firstDate), true);
    assert.equal(await isAvailable(newDate), false);
  } finally {
    await prisma.booking.deleteMany({ where: { userId: provider.id } });
    await prisma.user.delete({ where: { id: provider.id } });
  }
});
