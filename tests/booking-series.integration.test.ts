import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { addDays, addMinutes, addWeeks, format, parseISO, set, startOfDay } from "date-fns";
import nextCache from "next/cache";
import { seriesDefaults, weeklyDates } from "../src/lib/booking-series";
import { toDatabaseDate } from "../src/lib/booking-date";
import { duringLockedChange, duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("weekly visits use clinic dates across year boundaries and never start in the past", () => {
  const today = parseISO("2026-12-29T21:00");
  const old = parseISO("2026-11-24T09:00");
  assert.deepEqual(seriesDefaults(old, today), { earliest: "2026-12-30", firstDate: "2027-01-05" });
  const upcoming = parseISO("2026-12-31T09:00");
  assert.deepEqual(seriesDefaults(upcoming, today), { earliest: "2027-01-01", firstDate: "2027-01-07" });
  assert.deepEqual(weeklyDates("2026-12-31", 3).map(d => format(d, "yyyy-MM-dd HH:mm")),
    ["2026-12-31 00:00", "2027-01-07 00:00", "2027-01-14 00:00"]);
});

// Cached server actions all read the same mock session. Each test creates fresh clinics.
let actorId: string | null;

async function seriesClinic(t: TestContext) {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  t.mock.method(nextCache, "revalidatePath", () => {});
  actorId = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });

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
      const bookings = { user: { organizationId: clinics } };
      await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
      await prisma.booking.deleteMany({ where: bookings });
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
  return { prisma, owner, staff, desk, outsider, service, start, source, visit, snapshot, before, weeks, dates };
}

test("weekly appointments require consent and fresh slots and never share money", async t => {
  const { prisma, owner, staff, desk, outsider, service, start, source, visit, snapshot, before, weeks, dates } = await seriesClinic(t);
  const { previewBookingSeries, createBookingSeries } = await import("../src/actions/booking-series");
  const { getBookings, getSeriesVisitDetail, markAsPaidAction } = await import("../src/actions/admin-bookings");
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

test("weekly reminders require fresh, clinic-specific consent and send once per eligible visit", async t => {
  const { prisma, desk, source, outsider, snapshot, dates, weeks } = await seriesClinic(t);
  actorId = desk.id;
  const { previewBookingSeries, createBookingSeries } = await import("../src/actions/booking-series");
  const { disablePatientReminder } = await import("../src/actions/booking-manage");
  const { dispatchNextBookingReminder } = await import("../src/lib/booking-reminders");
  const organizationId = desk.organizationId!;
  const config = { whatsappRemindersEnabled: true, multiwaUrl: "https://example.invalid",
    multiwaApiKey: "fixture-token", multiwaSessionId: "clinic-test" };
  const plan = { bookingId: source.id, serviceTypeId: source.serviceTypeId, sourceVersion: source.updatedAt.toISOString(),
    scheduleRevision: source.rescheduleCount, firstDate: dates[0], count: 4 };
  const offer = async () => {
    const preview = await previewBookingSeries(plan);
    assert.ok(preview.success);
    assert.doesNotMatch(JSON.stringify(preview), /multiwa|fixture-token|clinic-test|patientPhone|managementToken/i);
    return preview;
  };
  assert.equal((await offer()).reminders, null);
  await prisma.organization.update({ where: { id: organizationId }, data: config });
  const invalid = await offer();
  assert.equal(invalid.reminders, "invalid-phone");
  const consent = { organizationId, dates: dates.slice(0, 2), patientAgreed: true };
  const save = { ...plan, patientAgreed: true, quote: invalid.quote, selectedDates: dates.slice(0, 3) };
  assert.equal((await createBookingSeries({ ...save, reminderConsent: consent })).success, false);
  const valid = await prisma.booking.update({ where: { id: source.id }, data: { patientPhone: "+1 202-555-0123" } });
  plan.sourceVersion = save.sourceVersion = valid.updatedAt.toISOString();
  assert.deepEqual((await offer()).reminders, { organizationId, dates });
  for (const change of [{ organizationId: outsider.organizationId }, { dates: [dates[3]] },
    { patientAgreed: false }, { dates: [dates[0], dates[0]] }]) {
    assert.equal((await createBookingSeries({ ...save, reminderConsent: { ...consent, ...change } })).success, false);
  }
  await prisma.organization.update({ where: { id: organizationId }, data: { multiwaSessionId: "" } });
  assert.equal((await createBookingSeries({ ...save, reminderConsent: consent })).success, false);
  assert.equal(await prisma.booking.count({ where: { seriesSourceId: source.id } }), 0);
  await prisma.organization.update({ where: { id: organizationId }, data: config });
  await prisma.booking.update({ where: { id: source.id }, data: { whatsappReminderOptIn: true } });
  const before = await snapshot();
  save.sourceVersion = before.updatedAt.toISOString();
  assert.ok((await createBookingSeries({ ...save, reminderConsent: consent })).success);
  assert.ok((await createBookingSeries({ ...save, selectedDates: [dates[3]] })).success);
  const [active, withdrawn, declined, next] = await prisma.booking.findMany({
    where: { seriesSourceId: source.id }, orderBy: { startTime: "asc" }, include: { whatsappReminder: true },
  });
  for (const row of [active, withdrawn]) {
    assert.equal(row.whatsappReminderOptIn, true);
    assert.equal(row.whatsappReminderOrganizationId, organizationId);
    assert.equal(row.whatsappReminder?.status, "SCHEDULED");
    assert.deepEqual(row.whatsappReminder?.scheduledFor, addMinutes(row.startTime, -1440));
  }
  for (const row of [declined, next]) {
    assert.equal(row.whatsappReminderOptIn, false);
    assert.equal(row.whatsappReminder, null);
  }
  assert.ok(await disablePatientReminder(withdrawn.managementToken));
  const due = addMinutes(new Date(), -1);
  await prisma.bookingReminder.update({ where: { bookingId: active.id }, data: { scheduledFor: due, nextAttemptAt: due } });
  const gateway = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const message = JSON.parse(String(init.body));
    assert.equal(message.to, "12025550123");
    assert.doesNotMatch(message.text, /Ayu|Konsultasi|350000|booking\/manage/);
    assert.match(message.text, /Pengingat janji Anda/);
    return new Response(null, { status: 200 });
  });
  await Promise.all([dispatchNextBookingReminder(active.id), dispatchNextBookingReminder(active.id)]);
  assert.equal(await dispatchNextBookingReminder(withdrawn.id), false);
  assert.equal(gateway.mock.callCount(), 1);
  const status = async (bookingId: string) => (await prisma.bookingReminder.findUniqueOrThrow({ where: { bookingId } })).status;
  assert.equal(await status(active.id), "SENT");
  assert.equal(await status(withdrawn.id), "CANCELLED");
  assert.deepEqual(await snapshot(), before);
  assert.equal(before.receipts.length, 2);
  assert.equal(before.receipts.reduce((sum, receipt) => sum + receipt.amount, 0), 350000);
  assert.equal(+active.startTime, +weeks[0]);
});

