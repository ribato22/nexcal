import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";

test("suggestions exclude external busy time, holidays and service buffers; stale quotes cannot create appointments", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.MIDTRANS_SERVER_KEY = "";
  const { prisma } = await import("../src/lib/prisma");
  const day = addDays(startOfDay(new Date()), 1);
  const display = format(day, "yyyy-MM-dd");
  const intDate = new Date(display);
  const utc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const busyStart = setHours(day, 10);
  const loader = createRequire(__filename);
  const moduleId = loader.resolve("../src/lib/calendar-feed-download");
  const previous = loader.cache[moduleId];
  const feed = new Module(moduleId);
  const feedUrl = "https://calendar.example.invalid/test.ics";
  feed.exports = { downloadCalendarFeed: async (url: string) => {
    if (url !== feedUrl) throw Error("Fixture unavailable");
    return ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:busy-fixture",
      "DTSTART:" + utc(busyStart), "DTEND:" + utc(addMinutes(busyStart, 30)),
      "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  } };
  loader.cache[moduleId] = feed;
  t.after(() => { if (previous) loader.cache[moduleId] = previous; else delete loader.cache[moduleId]; });
  const org = await prisma.organization.create({ data: {
    name: "Calendar fixture", slug: randomUUID(),
    members: { create: {
      name: "Fixture", email: randomUUID() + "@example.invalid", hashedPassword: "unused", calendarFeedUrl: feedUrl,
      serviceTypes: { create: { name: "Consultation", duration: 30, bufferTime: 10, price: 350000, dpPercentage: 50 } },
      schedules: { create: { dayOfWeek: new Date().getDay(), startTime: "00:00", endTime: "23:00" } },
      dateOverrides: { create: [
        { date: new Date(format(new Date(), "yyyy-MM-dd")), isBlocked: true },
        { date: intDate, isBlocked: false, startTime: "09:00", endTime: "12:00" },
      ] },
    } },
  }, include: { members: { include: { serviceTypes: true } } } });
  const provider = org.members[0];
  const serviceTypeId = provider.serviceTypes[0].id;
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: provider.id } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });
  await prisma.booking.create({ data: {
    userId: provider.id, serviceTypeId, date: intDate, startTime: setHours(day, 9), endTime: addMinutes(setHours(day, 9), 30),
    patientName: "Fixture", patientPhone: "0000000000",
  } });
  const { getActiveServices, getAvailableSlotsAction, getNearestSlotsAction } = await import("../src/actions/slots");
  const { createBookingAction } = await import("../src/actions/booking");
  const expected = ["10:30", "11:00", "11:30"];
  assert.deepEqual(await getNearestSlotsAction(serviceTypeId), {
    suggestions: expected.map(startTime => ({ startTime, date: display })), error: null,
  });
  assert.deepEqual((await getAvailableSlotsAction(display, serviceTypeId)).slots.filter(row => row.available).map(s => s.startTime), expected);
  assert.equal((await getActiveServices(provider.id))[0].dueNow, 0);
  const form = new FormData();
  Object.entries({ serviceTypeId, patientName: "Fixture", patientPhone: "080000000000", date: display, startTime: "10:30",
    expectedTotal: "350000", expectedDueNow: "175000" }).forEach(([key, value]) => form.set(key, value));
  const submit = () => createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
  assert.match((await submit()).error ?? "", /biaya telah berubah/i);
  await prisma.organization.update({ where: { id: org.id }, data: { midtransServerKey: "SB-Mid-server-fixture" } });
  assert.equal((await getActiveServices(provider.id))[0].dueNow, 175000);
  await prisma.serviceType.update({ where: { id: serviceTypeId }, data: { price: 400000 } });
  assert.match((await submit()).error ?? "", /biaya telah berubah/i);
  assert.equal(await prisma.booking.count({ where: { userId: provider.id } }), 1);
  await prisma.user.update({ where: { id: provider.id }, data: { calendarFeedUrl: "https://calendar.example.invalid/offline" } });
  const unavailable = await getNearestSlotsAction(serviceTypeId);
  assert.deepEqual(unavailable.suggestions, []);
  assert.match(unavailable.error ?? "", /Kalender eksternal/);
  await prisma.serviceType.update({ where: { id: serviceTypeId }, data: { isActive: false } });
  assert.deepEqual((await getNearestSlotsAction(serviceTypeId)).suggestions, []);
});

test("checkout only binds reminder consent to the clinic displayed when the patient chose it", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { getActiveServices } = await import("../src/actions/slots");
  const { createBookingAction } = await import("../src/actions/booking");
  const pilot = { multiwaUrl: "http://127.0.0.1:1", multiwaApiKey: "fixture", multiwaSessionId: "fixture", whatsappRemindersEnabled: true };
  const date = format(addDays(new Date(), 4), "yyyy-MM-dd");
  const from = await prisma.organization.create({ data: { ...pilot, name: "First practice", slug: randomUUID(), members: { create: {
    name: "Practitioner", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    serviceTypes: { create: { name: "Consultation", duration: 30 } },
    dateOverrides: { create: { date: new Date(date), isBlocked: false, startTime: "09:00", endTime: "11:00" } },
  } } }, include: { members: true } });
  const to = await prisma.organization.create({ data: { ...pilot, name: "Second practice", slug: randomUUID() } });
  const provider = from.members[0];
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: provider.id } });
      await prisma.organization.deleteMany({ where: { id: { in: [from.id, to.id] } } });
    } finally { await prisma.$disconnect(); }
  });
  const [offer] = await getActiveServices(provider.id);
  assert.equal(offer.reminderOrganizationId, from.id);
  await prisma.user.update({ where: { id: provider.id }, data: { organizationId: to.id } });
  const form = new FormData();
  Object.entries({ serviceTypeId: offer.id, patientName: "Fixture", patientPhone: "081234567890", date, startTime: "09:00",
    whatsappReminderOptIn: "on", expectedReminderOrganizationId: offer.reminderOrganizationId }).forEach(([key, value]) => form.set(key, value));
  const submit = () => createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
  const stale = await submit();
  assert.ok(stale.bookingId, stale.error ?? undefined);
  assert.equal(stale.summary?.reminderPreference, "unavailable");
  const consent = { whatsappReminderOrganizationId: true, whatsappReminderOptIn: true };
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: stale.bookingId }, select: consent }),
    { whatsappReminderOrganizationId: null, whatsappReminderOptIn: false });
  const [current] = await getActiveServices(provider.id);
  assert.equal(current.reminderOrganizationId, to.id);
  form.set("expectedReminderOrganizationId", current.reminderOrganizationId);
  form.set("startTime", "10:00");
  const fresh = await submit();
  assert.ok(fresh.bookingId, fresh.error ?? undefined);
  assert.equal(fresh.summary?.reminderPreference, "requested");
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: fresh.bookingId }, select: consent }),
    { whatsappReminderOrganizationId: to.id, whatsappReminderOptIn: true });
});
