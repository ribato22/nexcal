import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, addMinutes, addWeeks, format, nextMonday, parse, startOfDay } from "date-fns";
import type { Prisma } from "@prisma/client";
import nextCache from "next/cache";
import { duringLockedChange } from "./fixtures/during-staff-deactivation";

test("a clinic receptionist searches and moves visits across practitioners with booking-only access", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const fixture = randomUUID();
  const orgs = await Promise.all(["clinic", "other"].map(name =>
    prisma.organization.create({ data: { name, slug: fixture + name } })));
  const [clinic, other] = orgs;
  const selector = { organizationId: { in: orgs.map(org => org.id) } };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: selector } } });
      await prisma.booking.deleteMany({ where: { user: selector } });
      await prisma.user.deleteMany({ where: selector });
      await prisma.organization.deleteMany({ where: { id: selector.organizationId } });
    } finally { await prisma.$disconnect(); }
  });

  const owner = await prisma.user.create({ data: {
    organizationId: clinic.id, role: "OWNER", name: "Owner", email: fixture + "owner@example.invalid", hashedPassword: "unused",
  } });
  let actor = { id: owner.id, role: owner.role, organizationId: owner.organizationId };
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const auth = new Module(authPath);
  auth.exports = { auth: async () => ({ user: actor }) };
  loader.cache[authPath] = auth;
  t.after(() => { if (previous) loader.cache[authPath] = previous; else delete loader.cache[authPath]; });
  t.mock.method(nextCache, "revalidatePath", () => {});

  const { createStaffAction, getStaffMembers, updateStaffAction } = await import("../src/actions/staff");
  const { getBookings, markAsPaidAction } = await import("../src/actions/admin-bookings");
  const { getReceptionTimes, rescheduleBookingAtDesk, getBookingByToken, getRescheduleTimes, rescheduleBookingByPatient, cancelBookingByPatient } =
    await import("../src/actions/booking-manage");
  const { getOrgSettings, saveMultiwaSettings } = await import("../src/actions/settings");
  const { getReceiptReport } = await import("../src/actions/analytics");
  const { GET: exportReport } = await import("../src/app/api/reports/receipts/route");
  const { getProviders, getActiveServices } = await import("../src/actions/slots");
  const form = new FormData();
  const email = fixture + "desk@example.invalid";
  Object.entries({ name: "Front desk", email, password: "fixture password", role: "RECEPTIONIST" }).forEach(([k, v]) => form.set(k, v));
  const initial = { success: false, error: null };
  assert.ok((await createStaffAction(initial, form)).success);
  const desk = await prisma.user.findUniqueOrThrow({ where: { email } });
  assert.equal(desk.role, "RECEPTIONIST");

  const day = format(nextMonday(addWeeks(new Date(), 1)), "yyyy-MM-dd");
  const makeVisit = (userId: string, serviceId: string, patientName: string, at = "09:00") => {
    const startTime = parse(day + " " + at, "yyyy-MM-dd HH:mm", new Date());
    return prisma.booking.create({ data: { userId, serviceTypeId: serviceId, patientName, patientPhone: "0000000000",
      date: new Date(day), startTime, endTime: new Date(+startTime + 1800000), status: "CONFIRMED" } });
  };
  const providers = await Promise.all([clinic, clinic, other].map((org, i) =>
    prisma.user.create({ data: {
      organizationId: org.id, name: "Practitioner " + i, email: fixture + i + "@example.invalid", hashedPassword: "unused",
      schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" } },
      serviceTypes: { create: { name: "Consultation", duration: 30 } },
    }, include: { serviceTypes: true } })));
  const [a, b, foreign] = await Promise.all(providers.map((p, i) => makeVisit(p.id, p.serviceTypes[0].id, fixture + i)));
  await makeVisit(a.userId, a.serviceTypeId, "Occupied", "10:30");
  actor = desk;

  await t.test("daily agenda links select one visit within the current clinic", async () => {
    assert.deepEqual((await getBookings({ visitId: b.id })).rows.map(row => row.id), [b.id]);
    assert.equal((await getBookings({ visitId: foreign.id })).total, 0);
    assert.equal((await getBookings({ visitId: "" })).total, 0);
  });

  await t.test("two practitioners are searchable and another clinic is excluded", async () => {
    const { rows } = await getBookings({ search: fixture });
    assert.deepEqual(rows.map(row => row.id).sort(), [a.id, b.id].sort());
    assert.ok(rows.every(row => !("managementToken" in row)));
    assert.equal((await getReceptionTimes(foreign.id, foreign.startTime.toISOString(), day, foreign.rescheduleCount)).times.length, 0);
    assert.equal((await rescheduleBookingAtDesk(foreign.id, foreign.startTime.toISOString(), day, "11:00", foreign.rescheduleCount)).success, false);
  });

  await t.test("1,000 visits paginate in clinic time with stable ties and scoped search, status and payment filters", async t => {
    const previousZone = process.env.TZ;
    process.env.TZ = "Asia/Jakarta";
    t.after(() => {
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
      actor = desk;
    });
    const now = new Date(2032, 11, 31, 12);
    t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
    const today = startOfDay(now);
    const tomorrow = addDays(today, 1);
    const batch = randomUUID();
    const records = Array.from({ length: 1000 }, (_, i) => {
      const provider = providers[i % 2];
      const startTime = addMinutes(i < 500 ? today : tomorrow, Math.floor((i % 500) / 2));
      const suffix = String(i).padStart(4, "0");
      return {
        id: batch + suffix, userId: provider.id, serviceTypeId: provider.serviceTypes[0].id,
        patientName: batch + " " + suffix, patientPhone: "0800" + suffix,
        startTime, endTime: addMinutes(startTime, 1), date: today,
        status: i % 10 === 0 ? "CANCELLED" : "COMPLETED",
        paymentStatus: i % 20 === 0 ? "REVIEW" : "UNPAID",
      } satisfies Prisma.BookingCreateManyInput;
    });
    await prisma.booking.createMany({ data: records });
    await prisma.booking.create({ data: { ...records[0], id: batch + "foreign",
      userId: foreign.userId, serviceTypeId: foreign.serviceTypeId } });
    const byTimeDescending = [...records].sort((a, b) =>
      +b.startTime - +a.startTime || a.id.localeCompare(b.id));
    const allIds: string[] = [];
    for (let page = 1; page <= 40; page++) {
      const result = await getBookings({ search: batch, page });
      assert.deepEqual([result.total, result.pageCount, result.page, result.rows.length], [1000, 40, page, 25]);
      allIds.push(...result.rows.map(row => row.id));
    }
    assert.deepEqual(allIds, byTimeDescending.map(row => row.id));
    for (const [dateFilter, offset] of [["today", 0], ["tomorrow", 500]] as const) {
      const result = await getBookings({ day: dateFilter, search: batch, page: 0 });
      assert.deepEqual([result.total, result.page, result.pageCount], [500, 1, 20]);
      assert.deepEqual(result.rows.map(row => row.id), records.slice(offset, offset + 25).map(row => row.id));
    }
    const reviewed = await getBookings({ day: "tomorrow", search: batch, status: "CANCELLED", reviewOnly: true });
    assert.deepEqual(reviewed.rows.map(row => row.id),
      records.slice(500).filter(r => r.paymentStatus === "REVIEW").map(r => r.id));
    const last = await getBookings({ search: records[0].patientPhone, page: 40 });
    assert.deepEqual([last.page, last.total, last.rows[0].id], [1, 1, records[0].id]);
    const empty = await getBookings({ search: records[0].patientName, day: "tomorrow" });
    assert.deepEqual(empty, { rows: [], total: 0, page: 1, pageCount: 1, hasInactiveUpcoming: false });
    actor = providers[0];
    const personal = await getBookings({ search: batch, page: 1001 });
    assert.deepEqual([personal.total, personal.pageCount, personal.page], [500, 20, 20]);
    assert.deepEqual(personal.rows.map(row => row.id),
      byTimeDescending.filter(row => row.userId === providers[0].id).slice(-25).map(row => row.id));
    actor = owner;
    assert.equal((await getBookings({ search: batch })).total, 1000);

    // Keep tied appointment times on both sides of a clinic midnight. The earlier
    // reminder deadline must not move tomorrow's appointment into today's list.
    const failed = [...records.slice(0, 26), records[500]];
    const outside = await prisma.booking.create({ data: { ...records[1], id: batch + "later",
      startTime: addDays(today, 2), endTime: addMinutes(addDays(today, 2), 1) } });
    const deadline = addDays(today, -1);
    await prisma.bookingReminder.createMany({ data: [
      ...[...failed.map(row => row.id), batch + "foreign", outside.id].map((bookingId, index) => ({
        bookingId, status: "FAILED" as const, failureReason: index % 2 ? "delivery_unknown" : "invalid_phone",
        scheduledFor: deadline, nextAttemptAt: deadline,
      })),
      ...(["SENT", "SKIPPED", "SCHEDULED", "CANCELLED", "SENDING"] as const).map((status, index) => ({
        bookingId: records[26 + index].id, status, scheduledFor: deadline, nextAttemptAt: deadline,
      })),
    ] });
    const attention = { reminderAttention: true, search: batch } as const;
    for (actor of [desk, owner]) {
      const first = await getBookings({ ...attention, day: "next-two-days" });
      const second = await getBookings({ ...attention, day: "next-two-days", page: 2 });
      assert.deepEqual([first.total, first.pageCount, second.total, second.pageCount], [27, 2, 27, 2]);
      assert.deepEqual([...first.rows, ...second.rows].map(row => row.id), failed.map(row => row.id));
      assert.equal((await getBookings({ ...attention, day: "today" })).total, 26);
      assert.deepEqual((await getBookings({ ...attention, day: "tomorrow" })).rows.map(row => row.id), [records[500].id]);
      const reviewed = await getBookings({ ...attention, day: "today", status: "CANCELLED", reviewOnly: true });
      assert.deepEqual(reviewed.rows.map(row => row.id), [records[0].id, records[20].id]);
    }
    actor = providers[1];
    assert.deepEqual((await getBookings({ ...attention, day: "next-two-days" })).rows.map(row => row.id),
      failed.filter(row => row.userId === actor.id).map(row => row.id));
  });

  await t.test("slot conflicts, retries and the patient's change allowance are preserved", async () => {
    const initialStart = a.startTime.toISOString();
    const times = await getReceptionTimes(a.id, initialStart, day, a.rescheduleCount);
    assert.equal(times.error, null);
    assert.ok(times.times.includes("11:00"));
    assert.ok(!times.times.includes("10:30"));
    // Forms already open during an upgrade have no schedule revision.
    // @ts-expect-error Exercise the old slot request.
    assert.equal((await getReceptionTimes(a.id, initialStart, day)).scheduleChanged, true);
    // @ts-expect-error Exercise the old save request.
    assert.equal((await rescheduleBookingAtDesk(a.id, initialStart, day, "11:30")).scheduleChanged, true);
    assert.equal((await rescheduleBookingAtDesk(a.id, initialStart, day, "11:30", NaN)).scheduleChanged, true);
    assert.equal((await rescheduleBookingAtDesk(a.id, initialStart, day, "10:30", a.rescheduleCount)).success, false);
    for (const visit of [a, b]) {
      const result = await rescheduleBookingAtDesk(visit.id, visit.startTime.toISOString(), day, "11:00", visit.rescheduleCount);
      assert.ok(result.success, result.error);
      const moved = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
      assert.deepEqual([moved.userId, moved.serviceTypeId, format(moved.startTime, "HH:mm"), moved.rescheduleCount, moved.deskRescheduleCount],
        [visit.userId, visit.serviceTypeId, "11:00", 1, 1]);
    }
    const staleTimes = () => getReceptionTimes(a.id, initialStart, day, a.rescheduleCount);
    assert.equal((await staleTimes()).scheduleChanged, true);
    assert.equal((await rescheduleBookingAtDesk(a.id, initialStart, day, "11:30", a.rescheduleCount)).scheduleChanged, true);
    // Returning to the original hour invalidates both the old desk and patient forms.
    const afterFirstMove = await getBookingByToken(a.managementToken);
    assert.ok(afterFirstMove);
    assert.ok((await rescheduleBookingAtDesk(a.id, afterFirstMove.startTime.toISOString(), day, "09:00", afterFirstMove.scheduleRevision)).success);
    const staleDeskMove = await rescheduleBookingAtDesk(a.id, initialStart, day, "11:30", a.rescheduleCount);
    assert.equal(staleDeskMove.success, false, "The original desk form must remain stale after the appointment returns to its original hour");
    assert.equal(staleDeskMove.scheduleChanged, true);
    const afterRoundTrip = await staleTimes();
    assert.equal(afterRoundTrip.scheduleChanged, true);
    assert.deepEqual(afterRoundTrip.times, []);
    const current = await getBookingByToken(a.managementToken);
    assert.ok(current);
    assert.equal(current.startTime.toISOString(), initialStart);
    assert.equal(current.rescheduleCount, 0);
    assert.equal(current.scheduleRevision, 2);
    assert.equal((await getRescheduleTimes(a.managementToken, day, a.rescheduleCount)).scheduleChanged, true);
    assert.equal((await rescheduleBookingByPatient(a.managementToken, day, "11:30", a.rescheduleCount)).scheduleChanged, true);
    assert.equal((await cancelBookingByPatient(a.managementToken, a.rescheduleCount)).scheduleChanged, true);
    assert.ok((await rescheduleBookingByPatient(a.managementToken, day, "11:30", current.scheduleRevision)).success);
    assert.equal((await rescheduleBookingByPatient(a.managementToken, day, "09:30", current.scheduleRevision + 1)).success, false);
  });

  await t.test("a desk save that overlaps another move checks the revision after acquiring the schedule lock", async () => {
    const visit = await makeVisit(a.userId, a.serviceTypeId, "Overlapping desk move", "09:30");
    const start = visit.startTime.toISOString();
    const result = await duringLockedChange(prisma, async tx => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${visit.userId} FOR NO KEY UPDATE`;
      const change = { rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 } };
      const where = { id: visit.id };
      await tx.booking.update({ where, data: { ...change, startTime: addMinutes(visit.startTime, 90), endTime: addMinutes(visit.endTime, 90) } });
      await tx.booking.update({ where, data: { ...change, startTime: visit.startTime, endTime: visit.endTime } });
    }, () => rescheduleBookingAtDesk(visit.id, start, day, "10:00", visit.rescheduleCount));
    assert.equal(result.success, false);
    assert.equal(result.scheduleChanged, true);
    const saved = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
    assert.deepEqual([saved.startTime, saved.status, saved.rescheduleCount, saved.deskRescheduleCount], [visit.startTime, "CONFIRMED", 2, 2]);
  });

  await t.test("the desk cannot edit team, configure integrations, collect payments or export finance", async () => {
    assert.deepEqual(await getStaffMembers(), []);
    assert.equal((await createStaffAction(initial, form)).success, false);
    assert.equal((await updateStaffAction(owner.id, form)).success, false);
    assert.equal(await getOrgSettings(), null);
    assert.equal((await saveMultiwaSettings(initial, new FormData())).success, false);
    assert.equal((await markAsPaidAction(a.id, 175000, "CASH")).success, false);
    await assert.rejects(getReceiptReport(day), /Unauthorized/);
    assert.equal((await exportReport(new Request("http://localhost/api/reports/receipts?period=" + day))).status, 401);
    await prisma.serviceType.create({ data: { userId: desk.id, name: "Former service", duration: 30 } });
    assert.ok(!(await getProviders()).some(p => p.id === desk.id));
    assert.deepEqual(await getActiveServices(desk.id), []);
  });

  await t.test("an owner reschedules a visit before and after settlement with the same deposit and receipts", async t => {
    actor = owner;
    t.after(() => { actor = desk; });
    const visit = await makeVisit(b.userId, b.serviceTypeId, "Owner reschedule", "10:00");
    await prisma.booking.update({ where: { id: visit.id }, data: {
      totalPrice: 350000, dpAmount: 175000, paymentStatus: "PARTIAL",
      receipts: { create: { amount: 175000, source: "MIDTRANS", receivedAt: new Date() } },
    } });
    const ledger = () => prisma.paymentReceipt.findMany({ where: { bookingId: visit.id }, orderBy: { id: "asc" } });
    const deposit = await ledger();
    const originalStart = visit.startTime.toISOString();
    const slots = await getReceptionTimes(visit.id, originalStart, day, visit.rescheduleCount);
    assert.equal(slots.error, null);
    assert.ok(slots.times.includes("10:30"));
    assert.ok(!slots.times.includes("11:00"));
    assert.equal((await rescheduleBookingAtDesk(visit.id, originalStart, day, "11:00", visit.rescheduleCount)).success, false);
    assert.equal((await rescheduleBookingAtDesk(foreign.id, foreign.startTime.toISOString(), day, "11:30", foreign.rescheduleCount)).success, false);
    const result = await rescheduleBookingAtDesk(visit.id, originalStart, day, "10:30", visit.rescheduleCount);
    assert.ok(result.success, result.error);
    assert.equal((await rescheduleBookingAtDesk(visit.id, originalStart, day, "11:30", visit.rescheduleCount)).success, false);
    const partial = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
    assert.deepEqual([partial.paymentStatus, partial.totalPrice, partial.dpAmount, partial.deskRescheduleCount], ["PARTIAL", 350000, 175000, 1]);
    assert.deepEqual(await ledger(), deposit);
    assert.ok((await markAsPaidAction(visit.id, 175000, "BANK_TRANSFER")).success);
    const settled = await ledger();
    assert.equal(settled.length, 2);
    assert.equal(settled.reduce((total, receipt) => total + receipt.amount, 0), 350000);
    assert.ok((await rescheduleBookingAtDesk(visit.id, partial.startTime.toISOString(), day, "11:30", partial.rescheduleCount)).success);
    const moved = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
    assert.deepEqual([moved.userId, moved.serviceTypeId, moved.managementToken, moved.paymentStatus, moved.totalPrice,
      moved.dpAmount, format(moved.startTime, "HH:mm"), moved.deskRescheduleCount],
      [visit.userId, visit.serviceTypeId, visit.managementToken, "PAID", 350000, 175000, "11:30", 2]);
    assert.equal((await getBookingByToken(visit.managementToken))?.rescheduleCount, 0);
    assert.deepEqual(await ledger(), settled);
  });

  await t.test("a desk move retains the original payment deadline and an expired hold cannot move", async () => {
    const pending = await makeVisit(b.userId, b.serviceTypeId, "Pending deposit");
    const deadline = new Date(Date.now() + 600000);
    await prisma.booking.update({ where: { id: pending.id }, data: {
      status: "PENDING", paymentGateway: "MIDTRANS", paymentDueAt: deadline, dpAmount: 175000, totalPrice: 350000,
    } });
    assert.ok((await rescheduleBookingAtDesk(pending.id, pending.startTime.toISOString(), day, "09:30", pending.rescheduleCount)).success);
    const moved = await prisma.booking.findUniqueOrThrow({ where: { id: pending.id } });
    assert.equal(moved.paymentDueAt?.getTime(), deadline.getTime());
    await prisma.booking.update({ where: { id: pending.id }, data: { paymentDueAt: new Date(Date.now() - 50) } });
    assert.deepEqual((await getReceptionTimes(pending.id, moved.startTime.toISOString(), day, moved.rescheduleCount)).times, []);
    assert.equal((await rescheduleBookingAtDesk(pending.id, moved.startTime.toISOString(), day, "10:00", moved.rescheduleCount)).success, false);
    assert.equal((await getBookingByToken(pending.managementToken))?.status, "CANCELLED");
  });

  await t.test("an owner without an organization schedules only their own visits", async t => {
    actor = owner;
    t.after(async () => {
      await prisma.user.update({ where: { id: owner.id }, data: { organizationId: clinic.id } });
      await prisma.user.update({ where: { id: foreign.userId }, data: { organizationId: other.id } });
      actor = desk;
    });
    await prisma.user.update({ where: { id: foreign.userId }, data: { organizationId: null } });
    await prisma.user.update({ where: { id: owner.id }, data: { organizationId: null,
      schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" } } } });
    const service = await prisma.serviceType.create({ data: { userId: owner.id, name: "Solo", duration: 30 } });
    const visit = await makeVisit(owner.id, service.id, "Solo visit");
    assert.deepEqual((await getReceptionTimes(foreign.id, foreign.startTime.toISOString(), day, foreign.rescheduleCount)).times, []);
    assert.equal((await rescheduleBookingAtDesk(foreign.id, foreign.startTime.toISOString(), day, "11:00", foreign.rescheduleCount)).success, false);
    assert.ok((await rescheduleBookingAtDesk(visit.id, visit.startTime.toISOString(), day, "11:00", visit.rescheduleCount)).success);
  });

  await t.test("conversion preserves active practitioner visits and retires subscription and setup visibility", async () => {
    actor = owner;
    const change = (staff: { id: string; name: string; email: string }) => {
      const edit = new FormData();
      for (const [key, value] of Object.entries({ name: staff.name, email: staff.email, role: "RECEPTIONIST" })) edit.set(key, value);
      return updateStaffAction(staff.id, edit);
    };
    assert.match((await change(providers[0])).error ?? "", /kunjungan aktif/);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: providers[0].id } })).role, "STAFF");
    const { subscriptionHash } = await import("../src/lib/calendar-subscription");
    const { GET: calendar } = await import("../src/app/api/calendar/subscriptions/[feed]/route");
    const { readFirstBookingGuide } = await import("../src/lib/first-booking-guide");
    const filename = randomBytes(32).toString("base64url") + ".ics";
    const unused = await prisma.user.create({ data: { name: "Retired practitioner", email: fixture + "retired@example.invalid",
      hashedPassword: "unused", organizationId: clinic.id, calendarSubscriptionHash: subscriptionHash(filename),
      serviceTypes: { create: { name: "Old consultation", duration: 30 } },
    } });
    const readCalendar = () => calendar(new Request("http://localhost/"), { params: Promise.resolve({ feed: filename }) });
    assert.equal((await readCalendar()).status, 200);
    assert.ok((await change(unused)).success);
    assert.equal((await readCalendar()).status, 404);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: unused.id } })).calendarSubscriptionHash, null);
    assert.deepEqual(await readFirstBookingGuide({ role: "OWNER", organizationId: clinic.id, currentUserId: owner.id,
      userFilter: { userId: unused.id } }), { step: "service" });
  });

  actor = providers[0];
  assert.deepEqual((await getBookings({ search: fixture })).rows.map(row => row.id), [a.id]);
  assert.equal((await getReceptionTimes(b.id, b.startTime.toISOString(), day, b.rescheduleCount)).times.length, 0);
  actor = desk;
  await prisma.user.update({ where: { id: desk.id }, data: { organizationId: null } });
  try { await assert.rejects(getBookings(), /Unauthorized/); }
  finally { await prisma.user.update({ where: { id: desk.id }, data: { organizationId: clinic.id } }); }
});