test("a weekly reminder past its 24-hour deadline needs a new preview, without blocking the visit", async t => {
  const { prisma, desk, source, dates, weeks } = await seriesClinic(t);
  actorId = desk.id;
  const { previewBookingSeries, createBookingSeries } = await import("../src/actions/booking-series");
  const organizationId = desk.organizationId!;
  await prisma.organization.update({ where: { id: organizationId }, data: {
    whatsappRemindersEnabled: true, multiwaUrl: "https://example.invalid", multiwaApiKey: "test", multiwaSessionId: "test",
  } });
  const row = await prisma.booking.update({ where: { id: source.id }, data: { patientPhone: "+1 202-555-0123" } });
  const plan = { bookingId: source.id, serviceTypeId: source.serviceTypeId, sourceVersion: row.updatedAt.toISOString(),
    scheduleRevision: source.rescheduleCount, firstDate: dates[0], count: 2 };
  const preview = await previewBookingSeries(plan);
  assert.ok(preview.success);
  const save = { ...plan, selectedDates: dates.slice(0, 2), patientAgreed: true, quote: preview.quote };
  t.mock.timers.enable({ apis: ["Date"], now: +addMinutes(weeks[0], -1439) });
  const consent = { patientAgreed: true, organizationId, dates: save.selectedDates };
  assert.equal((await createBookingSeries({ ...save, reminderConsent: consent })).success, false);
  const next = await previewBookingSeries(plan);
  assert.ok(next.success);
  assert.deepEqual(next.reminders, { organizationId, dates: [dates[1]] });
  assert.ok((await createBookingSeries({ ...save, reminderConsent: { ...consent, dates: [dates[1]] } })).success);
  assert.deepEqual((await prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { startTime: "asc" } }))
    .map(b => b.whatsappReminderOptIn), [false, true]);
});

