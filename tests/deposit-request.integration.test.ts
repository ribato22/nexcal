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
  const { getBookings, requestDepositReviewAction, closeUnpaidDepositAction, checkMidtransStatusAction, updateBookingStatus } =
    await import("../src/actions/admin-bookings");
  const { readDeskToday } = await import("../src/lib/desk-today");
  const { applyMidtransStatus, recordMidtransPayment } = await import("../src/lib/payment/receipts");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  const { prisma } = await import("../src/lib/prisma");
  const gateway = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
  const [clinic, other] = await Promise.all(["Melati", "Mawar"].map(name =>
    prisma.organization.create({ data: { name, slug: randomUUID(), midtransServerKey: "SB-Mid-server-deposit-request" } })));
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
  // The clock can pass the deadline before any worker releases the hold.
  t.mock.timers.tick(10 * 60000);
  const expired = await session.run(owner, readDeskToday);
  assert.deepEqual(expired?.depositTasks.map(task => [task.id, task.state]), [[visit.id, "expired"]]);
  assert.deepEqual(expired?.visits, []);
  const released = await session.run(owner, detail);
  assert.equal(released.depositReviewRequest?.state, "expired");
  assert.equal(released.canRescheduleAtDesk, false);
  assert.equal(released.status, "CANCELLED");
  // Old staff tabs must not turn the expiry into a manual cancellation before the sweep.
  const cancel = new FormData();
  cancel.set("bookingId", visit.id);
  cancel.set("scheduleRevision", "0");
  cancel.set("status", "CANCELLED");
  for (const actor of [doctor, owner]) {
    assert.equal((await session.run(actor, () => updateBookingStatus(cancel))).success, false);
  }
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: visit.id } }), before);
  assert.equal((await session.run(b, request)).success, false);
  assert.equal(await prisma.paymentReceipt.count({ where }), 0);
  await expireDepositHolds(prisma, { userId: doctor.id });
  assert.deepEqual((await session.run(a, readDeskToday))?.depositTasks, expired?.depositTasks);
  assert.deepEqual((await session.run(outsider, readDeskToday))?.depositTasks, []);
  const key = visit.paymentDueAt!.toISOString();
  const close = (note = "Mutasi dan Midtrans sudah diperiksa", deadline = key) =>
    closeUnpaidDepositAction(visit.id, deadline, note);
  for (const actor of [a, b, doctor, outsider]) assert.equal((await session.run(actor, () => close())).success, false);
  assert.equal((await session.run(owner, () => close("   "))).success, false);
  assert.equal((await session.run(owner, () => close("Salah", now.toISOString()))).success, false);
  assert.equal(gateway.mock.callCount(), 0);
  for (const status of ["unavailable", "pending", "refund", "chargeback", "settlement"]) {
    gateway.mock.mockImplementationOnce(async () => status === "unavailable" ? new Response(null, { status: 503 }) :
      Response.json({ order_id: "NEXCAL-" + visit.id, status_code: "200", transaction_status: status,
        currency: "IDR", payment_type: "bank_transfer", gross_amount: status === "settlement" ? "123.00" : "175000.00" }));
    assert.equal((await session.run(owner, () => close())).success, false, status);
    assert.equal(await prisma.depositRequestDecision.count({ where }), 0);
    assert.equal((await session.run(owner, detail)).depositReviewRequest?.state, "expired");
  }
  const decisions = await Promise.all(["Mutasi diperiksa", "Tidak ada transaksi"].map(note =>
    session.run(owner, () => close(note))));
  assert.equal(decisions.filter(result => result.success).length, 1);
  const resolved = (await session.run(owner, detail)).depositReviewRequest!;
  assert.equal(resolved.state, "closed");
  assert.equal(resolved.noReceiptDecision?.reviewedByName, owner.name);
  assert.equal((await session.run(owner, () => close(resolved.noReceiptDecision!.note))).success, true);
  assert.equal((await session.run(b, detail)).depositReviewRequest?.noReceiptDecision, undefined);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, []);
  assert.equal(await prisma.paymentReceipt.count({ where }), 0);
  // A 2.36.0 worker could already have flagged the third miss after closure.
  // Only a fresh lookup of this order can clear the stale flag, never an unrelated DANA ID.
  const oldDecision = await prisma.depositRequestDecision.findFirstOrThrow({ where });
  await prisma.midtransRecoveryCheck.createMany({ data: [1, 2, 3].map(attempt => ({
    ...where, attempt, scheduledFor: now, finishedAt: new Date(+oldDecision.reviewedAt + attempt * 60000),
    outcome: "NOT_FOUND", needsReview: attempt === 3,
  })) });
  const queued = () => session.run(owner, async () => (await getBookings({ visitId: visit.id, reviewOnly: true })).total);
  assert.equal(await queued(), 1);
  assert.equal((await session.run(owner, () => checkMidtransStatusAction(visit.id, "other-dana-id"))).success, false);
  assert.equal(await queued(), 1);
  assert.equal((await session.run(owner, () => checkMidtransStatusAction(visit.id))).success, true);
  assert.equal(await queued(), 0);
  assert.deepEqual(await prisma.depositRequestDecision.findMany({ where }), [oldDecision]);
  assert.equal(await prisma.paymentReceipt.count({ where }), 0);

  // A new checkout window on the same booking must not inherit the prior decision.
  await prisma.booking.update({ where: { id: visit.id }, data: { paymentDueAt: addMinutes(now, 30),
    status: "PENDING", paymentStatus: "UNPAID", cancelReason: null, paymentExpiredAt: null } });
  assert.equal((await session.run(b, request)).success, true);
  assert.equal((await session.run(owner, () => close())).success, false);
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

  // Even if an owner found no money, a later *first* receipt needs follow-up.
  const later = await prisma.booking.create({ data: {
    userId: doctor.id, serviceTypeId: service.id, startTime: addMinutes(startTime, 60), endTime: addMinutes(startTime, 90),
    date: toDatabaseDate(startTime), patientName: "Santi", patientPhone: "000000001", paymentGateway: "MIDTRANS",
    totalPrice: 350000, dpAmount: 175000, paymentDueAt: addMinutes(now, 40),
  } });
  assert.equal((await session.run(b, () => requestDepositReviewAction({ ...input, bookingId: later.id }))).success, true);
  await applyMidtransStatus(later.id, "EXPIRED");
  const recovery = await prisma.midtransRecoveryCheck.create({ data: {
    bookingId: later.id, attempt: 3, scheduledFor: now, finishedAt: now, outcome: "NOT_FOUND", needsReview: true,
  } });
  const decide = () => closeUnpaidDepositAction(later.id, later.paymentDueAt!.toISOString(), "Bukti belum ditemukan");
  const calls = gateway.mock.callCount();
  assert.equal((await session.run(owner, decide)).success, true);
  assert.equal(gateway.mock.callCount(), calls, "no checkout was issued");
  assert.deepEqual(await prisma.midtransRecoveryCheck.findFirst({ where: { bookingId: later.id } }),
    { ...recovery, needsReview: false });
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks, []);
  await recordMidtransPayment(later.id, 175000, new Date());
  assert.equal((await session.run(owner, decide)).success, false);
  assert.deepEqual((await session.run(owner, readDeskToday))?.depositTasks.map(v => [v.id, v.state]), [[later.id, "late"]]);
  assert.doesNotMatch(JSON.stringify(await session.run(b, readDeskToday)), /Bukti belum ditemukan/);

  for (const [i, event] of (["REVIEW", "REFUND_NOTICE"] as const).entries()) {
    const start = addMinutes(startTime, 120 + 60 * i);
    const flagged = await prisma.booking.create({ data: {
      userId: doctor.id, serviceTypeId: service.id, startTime: start, endTime: addMinutes(start, 30),
      date: toDatabaseDate(start), patientName: "Periksa transaksi", patientPhone: "000000002", paymentGateway: "MIDTRANS",
      totalPrice: 350000, dpAmount: 175000, paymentDueAt: addMinutes(new Date(), 1),
    } });
    assert.equal((await session.run(a, () => requestDepositReviewAction({ ...input, bookingId: flagged.id }))).success, true);
    t.mock.timers.tick(60000);
    await applyMidtransStatus(flagged.id, event);
    const current = await prisma.booking.findUniqueOrThrow({ where: { id: flagged.id } });
    assert.deepEqual([current.status, current.paymentStatus, current.midtransReviewReason], ["CANCELLED", "REVIEW", "GATEWAY"]);
    assert.ok(current.paymentExpiredAt);
    const today = await session.run(owner, readDeskToday);
    assert.equal(today?.visits.some(v => v.id === flagged.id), false);
    assert.equal(today?.depositTasks.find(task => task.id === flagged.id)?.state, "check");
    assert.equal((await session.run(owner, () => closeUnpaidDepositAction(flagged.id,
      flagged.paymentDueAt!.toISOString(), "Tidak boleh menutup sengketa"))).success, false);
    assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: flagged.id } }), 0);
  }

  const { cancelBookingByPatient } = await import("../src/actions/booking-manage");
  const { closeMidtransRecoveryAction } = await import("../src/actions/admin-bookings");
  for (const [marked, actor] of [[true, null], [false, null], [true, doctor], [false, owner]] as const) {
    const start = addMinutes(new Date(), 72 * 60);
    const due = addMinutes(new Date(), 15);
    const cancelled = await prisma.booking.create({ data: {
      userId: doctor.id, serviceTypeId: service.id, startTime: start, endTime: addMinutes(start, 30),
      date: toDatabaseDate(start), patientName: actor ? "Batal oleh klinik" : "Batal via portal", patientPhone: "000000003",
      totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS", paymentRefId: "checkout", paymentDueAt: due,
    } });
    const bookingId = cancelled.id;
    const tasks = async () => (await session.run(owner, readDeskToday))!.depositTasks.filter(task => task.id === bookingId);
    const check = () => session.run(owner, async () => (await getBookings({ visitId: bookingId })).rows[0]);
    const closeMissing = () => session.run(owner, () => (marked ? closeUnpaidDepositAction : closeMidtransRecoveryAction)(
      bookingId, due.toISOString(), "Belum ada penerimaan di Midtrans dan mutasi."));
    if (marked) assert.equal((await session.run(a, () => requestDepositReviewAction({ ...input, bookingId }))).success, true);
    if (actor) {
      const form = new FormData();
      form.set("bookingId", bookingId);
      form.set("scheduleRevision", "0");
      form.set("status", "CANCELLED");
      assert.equal((await session.run(actor, () => updateBookingStatus(form))).success, true);
    } else assert.equal((await cancelBookingByPatient(cancelled.managementToken, 0)).success, true);
    assert.deepEqual((await tasks()).map(task => task.requestedByName), marked ? [a.name] : []);
    assert.equal((await check()).depositReviewRequest?.deadline, undefined);
    assert.equal((await closeMissing()).success, false);
    t.mock.timers.tick(30 * 3600000);
    await prisma.midtransRecoveryCheck.createMany({ data: [1, 2, 3].map(attempt => ({
      bookingId, attempt, scheduledFor: due, finishedAt: new Date(), outcome: "NOT_FOUND", needsReview: attempt === 3,
    })) });
    const open = await check();
    assert.equal((marked ? open.depositReviewRequest : open.midtransRecoveryReview)?.deadline, due.toISOString());
    assert.equal((await closeMissing()).success, true);
    assert.equal((await tasks()).length, 0);
    assert.equal(await prisma.paymentReceipt.count({ where: { bookingId } }), 0);
    await recordMidtransPayment(bookingId, 175000, new Date());
    assert.deepEqual((await tasks()).map(task => [task.state, !!task.cancelledByClinic]), [["cancelled", !!actor]]);
    assert.equal((await closeMissing()).success, false);
    assert.equal(await prisma.paymentReceipt.count({ where: { bookingId } }), 1);
    assert.equal((await check()).expiredDepositState, "REFUND");
  }
});
