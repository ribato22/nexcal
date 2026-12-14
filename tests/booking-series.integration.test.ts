import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, addMinutes, addWeeks, format, parseISO, set, startOfDay } from "date-fns";
import nextCache from "next/cache";
import { seriesDefaults, weeklyDates } from "../src/lib/booking-series";
import { toDatabaseDate } from "../src/lib/booking-date";
import { duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("weekly visits use clinic dates across year boundaries and never start in the past", () => {
  const today = parseISO("2026-12-29T21:00");
  const old = parseISO("2026-11-24T09:00");
  assert.deepEqual(seriesDefaults(old, today), { earliest: "2026-12-30", firstDate: "2027-01-05" });
  const upcoming = parseISO("2026-12-31T09:00");
  assert.deepEqual(seriesDefaults(upcoming, today), { earliest: "2027-01-01", firstDate: "2027-01-07" });
  assert.deepEqual(weeklyDates("2026-12-31", 3).map(d => format(d, "yyyy-MM-dd HH:mm")),
    ["2026-12-31 00:00", "2027-01-07 00:00", "2027-01-14 00:00"]);
});

test("weekly appointments require consent and fresh slots and never share money", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  t.mock.method(nextCache, "revalidatePath", () => {});
  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { previewBookingSeries, createBookingSeries } = await import("../src/actions/booking-series");
  const { getBookings, getSeriesVisitDetail, markAsPaidAction } = await import("../src/actions/admin-bookings");

  const clinic = await prisma.organization.create({ data: { name: "Klinik simulasi", slug: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Klinik lain", slug: randomUUID() } });
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST", organizationId = clinic.id) =>
    prisma.user.create({ data: { role, organizationId, name: role, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [owner, staff, desk, outsider] = await Promise.all([
    user("OWNER"), user("STAFF"), user("RECEPTIONIST"), user("OWNER", other.id),
  ]);
  const scope = { userId: staff.id };
  t.after(async () => {
    const clinics = { in: [clinic.id, other.id] };
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.deleteMany({ where: { organizationId: clinics } });
      await prisma.organization.deleteMany({ where: { id: clinics } });
    } finally { await prisma.$disconnect(); }
  });

  const service = await prisma.serviceType.create({ data: { ...scope, name: "Konsultasi", duration: 30, price: 350000, dpPercentage: 50 } });
  const start = set(addWeeks(startOfDay(new Date()), 1), { hours: 9 });
  await prisma.schedule.create({ data: { ...scope, dayOfWeek: start.getDay(), startTime: "09:00", endTime: "12:00" } });
  const visit = (startTime: Date) => ({
    ...scope, serviceTypeId: service.id, totalPrice: 350000, startTime, endTime: addMinutes(startTime, 30),
    date: toDatabaseDate(startTime), patientName: "Pasien lain", patientPhone: "0000000001", status: "CONFIRMED" as const,
  });
  const source = await prisma.booking.create({ data: {
    ...visit(start), patientName: "Ayu Simulasi", patientPhone: "0000000000", patientNotes: "Rahasia",
    paymentStatus: "PAID", dpAmount: 175000, paymentGateway: "MIDTRANS",
    receipts: { create: [
      { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
      { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
    ] },
  } });
  const snapshot = () => prisma.booking.findUniqueOrThrow({ where: { id: source.id }, include: { receipts: { orderBy: { id: "asc" } } } });
  const before = await snapshot();
  const weeks = [1, 2, 3, 4].map(n => addWeeks(start, n));
  const dates = weeks.map(d => format(d, "yyyy-MM-dd"));
  await prisma.booking.create({ data: visit(weeks[1]) });
  const plan = { bookingId: source.id, serviceTypeId: source.serviceTypeId, sourceVersion: source.updatedAt.toISOString(),
    scheduleRevision: source.rescheduleCount, firstDate: dates[0], count: 4 };
  const visits = () => prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { startTime: "asc" }, include: { receipts: true } });

  for (actorId of [null, staff.id, outsider.id]) assert.equal((await previewBookingSeries(plan)).success, false);
  const sourceRow = async () => (await getBookings()).rows.find(row => row.id === source.id)!;
  actorId = staff.id;
  assert.equal((await sourceRow()).series, undefined);
  actorId = desk.id;
  assert.equal((await sourceRow()).series?.firstDate, dates[0]);
  actorId = owner.id;
  assert.equal((await sourceRow()).series?.sourceVersion, plan.sourceVersion);
  for (const change of [{ count: 1 }, { count: 99 }, { firstDate: format(start, "yyyy-MM-dd") }, { scheduleRevision: 1 }]) {
    assert.equal((await previewBookingSeries({ ...plan, ...change })).success, false);
  }
  const preview = await previewBookingSeries(plan);
  assert.ok(preview.success);
  assert.deepEqual(preview.days.map(d => d.status), ["available", "busy", "available", "available"]);
  assert.equal(preview.quote.price, 350000);
  assert.doesNotMatch(JSON.stringify(preview), /Pasien lain|Rahasia|calendarFeedUrl|patientPhone/);
  const save = { ...plan, quote: preview.quote, patientAgreed: true, selectedDates: [dates[0], dates[2]] };
  for (const change of [{ patientAgreed: false }, { selectedDates: [] }, { selectedDates: [dates[0], dates[0]] },
    { selectedDates: [format(addWeeks(start, 6), "yyyy-MM-dd")] }, { quote: { ...save.quote, price: 1 } }]) {
    assert.equal((await createBookingSeries({ ...save, ...change })).success, false);
  }
  actorId = outsider.id;
  assert.equal((await createBookingSeries(save)).success, false);
  actorId = desk.id;
  await prisma.serviceType.update({ where: { id: service.id }, data: { price: 375000 } });
  assert.equal((await createBookingSeries(save)).success, false);
  await prisma.serviceType.update({ where: { id: service.id }, data: { price: 350000 } });
  const blocker = await prisma.booking.create({ data: visit(weeks[2]) });
  assert.equal((await createBookingSeries(save)).success, false);
  assert.deepEqual(await visits(), []);
  await prisma.booking.delete({ where: { id: blocker.id } });
  assert.equal((await duringStaffDeactivation(prisma, desk.id, () => createBookingSeries(save))).success, false);
  assert.deepEqual(await visits(), []);
  await prisma.user.update({ where: { id: desk.id }, data: { deactivatedAt: null } });

  const results = await Promise.all([createBookingSeries(save), createBookingSeries(save)]);
  assert.equal(results.filter(result => result.success).length, 1);
  const made = await visits();
  assert.equal(new Set([source.managementToken, ...made.map(b => b.managementToken)]).size, 3);
  assert.deepEqual(made.map(b => b.startTime), [weeks[0], weeks[2]]);
  assert.deepEqual(made.map(b => b.seriesScheduledFor), made.map(b => b.date));
  for (const row of made) {
    assert.deepEqual([row.deskCreatedById, row.patientName, row.patientPhone, row.userId, row.serviceTypeId],
      [desk.id, source.patientName, source.patientPhone, source.userId, source.serviceTypeId]);
    assert.ok(row.deskAgreedAt);
    assert.deepEqual([row.status, row.paymentStatus, row.totalPrice, row.dpAmount, row.receipts, row.patientNotes, row.whatsappReminderOptIn],
      ["CONFIRMED", "UNPAID", 350000, 0, [], null, false]);
    assert.notEqual(row.paymentGateway, "MIDTRANS");
  }
  await prisma.booking.update({ where: { id: made[0].id }, data: { startTime: addMinutes(weeks[0], 60), endTime: addMinutes(weeks[0], 90) } });
  assert.equal((await createBookingSeries({ ...save, selectedDates: [dates[0]] })).success, false);
  actorId = owner.id;
  const again = await previewBookingSeries(plan);
  assert.ok(again.success);
  assert.deepEqual(again.days.map(d => d.status), ["booked", "busy", "booked", "available"]);
  assert.equal(again.days[0].visit?.time, "10:00");
  assert.equal(again.days[0].visit?.paymentStatus, "UNPAID");
  assert.equal(again.days[1].visit, null);
  assert.doesNotMatch(JSON.stringify(again), /Pasien lain|Rahasia|patientPhone|managementToken/);
  assert.ok((await markAsPaidAction(made[0].id, 350000, "CASH")).success);
  assert.ok((await markAsPaidAction(made[0].id, 350000, "CASH")).success);
  assert.deepEqual((await visits()).map(b => [b.paymentStatus, b.receipts.map(r => [r.source, r.amount])]),
    [["PAID", [["MANUAL", 350000]]], ["UNPAID", []]]);
  const moved = addMinutes(addDays(weeks[0], 1), 120);
  await prisma.booking.update({ where: { id: made[0].id }, data: {
    date: toDatabaseDate(moved), startTime: moved, endTime: addMinutes(moved, 30),
  } });
  await prisma.booking.update({ where: { id: made[1].id }, data: { status: "CANCELLED" } });
  const revised = await visits();
  actorId = desk.id;
  const latest = await previewBookingSeries(plan);
  assert.ok(latest.success);
  const [first, , third] = latest.days;
  assert.deepEqual([first.date, first.visit?.id, first.visit?.date, first.visit?.time, first.visit?.paymentStatus],
    [dates[0], made[0].id, format(moved, "yyyy-MM-dd"), "11:00", "PAID"]);
  assert.deepEqual([third.date, third.visit?.status], [dates[2], "CANCELLED"]);
  assert.equal((await createBookingSeries({ ...save, selectedDates: [dates[2]] })).success, false);
  const detail = await getSeriesVisitDetail(source.id, made[0].id);
  assert.equal(detail?.amountReceived, 350000);
  assert.deepEqual(detail?.startTime, moved);
  assert.equal((await getSeriesVisitDetail(source.id, made[1].id))?.status, "CANCELLED");
  assert.equal(await getSeriesVisitDetail(made[1].id, made[0].id), null);
  for (actorId of [null, staff.id, outsider.id]) {
    assert.equal(await getSeriesVisitDetail(source.id, made[0].id), null);
  }
  actorId = owner.id;
  assert.equal((await getSeriesVisitDetail(source.id, made[0].id))?.id, made[0].id);
  assert.deepEqual(await visits(), revised);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await visits()).length, 2);
  await prisma.booking.update({ where: { id: source.id }, data: { rescheduleCount: { increment: 2 } } });
  assert.equal((await createBookingSeries({ ...save, selectedDates: [dates[3]] })).success, false);
  assert.equal((await visits()).length, 2);
});