async function managedSeries(t: TestContext) {
  const clinic = await seriesClinic(t);
  const { prisma, desk, source } = clinic;
  actorId = desk.id;
  const actions = await import("../src/actions/series-management");
  const linked = (startTime: Date, origin = startTime, sourceId = source.id) => ({
    ...clinic.visit(startTime), patientName: source.patientName, patientPhone: source.patientPhone,
    seriesSourceId: sourceId, seriesScheduledFor: toDatabaseDate(origin), deskCreatedById: desk.id,
    deskAgreedAt: new Date(), googleEventId: randomUUID(),
  });
  const read = (id: string) => prisma.booking.findUniqueOrThrow({
    where: { id }, include: { receipts: true, whatsappReminder: true, lifecycleJobs: { orderBy: { channel: "asc" } } },
  });
  const planFor = async (id: string) => {
    const params = { sourceId: source.id, bookingId: id };
    const result = await actions.getSeriesPlan(params);
    assert.ok(result.success);
    return { ...params, version: result.plan.version };
  };
  return { ...clinic, ...actions, linked, read, planFor };
}

test("series management requires desk access, a matching source and fresh patient consent", async t => {
  const { prisma, staff, owner, desk, outsider, source, before, snapshot, weeks, linked, read,
    getSeriesPlan, previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  const first = await prisma.booking.create({ data: linked(weeks[0]) });
  const original = await read(first.id);
  const params = { sourceId: source.id, bookingId: first.id };
  const result = await getSeriesPlan(params);
  assert.ok(result.success);
  assert.equal(result.plan.source.paid, 350000);
  assert.equal(result.plan.source.receiptCount, 2);
  assert.doesNotMatch(JSON.stringify(result), /managementToken|patientPhone|Rahasia|calendarFeedUrl/);
  const cancel = { ...params, version: result.plan.version, action: "CANCEL" };
  const save = { ...cancel, choices: [], patientAgreed: true, reason: "Atas permintaan pasien" };
  for (actorId of [null, staff.id, outsider.id]) {
    assert.equal((await getSeriesPlan(params)).success, false);
    assert.equal((await previewSeriesChanges(cancel)).success, false);
    assert.equal((await saveSeriesChanges(save)).success, false);
  }
  actorId = desk.id;
  for (const invalid of [{ sourceId: first.id }, { bookingId: source.id }, { bookingId: randomUUID() }]) {
    assert.equal((await getSeriesPlan({ ...params, ...invalid })).success, false);
    assert.equal((await saveSeriesChanges({ ...save, ...invalid })).success, false);
  }
  for (const invalid of [{ patientAgreed: false }, { reason: "   " }, { reason: "x".repeat(501) }]) {
    assert.equal((await saveSeriesChanges({ ...save, ...invalid })).success, false);
  }
  assert.equal((await duringStaffDeactivation(prisma, desk.id, () => saveSeriesChanges(save))).success, false);
  assert.equal((await getSeriesPlan(params)).success, false);
  actorId = owner.id;
  assert.ok((await getSeriesPlan(params)).success);
  assert.deepEqual(await read(first.id), original);
  assert.deepEqual(await snapshot(), before);
});

test("series management uses actual order and the same source, skips gaps and protects paid or reassigned visits", async t => {
  const { prisma, owner, weeks, dates, source, linked, visit, planFor, read, snapshot, before,
    previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  const shiftedDate = addDays(weeks[1], 1);
  const earlier = await prisma.booking.create({ data: linked(weeks[1]) });
  // The originally first visit now comes after the second. The third week was never booked.
  const shifted = await prisma.booking.create({ data: { ...linked(shiftedDate, weeks[0]), rescheduleCount: 1 } });
  const later = await prisma.booking.create({ data: linked(weeks[3]) });
  const otherSource = await prisma.booking.create({ data: { ...visit(addMinutes(source.startTime, 60)),
    patientName: source.patientName, patientPhone: source.patientPhone } });
  const other = await prisma.booking.create({ data: linked(addMinutes(weeks[3], 60), weeks[3], otherSource.id) });
  const followUp = (week: number) => linked(addWeeks(source.startTime, week));
  const paid = await prisma.booking.create({ data: {
    ...followUp(5), paymentStatus: "PAID",
    receipts: { create: { source: "MANUAL", cashierMethod: "CASH", amount: 350000, receivedAt: new Date() } },
  } });
  const deposit = await prisma.booking.create({ data: {
    ...followUp(6), paymentStatus: "PARTIAL", dpAmount: 175000,
    receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt: new Date() } },
  } });
  const review = await prisma.booking.create({ data: { ...followUp(7), legacyPaymentReview: true } });
  const different = await prisma.serviceType.create({ data: { userId: source.userId, name: "Layanan lain", duration: 30 } });
  const changed = await prisma.booking.create({ data: { ...followUp(8), serviceTypeId: different.id } });
  const reassignedService = await prisma.serviceType.create({ data: { userId: owner.id, name: "Konsultasi", duration: 30 } });
  const reassigned = await prisma.booking.create({ data: {
    ...followUp(12), userId: owner.id, serviceTypeId: reassignedService.id,
  } });
  const closed = await Promise.all((["COMPLETED", "CANCELLED", "NO_SHOW"] as const).map((status, index) =>
    prisma.booking.create({ data: { ...followUp(index + 9), status } })));
  const past = await prisma.booking.create({ data: linked(addWeeks(source.startTime, -2)) });
  const protectedRows = [earlier, otherSource, other, paid, deposit, review, changed, reassigned, ...closed, past];
  const protectedState = () => Promise.all(protectedRows.map(row => read(row.id)));
  const unchanged = await protectedState();
  const cancel = { ...await planFor(shifted.id), action: "CANCEL" };
  const preview = await previewSeriesChanges(cancel);
  assert.ok(preview.success);
  assert.deepEqual(preview.rows.map(r => [r.id, r.status]), [
    [shifted.id, "CANCEL"], [later.id, "CANCEL"], [paid.id, "EXCLUDED"],
    [deposit.id, "EXCLUDED"], [review.id, "EXCLUDED"], [changed.id, "EXCLUDED"], [reassigned.id, "EXCLUDED"],
  ]);
  assert.deepEqual([preview.rows[0].originalDate, preview.rows[0].date], [dates[0], format(shiftedDate, "yyyy-MM-dd")]);
  assert.ok(preview.rows.slice(2).every(r => r.excluded));
  const reason = "Pasien akan menghubungi klinik lagi";
  const command = { ...cancel, choices: [], patientAgreed: true, reason };
  assert.ok((await saveSeriesChanges(command)).success);
  assert.equal((await saveSeriesChanges(command)).success, false);
  for (const row of [shifted, later]) {
    const current = await read(row.id);
    assert.deepEqual([current.status, current.cancelReason, current.managementToken], ["CANCELLED", reason, row.managementToken]);
  }
  assert.deepEqual(await protectedState(), unchanged);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await prisma.booking.count({ where: { seriesSourceId: source.id } }), 12);
});

