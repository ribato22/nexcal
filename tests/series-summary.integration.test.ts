import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes, addWeeks } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("a series summary only includes the selected patient's visits, current schedule and individual payments", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  let actor: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const mock = new Module(path);
  mock.exports = { auth: async () => actor ? { user: { id: actor } } : null };
  loader.cache[path] = mock;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { getSeriesSummary } = await import("../src/actions/series-summary");
  const { getBookings } = await import("../src/actions/admin-bookings");

  const clinic = await prisma.organization.create({ data: { name: "Klinik Seri", slug: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Klinik luar", slug: randomUUID() } });
  t.after(async () => {
    const organizationId = { in: [clinic.id, other.id] };
    const bookings = { user: { organizationId } };
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
      await prisma.booking.deleteMany({ where: bookings });
      await prisma.user.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const user = (role: "OWNER" | "RECEPTIONIST" | "STAFF", organizationId = clinic.id) =>
    prisma.user.create({ data: { role, organizationId, name: role, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [owner, desk, doctor, outsider] = await Promise.all([
    user("OWNER"), user("RECEPTIONIST"), user("STAFF"), user("OWNER", other.id),
  ]);
  const service = await prisma.serviceType.create({ data: { userId: doctor.id, name: "Terapi", duration: 30, price: 350000 } });
  const first = new Date("2030-01-07T09:00:00");
  const booking = (startTime: Date) => ({
    userId: doctor.id, serviceTypeId: service.id, totalPrice: 350000, startTime, endTime: addMinutes(startTime, 30),
    date: toDatabaseDate(startTime), patientName: "Ayu Simulasi", patientPhone: "0700000001", patientNotes: "Rahasia",
  });
  const source = await prisma.booking.create({ data: {
    ...booking(first), status: "COMPLETED", paymentStatus: "PAID", dpAmount: 175000, paymentGateway: "MIDTRANS",
    paymentUrl: "https://example.invalid/payment", receipts: { create: [
      { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
      { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
    ] },
  } });
  const linked = (date: Date) => ({ ...booking(date), seriesSourceId: source.id, seriesScheduledFor: toDatabaseDate(date),
    deskCreatedById: desk.id, deskAgreedAt: new Date() });
  const cancelled = await prisma.booking.create({ data: {
    ...linked(addWeeks(first, 2)), status: "CANCELLED", cancelReason: "Rahasia",
  } });
  const original = addWeeks(first, 1);
  const start = addMinutes(original, 120);
  const moved = await prisma.booking.create({ data: {
    ...linked(start), status: "CONFIRMED", rescheduleCount: 1, deskRescheduleCount: 1,
    seriesChanges: { create: { action: "MOVE", actorId: desk.id, actorName: "Rahasia", agreedAt: new Date(),
      batchId: randomUUID(), fromStart: original, fromEnd: addMinutes(original, 30), toStart: start, toEnd: addMinutes(start, 30) } },
  } });
  const unrelated = await prisma.booking.create({ data: { ...booking(addWeeks(first, 3)), status: "CONFIRMED" } });

  for (actor of [null, outsider.id, doctor.id]) assert.equal(await getSeriesSummary(source.id), null);
  assert.ok((await getBookings()).rows.every(row => !row.seriesSummaryIds));
  actor = desk.id;
  const { rows } = await getBookings();
  for (const visit of [source, moved, cancelled]) {
    assert.deepEqual(rows.find(row => row.id === visit.id)?.seriesSummaryIds, [source.id]);
  }
  assert.equal(rows.find(row => row.id === unrelated.id)?.seriesSummaryIds, undefined);
  assert.equal(await getSeriesSummary(unrelated.id), null);
  const result = await getSeriesSummary(source.id);
  assert.ok(result);
  assert.deepEqual([result.patient, result.clinic], ["Ayu Simulasi", "Klinik Seri"]);
  assert.deepEqual(result.visits.map(v => [v.startTime, v.status, v.paymentStatus, v.netReceived]), [
    [first, "COMPLETED", "PAID", 350000], [start, "CONFIRMED", "UNPAID", 0],
    [cancelled.startTime, "CANCELLED", "UNPAID", 0],
  ]);
  assert.deepEqual(result.visits[1].previousStart, original);
  const text = JSON.stringify(result);
  for (const hidden of [source.patientPhone, "Rahasia", "example.invalid", source.managementToken, desk.id, source.id, moved.id]) {
    assert.ok(!text.includes(hidden), "Keep internal data out of the patient summary");
  }
  await prisma.user.update({ where: { id: desk.id }, data: { deactivatedAt: new Date() } });
  assert.equal(await getSeriesSummary(source.id), null);
  actor = owner.id;
  assert.deepEqual(await getSeriesSummary(source.id), result);
  // The same follow-up can anchor a new series. Keep its appointments and money separate.
  const nested = await prisma.booking.create({ data: {
    ...linked(addWeeks(first, 4)), seriesSourceId: moved.id, status: "CONFIRMED", paymentStatus: "PARTIAL", dpAmount: 175000,
    receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt: new Date() } },
  } });
  const branch = (await getBookings()).rows.find(row => row.id === moved.id);
  assert.deepEqual(branch?.seriesSummaryIds, [source.id, moved.id]);
  assert.deepEqual((await getSeriesSummary(moved.id))?.visits.map(v => [v.startTime, v.netReceived]),
    [[start, 0], [nested.startTime, 175000]]);
  assert.deepEqual(await getSeriesSummary(source.id), result);
  await prisma.booking.update({ where: { id: moved.id }, data: { patientPhone: "0700000002" } });
  assert.equal(await getSeriesSummary(source.id), null);
  await prisma.booking.update({ where: { id: moved.id }, data: { patientPhone: source.patientPhone, userId: outsider.id } });
  assert.equal(await getSeriesSummary(source.id), null);
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: source.id } }), 2);
});
