import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { addDays, addWeeks, format, nextMonday } from "date-fns";
import nextCache from "next/cache";

test("Google Calendar receives private appointments at the correct instants, including virtual bookings", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { reconcileBookingCalendar } = await import("../src/lib/gcal");
  const { prisma } = await import("../src/lib/prisma");
  const fixture = randomUUID();
  const grantId = randomUUID();
  const clinic = await prisma.organization.create({
    data: {
      name: "Calendar fixture", slug: fixture, gcalClientId: "fixture", gcalClientSecret: "fixture",
      members: { create: {
        name: "Provider", email: `${fixture}@example.invalid`, hashedPassword: "unused",
        googleAccessToken: "fixture", googleRefreshToken: "fixture", googleTokenExpiry: addDays(new Date(), 1),
        googleCalendarGrantId: grantId,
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
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const service = await prisma.serviceType.create({ data: { userId, name: "Private consultation", duration: 30, isVirtual: true } });
  const booking = await prisma.booking.create({ data: {
    userId, serviceTypeId: service.id, date: startTime, startTime, endTime,
    patientName: "Private patient", patientPhone: "0000000000", patientNotes: "Sensitive fixture note",
  } });
  const details = {
    grantId, eventId: randomUUID().replaceAll("-", ""), revision: 1, operation: "upsert" as const,
    userId, organizationId: clinic.id, startTime, endTime, bookingId: booking.id,
    patientName: booking.patientName, patientPhone: booking.patientPhone, serviceName: service.name,
    notes: booking.patientNotes, clinicName: "Private clinic",
  };
  const createEventsUrl = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const mockMeetUrl = "https://meet.google.com/fixture";
  const post = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const target = new URL(url);
    if (init.method === "GET") {
      assert.equal(target.origin + target.pathname, createEventsUrl + "/" + details.eventId);
      return new Response(null, { status: 404 });
    }
    assert.equal(init.method, "POST");
    assert.equal(target.origin + target.pathname, createEventsUrl);
    const event = JSON.parse(String(init.body));
    return Response.json({ ...event, etag: '"fixture"', hangoutLink: mockMeetUrl });
  });
  const expected = {
    id: details.eventId, summary: "Janji terkonfirmasi", visibility: "private",
    start: { dateTime: startTime.toISOString(), timeZone }, end: { dateTime: endTime.toISOString(), timeZone },
    extendedProperties: { private: { nexcalEvent: details.eventId, nexcalRevision: "1" } },
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 30 }] },
  };
  assert.deepEqual(await reconcileBookingCalendar({ ...details, isVirtual: false }), { meetingUrl: null });
  assert.equal(new URL(String(post.mock.calls[1].arguments[0])).searchParams.has("conferenceDataVersion"), false);
  assert.deepEqual(JSON.parse(String(post.mock.calls[1].arguments[1]?.body)), expected);

  assert.deepEqual(await reconcileBookingCalendar({ ...details, isVirtual: true }), { meetingUrl: mockMeetUrl });
  assert.equal(new URL(String(post.mock.calls[3].arguments[0])).searchParams.get("conferenceDataVersion"), "1");
  const virtualEvent = JSON.parse(String(post.mock.calls[3].arguments[1]?.body));
  assert.deepEqual(virtualEvent, {
    ...expected, summary: "Janji NexCal", conferenceData: { createRequest: { requestId: details.eventId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
  });
  assert.equal(post.mock.callCount(), 4);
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
    form.set("patientPhone", "080000000000");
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
    const refused = await rescheduleBookingByPatient(booking.managementToken, newDate, "09:00", booking.rescheduleCount);
    assert.equal(refused.success, false);
    await prisma.dateOverride.delete({ where: { id: holiday.id } });

    const moved = await rescheduleBookingByPatient(booking.managementToken, newDate, "09:00", booking.rescheduleCount);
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

test("booking and rescheduling check the current availability of the service and practitioner", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { createBookingAction } = await import("../src/actions/booking");
  const { getAvailableSlotsAction } = await import("../src/actions/slots");
  const { getBookingByToken, rescheduleBookingByPatient } = await import("../src/actions/booking-manage");
  t.mock.method(nextCache, "revalidatePath", () => {});
  const outbound = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected outbound request"); });
  const monday = nextMonday(addWeeks(new Date(), 1));
  const day = format(monday, "yyyy-MM-dd");
  const provider = await prisma.user.create({
    data: {
      email: `service-availability-${randomUUID()}@example.invalid`, name: "Service availability fixture", hashedPassword: "unused",
      serviceTypes: { create: { name: "Consultation", duration: 30, price: 350000, dpPercentage: 50 } },
      schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "11:00" } },
    },
    include: { serviceTypes: true },
  });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { userId: provider.id } });
      await prisma.user.delete({ where: { id: provider.id } });
    } finally { await prisma.$disconnect(); }
  });
  const serviceId = provider.serviceTypes[0].id;
  const existing = await prisma.booking.create({
    data: {
      serviceTypeId: serviceId, userId: provider.id, date: new Date(day),
      startTime: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 9),
      endTime: new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 9, 30),
      patientName: "Existing patient", patientPhone: "0000000000",
    },
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({
    serviceTypeId: serviceId, date: day, startTime: "10:00", patientName: "New patient", patientPhone: "080000000000",
  })) form.set(key, value);

  const open = await getAvailableSlotsAction(day, serviceId);
  assert.ok(open.slots.some(slot => slot.startTime === "10:00" && slot.available));
  async function waitingForLock(pid: number) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      // A second request might queue behind the first waiter.
      const [row] = await prisma.$queryRaw<{ count: number }[]>`
        WITH RECURSIVE queue(pid) AS (
          SELECT ${pid}::integer
          UNION
          SELECT a.pid FROM pg_stat_activity a JOIN queue q ON q.pid = ANY(pg_blocking_pids(a.pid))
        )
        SELECT count(*)::integer AS count FROM queue WHERE pid <> ${pid}::integer`;
      if (row.count === 2) return true;
      await delay(10);
    }
    return false;
  }
  await t.test("an in-flight booking and patient reschedule recheck the practitioner after deactivation commits", async () => {
    const { requests, waiting } = await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: provider.id }, data: { deactivatedAt: new Date() } });
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      // Other transactions still see the active practitioner while this update is uncommitted.
      const requests = Promise.all([
        createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form),
        rescheduleBookingByPatient(existing.managementToken, day, "10:30", existing.rescheduleCount),
      ]);
      return { requests, waiting: await waitingForLock(pid) };
    }, { timeout: 10000 });
    const [created, moved] = await requests;
    assert.ok(waiting, "Both requests must be waiting on the practitioner's uncommitted deactivation");
    assert.equal(created.success, false);
    assert.match(created.error ?? "", /layanan sudah tidak tersedia/i);
    assert.equal(moved.success, false);
    assert.match(moved.error ?? "", /praktisi sudah nonaktif/i);
    assert.deepEqual(await prisma.booking.findMany({ where: { userId: provider.id } }), [existing]);
    await prisma.user.update({ where: { id: provider.id }, data: { deactivatedAt: null } });
  });
  await t.test("an in-flight cancellation or reschedule cannot commit against an unseen revision", async () => {
    const { cancelBookingByPatient } = await import("../src/actions/booking-manage");
    const { requests, waiting } = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${provider.id} FOR NO KEY UPDATE`;
      const movedAtDesk = { rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 } };
      const where = { id: existing.id };
      await tx.booking.update({ where, data: { ...movedAtDesk, startTime: new Date(+existing.startTime + 1800000), endTime: new Date(+existing.endTime + 1800000) } });
      await tx.booking.update({ where, data: { ...movedAtDesk, startTime: existing.startTime, endTime: existing.endTime } });
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const requests = Promise.all([
        cancelBookingByPatient(existing.managementToken, existing.rescheduleCount),
        rescheduleBookingByPatient(existing.managementToken, day, "10:30", existing.rescheduleCount),
      ]);
      return { requests, waiting: await waitingForLock(pid) };
    }, { timeout: 10000 });
    const outcomes = await requests;
    assert.ok(waiting, "Both requests must read the old booking and wait for the clinic's changes to commit");
    assert.ok(outcomes.every(result => !result.success && result.scheduleChanged));
    const saved = await prisma.booking.findUniqueOrThrow({ where: { id: existing.id } });
    assert.deepEqual([saved.startTime, saved.status, saved.rescheduleCount, saved.deskRescheduleCount],
      [existing.startTime, existing.status, 2, 2]);
  });
  await prisma.serviceType.update({ where: { id: serviceId }, data: { isActive: false } });
  const attempt = await createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
  assert.equal(attempt.success, false);
  assert.match(attempt.error ?? "", /layanan/i);
  assert.equal(attempt.bookingId, null);
  assert.equal(attempt.summary, null);
  const closed = await getAvailableSlotsAction(day, serviceId);
  assert.deepEqual(closed.slots, []);
  assert.match(closed.error ?? "", /layanan/i);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId: serviceId } }), 1);
  assert.equal(outbound.mock.callCount(), 0);

  const reviewed = await getBookingByToken(existing.managementToken);
  assert.ok(reviewed);
  const moved = await rescheduleBookingByPatient(existing.managementToken, day, "10:00", reviewed.scheduleRevision);
  assert.equal(moved.success, true, moved.error);
});

test("the private slot picker and final change apply the same schedule, booking and notice rules", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { getRescheduleTimes, rescheduleBookingByPatient } = await import("../src/actions/booking-manage");
  t.mock.method(nextCache, "revalidatePath", () => {});
  const monday = nextMonday(addWeeks(new Date(), 2));
  const day = format(monday, "yyyy-MM-dd");
  const at = (hour: number, minute = 0) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), hour, minute);
  const provider = await prisma.user.create({
    data: {
      email: `reschedule-${randomUUID()}@example.invalid`, name: "Reschedule fixture", hashedPassword: "unused",
      serviceTypes: { create: { name: "Archived consultation", duration: 30, bufferTime: 15, isActive: false } },
      schedules: { create: { dayOfWeek: 1, startTime: "15:00", endTime: "16:00" } },
      dateOverrides: { create: { date: new Date(day), isBlocked: false, startTime: "09:00", endTime: "13:00" } },
    },
    include: { serviceTypes: true },
  });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { userId: provider.id } });
      await prisma.user.delete({ where: { id: provider.id } });
    } finally { await prisma.$disconnect(); }
  });
  const base = { userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, date: new Date(day), patientPhone: "0000000000" };
  const visit = await prisma.booking.create({ data: { ...base, patientName: "Patient", startTime: at(9), endTime: at(9,30) } });
  const token = visit.managementToken;
  await prisma.booking.create({ data: { ...base, patientName: "Booked", startTime: at(10), endTime: at(10,30) } });
  assert.deepEqual((await getRescheduleTimes(token, day, visit.rescheduleCount)).times, ["11:00", "11:30", "12:00", "12:30"]);
  const later = await prisma.booking.create({ data: {
    ...base, date: new Date(format(addWeeks(monday, 2), "yyyy-MM-dd")), patientName: "Later visit",
    startTime: addWeeks(at(9), 2), endTime: addWeeks(at(9, 30), 2),
  } });
  assert.ok((await getRescheduleTimes("invalid-token", day, visit.rescheduleCount)).error);
  assert.ok((await getRescheduleTimes(token, "2030-02-31", visit.rescheduleCount)).error);
  const today = format(new Date(), "yyyy-MM-dd");
  assert.deepEqual((await getRescheduleTimes(token, today, visit.rescheduleCount)).times, []);
  assert.equal((await rescheduleBookingByPatient(token, day, "09:00", visit.rescheduleCount)).success, false);
  await prisma.booking.create({ data: { ...base, patientName: "New booking", startTime: at(11), endTime: at(11,30) } });
  assert.equal((await rescheduleBookingByPatient(token, day, "11:00", visit.rescheduleCount)).success, false);
  const attempts = await Promise.all(["12:00", "12:30"].map(time => rescheduleBookingByPatient(token, day, time, visit.rescheduleCount)));
  assert.equal(attempts.filter(result => result.success).length, 1);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } })).rescheduleCount, 1);
  assert.ok((await getRescheduleTimes(token, day, 1)).error);

  await t.test("availability includes buffers crossing the start of the selected day", async () => {
    const tuesday = format(addDays(monday, 1), "yyyy-MM-dd");
    await prisma.dateOverride.create({ data: { userId: provider.id, date: new Date(tuesday), startTime: "00:00", endTime: "01:00", isBlocked: false } });
    await prisma.booking.create({ data: { ...base, patientName: "Late appointment", startTime: at(23, 25), endTime: at(23, 55) } });
    assert.deepEqual((await getRescheduleTimes(later.managementToken, tuesday, later.rescheduleCount)).times, ["00:30"]);
  });
  await t.test("the notice period applies to the current appointment and the proposed time", async (st) => {
    await prisma.dateOverride.updateMany({ where: { userId: provider.id, date: new Date(day) }, data: { endTime: "14:00" } });
    assert.ok((await getRescheduleTimes(later.managementToken, day, later.rescheduleCount)).times.includes("09:00"));
    st.mock.timers.enable({ apis: ["Date"], now: addDays(at(11, 45), -1) });
    const early = await prisma.booking.findFirstOrThrow({ where: { userId: provider.id, patientName: "Booked" } });
    assert.ok((await getRescheduleTimes(early.managementToken, day, early.rescheduleCount)).error);
    const offered = await getRescheduleTimes(later.managementToken, day, later.rescheduleCount);
    assert.equal(offered.error, null);
    assert.ok(offered.times.includes("13:30"));
    assert.ok(offered.times.every(time => time >= "11:45"));
    assert.equal((await rescheduleBookingByPatient(later.managementToken, day, "09:00", later.rescheduleCount)).success, false);
  });
  await t.test("a new booking and simultaneous reschedule cannot claim adjacent slots inside the buffer", async () => {
    const { createBookingAction } = await import("../src/actions/booking");
    await prisma.serviceType.update({ where: { id: base.serviceTypeId }, data: { isActive: true } });
    const targetDay = format(addWeeks(monday, 1), "yyyy-MM-dd");
    assert.deepEqual((await getRescheduleTimes(later.managementToken, targetDay, later.rescheduleCount)).times, ["15:00", "15:30"]);
    const form = new FormData();
    for (const [key, value] of Object.entries({
      serviceTypeId: base.serviceTypeId, date: targetDay, startTime: "15:00", patientName: "Another patient", patientPhone: "080000000000",
    })) form.set(key, value);
    const attempts = await Promise.all([
      createBookingAction({ success: false, error: null, summary: null, bookingId: null }, form),
      rescheduleBookingByPatient(later.managementToken, targetDay, "15:30", later.rescheduleCount),
    ]);
    assert.equal(attempts.filter(result => result.success).length, 1);
    assert.equal(await prisma.booking.count({ where: { userId: provider.id, date: new Date(targetDay) } }), 1);
  });
});