test("series management rejects stale membership, prices, payments, slot conflicts and a move back to the same time", async t => {
  const { prisma, source, linked, weeks, dates, visit, planFor, read, snapshot, before,
    previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  const first = await prisma.booking.create({ data: linked(weeks[0]) });
  const last = await prisma.booking.create({ data: linked(weeks[2]) });
  const unchanged = await read(first.id);
  const choices = [first, last].map(row => ({ id: row.id, time: "11:00" }));
  const review = async () => {
    const move = { ...await planFor(first.id), action: "MOVE", time: "11:00", firstDate: dates[0] };
    const result = await previewSeriesChanges(move);
    assert.ok(result.success);
    assert.deepEqual(result.rows.map(r => r.status), ["MOVE", "MOVE"]);
    return { ...move, patientAgreed: true, choices };
  };
  const initial = await review();
  for (const invalid of [
    { patientAgreed: false }, { choices: [] }, { choices: [choices[0]] },
    { choices: [choices[0], choices[0]] }, { choices: [choices[0], { id: source.id, time: "11:00" }] },
    { choices: [choices[0], { id: last.id, time: "23:00" }] },
  ]) assert.equal((await saveSeriesChanges({ ...initial, ...invalid })).success, false);
  const reject = async (command: typeof initial) => {
    const protectedLast = await read(last.id);
    const result = await saveSeriesChanges(command);
    assert.ok(!result.success && result.stale);
    assert.deepEqual(await read(first.id), unchanged);
    assert.deepEqual(await read(last.id), protectedLast);
    assert.equal(await prisma.seriesChange.count({ where: { bookingId: { in: [first.id, last.id] } } }), 0);
  };
  const blocker = await prisma.booking.create({ data: visit(addMinutes(weeks[2], 120)) });
  await reject(initial);
  await prisma.booking.delete({ where: { id: blocker.id } });
  const added = await prisma.booking.create({ data: linked(weeks[1]) });
  await reject(initial);
  await prisma.booking.delete({ where: { id: added.id } });
  const beforePrice = await review();
  await prisma.booking.update({ where: { id: last.id }, data: { totalPrice: 375000 } });
  await reject(beforePrice);
  const beforeMoves = await review();
  for (const minutes of [120, 0]) {
    await prisma.booking.update({ where: { id: last.id }, data: {
      startTime: addMinutes(last.startTime, minutes), endTime: addMinutes(last.endTime, minutes),
      rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 },
    } });
  }
  await reject(beforeMoves);
  const beforeReceipt = await review();
  // A receipt can be inserted without touching booking.updatedAt.
  await prisma.paymentReceipt.create({ data: {
    bookingId: last.id, source: "MIDTRANS", amount: 175000, receivedAt: new Date(),
  } });
  await reject(beforeReceipt);
  assert.deepEqual(await snapshot(), before);
});

