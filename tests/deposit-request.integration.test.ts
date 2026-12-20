import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes } from "date-fns";
import nextCache from "next/cache";
import { toDatabaseDate } from "../src/lib/booking-date";

test("one owner request survives a shift change and ends on receipt without granting cashier access", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const now = new Date("2031-01-12T23:57:00+07:00");
  t.mock.timers.enable({ apis: ["Date"], now: +now });
  const session = new AsyncLocalStorage<{ id: string; role: string; organizationId: string | null }>();
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const mock = new Module(path);
  mock.exports = { auth: async () => session.getStore() ? { user: session.getStore() } : null };
  loader.cache[path] = mock;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { getBookings, requestDepositReviewAction } = await import("../src/actions/admin-bookings");
  const { readDeskToday } = await import("../src/lib/desk-today");
  const { recordMidtransPayment } = await import("../src/lib/payment/receipts");
  const { prisma } = await import("../src/lib/prisma");
  const [clinic, other] = await Promise.all(["Melati", "Mawar"].map(name =>
    prisma.organization.create({ data: { name, slug: randomUUID() } })));
  const members = { organizationId: { in: [clinic.id, other.id] } };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.deleteMany({ where: { id: members.organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const member = (role: "RECEPTIONIST" | "OWNER" | "STAFF", name: string, organizationId = clinic.id) =>
    prisma.user.create({ data: { role, name, organizationId, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [a, b, owner, doctor, outside, outsider] = await Promise.all([
    member("RECEPTIONIST", "Ayu"), member("RECEPTIONIST", "Dita"), member("OWNER", "Rani"), member("STAFF", "Budi"),
    member("RECEPTIONIST", "Mira", other.id), member("OWNER", "Eka", other.id),
  ]);
  const service = await prisma.serviceType.create({ data: { userId: doctor.id, name: "Kontrol", duration: 30 } });
  const startTime = addMinutes(now, 63);
  const visit = await prisma.booking.create({ data: {
    userId: doctor.id, serviceTypeId: service.id, startTime, endTime: addMinutes(startTime, 30),
    date: toDatabaseDate(startTime), patientName: "Reza", patientPhone: "000000000", paymentGateway: "MIDTRANS",
    totalPrice: 350000, dpAmount: 175000, paymentDueAt: addMinutes(now, 15), paymentRefId: "private-token",
  } });
  const input = { bookingId: visit.id, scheduleRevision: 0, dpAmount: 175000 };
  const request = () => requestDepositReviewAction(input);
  const detail = async () => (await getBookings({ visitId: visit.id })).rows[0];
  assert.equal((await session.run(a, detail)).canRequestDepositReview, true);
  assert.equal((await request()).success, false);
  for (const actor of [owner, doctor, outside]) assert.equal((await session.run(actor, request)).success, false);
  await prisma.user.update({ where: { id: b.id }, data: { deactivatedAt: now } });
  assert.equal((await session.run(b, request)).success, false);
  await prisma.user.update({ where: { id: b.id }, data: { deactivatedAt: null } });
  for (const change of [{ scheduleRevision: 1 }, { dpAmount: 100000 }]) {
    assert.equal((await session.run(a, () => requestDepositReviewAction({ ...input, ...change }))).success, false);
  }
  for (const data of [
    { paymentDueAt: now }, { paymentGateway: null }, { dpAmount: 350000 }, { status: "CANCELLED" as const },
    { paymentStatus: "REVIEW" as const }, { legacyPaymentReview: true },
  ]) {
    await prisma.booking.update({ where: { id: visit.id }, data: {
      status: "PENDING", paymentStatus: "UNPAID", paymentDueAt: visit.paymentDueAt, paymentGateway: "MIDTRANS",
      dpAmount: 175000, ...data,
    } });
    assert.equal((await session.run(a, request)).success, false);
  }
  const before = await prisma.booking.update({ where: { id: visit.id }, data: { legacyPaymentReview: false } });
  assert.equal(await prisma.depositReviewRequest.count({ where: { bookingId: visit.id } }), 0);
  const results = await Promise.all([session.run(a, request), session.run(b, request)]);
  assert.ok(results.every(r => r.success));
  const where = { bookingId: visit.id };
  const original = await prisma.depositReviewRequest.findUniqueOrThrow({ where });
  assert.ok([a.id, b.id].includes(original.requestedById!));
  assert.equal(original.organizationId, clinic.id);
  assert.equal((await session.run(a, request)).success, true);
  assert.deepEqual(await prisma.depositReviewRequest.findMany({ where }), [original]);
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: visit.id } }), before);
  assert.equal(await prisma.paymentReceipt.count({ where }), 0);
  assert.equal((await session.run(doctor, detail)).depositReviewRequest, undefined);
  assert.deepEqual((await session.run(outsider, readDeskToday))?.depositTasks, []);
  const desk = await session.run(owner, readDeskToday);
  assert.equal(desk?.visits.length, 0);
  assert.deepEqual(desk?.depositTasks.map(task => task.id), [visit.id]);
  assert.doesNotMatch(JSON.stringify(desk), /private-token|000000000|requestedById/);
  t.mock.timers.tick(5 * 60000);
  const afterMidnight = await session.run(owner, readDeskToday);
  assert.equal(afterMidnight?.visits.length, 1);
  assert.deepEqual(afterMidnight?.depositTasks.map(task => task.requestedByName), [original.requestedByName]);
  // At the exact deadline the request stops without crediting money. Reopening
  // the unpaid window on this same booking must preserve the first attribution.
  t.mock.timers.tick(10 * 60000);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, []);
  assert.equal((await session.run(owner, detail)).depositReviewRequest?.state, "closed");
  assert.equal((await session.run(b, request)).success, false);
  assert.equal(await prisma.paymentReceipt.count({ where }), 0);
  await prisma.booking.update({ where: { id: visit.id }, data: { paymentDueAt: addMinutes(now, 30) } });
  assert.equal((await session.run(b, request)).success, true);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, afterMidnight?.depositTasks);
  assert.deepEqual(await prisma.depositReviewRequest.findMany({ where }), [original]);
  // A legacy receipt can be visible before a stale UNPAID flag has been corrected.
  const old = await prisma.paymentReceipt.create({ data: { ...where, source: "MIDTRANS", amount: 175000, receivedAt: now } });
  assert.equal((await session.run(a, request)).success, false);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, []);
  await prisma.paymentReceipt.delete({ where: { id: old.id } });
  await Promise.all([recordMidtransPayment(visit.id, 175000, now), recordMidtransPayment(visit.id, 175000, now)]);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, []);
  assert.equal((await session.run(a, request)).success, false);
  assert.equal((await session.run(owner, detail)).depositReviewRequest?.state, "received");
  assert.deepEqual(await prisma.depositReviewRequest.findMany({ where }), [original]);
  assert.deepEqual(await prisma.paymentReceipt.findMany({ where, select: { amount: true, source: true } }),
    [{ amount: 175000, source: "MIDTRANS" }]);
});