test("series management moves only selected dates once, then cancels the tail with its own consent and audit", async t => {
  const { prisma, staff, owner, desk, source, before, snapshot, weeks, dates, linked, visit,
    planFor, read, previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  await prisma.organization.update({ where: { id: staff.organizationId! }, data: {
    whatsappRemindersEnabled: true, multiwaUrl: "https://example.invalid", multiwaApiKey: "test", multiwaSessionId: "test",
  } });
  const [first, middle, last] = await Promise.all([0, 1, 3].map(index => prisma.booking.create({ data: {
    ...linked(weeks[index]), whatsappReminderOptIn: true, rescheduleCount: index === 3 ? 1 : 0,
    totalPrice: index === 3 ? 360000 : 350000,
  } })));
  const other = await prisma.booking.create({ data: visit(addMinutes(weeks[1], 120)) });
  const originalMiddle = await read(middle.id);
  const originalOther = await read(other.id);
  const move = { ...await planFor(first.id), action: "MOVE", time: "11:00", firstDate: dates[0] };
  const preview = await previewSeriesChanges(move);
  assert.ok(preview.success);
  assert.deepEqual(preview.rows.map(r => r.status), ["MOVE", "BUSY", "MOVE"]);
  assert.ok(preview.rows[1].availableTimes.includes("11:30"));
  assert.ok(!preview.rows[1].availableTimes.includes("11:00"));
  const command = { ...move, patientAgreed: true, choices: [
    { id: first.id, time: "11:00" }, { id: middle.id, time: null }, { id: last.id, time: "11:00" },
  ] };
  const submissions = await Promise.all([saveSeriesChanges(command), saveSeriesChanges(command)]);
  assert.equal(submissions.filter(r => r.success).length, 1);
  const result = submissions.find(r => r.success);
  assert.ok(result?.success);
  assert.equal(result.actorName, desk.name);
  assert.deepEqual(result.rows.map(r => r.status), ["MOVE", "KEEP", "MOVE"]);
  const history = (bookingId: string) => prisma.seriesChange.findMany({ where: { bookingId }, orderBy: { agreedAt: "asc" } });
  for (const row of [first, last]) {
    const moved = await read(row.id);
    assert.deepEqual([moved.startTime, moved.endTime], [addMinutes(row.startTime, 120), addMinutes(row.endTime, 120)]);
    assert.deepEqual([moved.deskRescheduleCount, moved.rescheduleCount], [1, row.rescheduleCount + 1]);
    assert.deepEqual([moved.managementToken, moved.calendarUid, moved.seriesScheduledFor, moved.deskAgreedAt],
      [row.managementToken, row.calendarUid, row.seriesScheduledFor, row.deskAgreedAt]);
    assert.deepEqual([moved.totalPrice, moved.paymentStatus, moved.receipts], [row.totalPrice, "UNPAID", []]);
    assert.deepEqual(moved.lifecycleJobs.map(job => [job.channel, job.kind]), [
      ["calendar", "rescheduled"], ["whatsapp", "rescheduled"],
    ]);
    assert.deepEqual(moved.whatsappReminder?.scheduledFor, addMinutes(moved.startTime, -1440));
    const events = await history(row.id);
    assert.equal(events.length, 1);
    const [event] = events;
    assert.deepEqual([event.actorId, event.action, event.fromStart, event.toStart, event.agreedAt],
      [desk.id, "MOVE", row.startTime, moved.startTime, new Date(result.changedAt)]);
  }
  assert.deepEqual(await read(middle.id), originalMiddle);
  assert.deepEqual(await history(middle.id), []);
  assert.deepEqual(await snapshot(), before);
  const movedFirst = await read(first.id);
  actorId = owner.id;
  const cancel = { ...await planFor(middle.id), action: "CANCEL", reason: "Pasien pindah kota", patientAgreed: true, choices: [] };
  assert.ok((await saveSeriesChanges(cancel)).success);
  for (const row of [middle, last]) {
    const cancelled = await read(row.id);
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.whatsappReminder?.status, "CANCELLED");
    assert.deepEqual(cancelled.lifecycleJobs.map(job => job.kind), ["cancelled", "cancelled"]);
    const events = await history(row.id);
    assert.equal(events.length, row.id === last.id ? 2 : 1);
    const event = events.at(-1)!;
    assert.deepEqual([event.actorId, event.action, event.fromStart, event.toStart, event.reason],
      [owner.id, "CANCEL", cancelled.startTime, null, cancel.reason]);
  }
  assert.deepEqual(await read(first.id), movedFirst);
  assert.deepEqual(await read(other.id), originalOther);
  const { getBookings, getSeriesVisitDetail } = await import("../src/actions/admin-bookings");
  const detail = await getSeriesVisitDetail(source.id, last.id);
  assert.deepEqual(detail?.seriesChanges?.map(e => [e.actorName, e.reason]), [[owner.name, cancel.reason], [desk.name, null]]);
  actorId = staff.id;
  const practitionerView = (await getBookings()).rows.find(row => row.id === first.id);
  assert.ok(practitionerView);
  assert.equal(practitionerView.seriesChanges, undefined);
  assert.equal(practitionerView.seriesSourceId, undefined);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await prisma.booking.count({ where: { seriesSourceId: source.id } }), 3);
  assert.equal(await prisma.paymentReceipt.count({ where: { providerId: staff.id } }), 2);
});

test("series management leaves every original intact when the external calendar cannot be checked", async t => {
  const { prisma, staff, weeks, dates, linked, read, planFor, previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  const first = await prisma.booking.create({ data: linked(weeks[0]) });
  const second = await prisma.booking.create({ data: linked(weeks[1]) });
  const snapshot = () => Promise.all([read(first.id), read(second.id)]);
  const original = await snapshot();
  const propose = async () => ({ ...await planFor(first.id), action: "MOVE", firstDate: dates[0], time: "11:00" });
  const initial = await propose();
  assert.ok((await previewSeriesChanges(initial)).success);
  // An invalid calendar value fails locally before any outgoing request.
  await prisma.user.update({ where: { id: staff.id }, data: { calendarFeedUrl: "invalid-calendar" } });
  const confirm = { choices: [first, second].map(b => ({ id: b.id, time: "11:00" })), patientAgreed: true };
  const stale = await saveSeriesChanges({ ...initial, ...confirm });
  assert.ok(!stale.success && stale.stale);
  const fresh = await propose();
  for (const result of [await previewSeriesChanges(fresh), await saveSeriesChanges({ ...fresh, ...confirm })]) {
    assert.ok(!result.success);
    assert.match(result.error, /Kalender eksternal/);
    assert.doesNotMatch(result.error, /invalid-calendar/);
  }
  assert.deepEqual(await snapshot(), original);
});

test("series management checks collisions between proposals, buffers and alternate times across a change of weekday", async t => {
  const { prisma, staff, service, weeks, linked, planFor, read, previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
  const target = addDays(weeks[0], 1);
  await prisma.schedule.create({ data: { userId: staff.id, dayOfWeek: target.getDay(), startTime: "09:00", endTime: "12:00" } });
  await prisma.serviceType.update({ where: { id: service.id }, data: { bufferTime: 15 } });
  const first = await prisma.booking.create({ data: linked(weeks[0]) });
  // An earlier individual move put two members on the same day, one hour apart.
  const second = await prisma.booking.create({ data: linked(addMinutes(weeks[0], 60), weeks[1]) });
  const snapshot = () => Promise.all([read(first.id), read(second.id)]);
  const original = await snapshot();
  const move = { ...await planFor(first.id), action: "MOVE", firstDate: format(target, "yyyy-MM-dd"), time: "10:00" };
  const preview = await previewSeriesChanges(move);
  assert.ok(preview.success);
  assert.ok(preview.rows.some(row => row.status === "BUSY"));
  assert.deepEqual(preview.rows.map(row => row.targetDate), [move.firstDate, move.firstDate]);
  const choose = (time: string) => saveSeriesChanges({ ...move, patientAgreed: true, choices: [
    { id: first.id, time: move.time }, { id: second.id, time },
  ] });
  for (const invalid of ["10:00", "10:30"]) {
    assert.equal((await choose(invalid)).success, false);
    assert.deepEqual(await snapshot(), original);
  }
  assert.ok((await choose("11:00")).success);
  const moved = await snapshot();
  assert.deepEqual(moved.map(row => row.date), [toDatabaseDate(target), toDatabaseDate(target)]);
  assert.deepEqual(moved.map(row => row.startTime), [addMinutes(target, 60), addMinutes(target, 120)]);
  assert.deepEqual(moved.map(row => row.seriesScheduledFor), original.map(row => row.seriesScheduledFor));
});

for (const edit of ["weekly schedule", "create override", "update override", "delete override"] as const) {
  test(`series management serializes provider edits and rejects both moves after a change to the second slot (${edit})`, async t => {
    const { prisma, staff, desk, weeks, dates, linked, read, planFor, previewSeriesChanges, saveSeriesChanges } = await managedSeries(t);
    const { lockProviderSchedule } = await import("../src/lib/provider-slots");
    const { saveScheduleAction } = await import("../src/actions/schedule");
    const { createDateOverrideAction, deleteDateOverrideAction } = await import("../src/actions/date-override");
    const [first, second] = await Promise.all(weeks.slice(0, 2).map(day => prisma.booking.create({ data: linked(day) })));
    const snapshot = () => Promise.all([read(first.id), read(second.id)]);
    const original = await snapshot();
    const open = (day: Date) => prisma.dateOverride.create({ data: {
      userId: staff.id, date: toDatabaseDate(day), isBlocked: false, startTime: "09:00", endTime: "12:00",
    } });
    // The first date stays open even if regular hours change. Deleting a special
    // opening on the second date must fall back to the shorter regular hours.
    await open(weeks[0]);
    if (edit === "delete override") {
      await prisma.schedule.updateMany({ where: { userId: staff.id }, data: { endTime: "10:00" } });
    }
    const override = edit === "update override" || edit === "delete override" ? await open(weeks[1]) : null;
    const move = { ...await planFor(first.id), action: "MOVE", firstDate: dates[0], time: "11:00" };
    const preview = await previewSeriesChanges(move);
    assert.ok(preview.success);
    assert.deepEqual(preview.rows.map(row => row.status), ["MOVE", "MOVE"]);

    actorId = staff.id;
    await duringLockedChange(prisma, tx => lockProviderSchedule(tx, staff.id), async () => {
      const form = new FormData();
      const initial = { error: null, success: false };
      if (edit === "weekly schedule") {
        form.set("sessions", JSON.stringify({ sessions: [
          { dayOfWeek: weeks[1].getDay(), startTime: "09:00", endTime: "10:00" },
        ] }));
        assert.ok((await saveScheduleAction(initial, form)).success);
      } else if (edit === "delete override") {
        assert.ok(override);
        await deleteDateOverrideAction(override.id);
      } else {
        form.set("date", dates[1]);
        form.set("isBlocked", "true");
        assert.ok((await createDateOverrideAction(initial, form)).success);
      }
    });
    actorId = desk.id;
    const rejected = await saveSeriesChanges({ ...move, patientAgreed: true,
      choices: [first, second].map(row => ({ id: row.id, time: move.time })),
    });
    assert.ok(!rejected.success && rejected.stale);
    assert.deepEqual(await snapshot(), original);
    assert.equal(await prisma.seriesChange.count({ where: { bookingId: { in: [first.id, second.id] } } }), 0);
    const latest = await previewSeriesChanges(move);
    assert.ok(latest.success);
    assert.deepEqual(latest.rows.map(row => row.status), ["MOVE", "BUSY"]);
  });
}
