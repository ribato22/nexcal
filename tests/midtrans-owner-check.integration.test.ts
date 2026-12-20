import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";

test("only a current clinic owner can reconcile a booking against its merchant", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const key = randomUUID();
  const org = await prisma.organization.create({ data: {
    slug: key, name: "Klinik simulasi", midtransServerKey: "SB-Mid-server-owner-check",
  } });
  const other = await prisma.organization.create({ data: { slug: key + "-other", name: "Klinik kedua" } });
  const orgs = [org.id, other.id];
  t.after(async () => {
    try {
      const users = { organizationId: { in: orgs } };
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: users } } });
      await prisma.booking.deleteMany({ where: { user: users } });
      await prisma.user.deleteMany({ where: users });
      await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
    } finally { await prisma.$disconnect(); }
  });
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST", organizationId: string) =>
    prisma.user.create({ data: { name: role, role, organizationId, hashedPassword: "unused",
      email: randomUUID() + "@example.invalid" } });
  const [owner, practitioner, desk, outsider] = await Promise.all([
    user("OWNER", org.id), user("STAFF", org.id), user("RECEPTIONIST", org.id), user("OWNER", other.id),
  ]);
  const service = await prisma.serviceType.create({ data: { userId: practitioner.id, name: "Simulasi", duration: 30 } });
  const start = new Date(Date.now() + 7 * 86400000);
  const visit = await prisma.booking.create({ data: {
    userId: practitioner.id, serviceTypeId: service.id, patientName: "Pasien simulasi", patientPhone: "0000000000",
    date: start, startTime: start, endTime: new Date(+start + 1800000), totalPrice: 350000, dpAmount: 175000,
    paymentGateway: "MIDTRANS", paymentStatus: "UNPAID", status: "PENDING",
  } });

  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const provider = t.mock.method(globalThis, "fetch", async () => Response.json({
    status_code: "404", status_message: "Transaction does not exist",
  }, { status: 404 }));
  const { checkMidtransStatusAction } = await import("../src/actions/admin-bookings");
  assert.equal(typeof checkMidtransStatusAction, "function", "Reservation details need an owner status check");
  for (actorId of [null, desk.id, practitioner.id, outsider.id]) {
    assert.equal((await checkMidtransStatusAction(visit.id)).success, false);
  }
  actorId = owner.id;
  await prisma.booking.update({ where: { id: visit.id }, data: { paymentGateway: null } });
  assert.equal((await checkMidtransStatusAction(visit.id)).success, false);
  assert.equal(provider.mock.callCount(), 0);
  await prisma.booking.update({ where: { id: visit.id }, data: { paymentGateway: "MIDTRANS" } });
  const missing = await checkMidtransStatusAction(visit.id);
  assert.equal(missing.success, false);
  assert.equal(provider.mock.callCount(), 1);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } })).paymentStatus, "UNPAID");

  // The owner loses the role after requesting the status, before the verified answer is applied.
  provider.mock.mockImplementationOnce(async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { role: "STAFF" } });
    return Response.json({ order_id: "NEXCAL-" + visit.id, currency: "IDR", gross_amount: "175000.00",
      transaction_status: "settlement", status_code: "200", payment_type: "bank_transfer" });
  });
  assert.equal((await checkMidtransStatusAction(visit.id)).success, false);
  assert.equal(provider.mock.callCount(), 2);
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: visit.id } }), 0);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } })).status, "PENDING");

  await t.test("only the owner can resolve an expired recovery check without manufacturing a receipt or a desk request", async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { role: "OWNER" } });
    const { closeMidtransRecoveryAction } = await import("../src/actions/admin-bookings");
    assert.equal(typeof closeMidtransRecoveryAction, "function");
    const { ownerPaymentReviewFilter, releaseExpiredSlot } = await import("../src/lib/payment/deposit-hold");
    const due = new Date(Date.now() - 30 * 3600000);
    const deadline = due.toISOString();
    const note = "Sudah cocokkan mutasi dan transaksi di Midtrans.";
    const { id } = visit;
    const close = (reason = note, window = deadline) => closeMidtransRecoveryAction(id, window, reason);
    const count = () => prisma.booking.count({ where: { id, ...ownerPaymentReviewFilter } });
    const key = { bookingId_attempt: { bookingId: id, attempt: 3 } };
    const read = () => prisma.midtransRecoveryCheck.findUniqueOrThrow({ where: key });
    await prisma.booking.update({ where: { id }, data: {
      ...releaseExpiredSlot(), paymentStatus: "FAILED", paymentDueAt: due, paymentRefId: "private-checkout",
      midtransRecoveryChecks: { create: [1, 2, 3].map(attempt => ({
        attempt, scheduledFor: due, finishedAt: new Date(), outcome: "NOT_FOUND", needsReview: attempt === 3,
      })) },
    } });
    const before = await prisma.booking.findUniqueOrThrow({ where: { id } });
    const calls = provider.mock.callCount();
    for (actorId of [null, desk.id, practitioner.id, outsider.id]) assert.equal((await close()).success, false);
    actorId = owner.id;
    for (const reason of [" ", "x".repeat(501)]) assert.equal((await close(reason)).success, false);
    assert.equal((await close(note, start.toISOString())).success, false);
    for (const outcome of ["PENDING", "REVIEW", "REFUND_NOTICE", "IGNORED", "REJECTED", "CHECKING", "PAID"]) {
      await prisma.midtransRecoveryCheck.update({ where: key, data: { outcome } });
      assert.equal((await close()).success, false);
    }
    await prisma.midtransRecoveryCheck.update({ where: key, data: { outcome: "NOT_FOUND" } });
    await prisma.booking.update({ where: { id }, data: { midtransNextCheckAt: start } });
    assert.equal((await close()).success, false);
    await prisma.booking.update({ where: { id }, data: { midtransNextCheckAt: null } });
    assert.equal(provider.mock.callCount(), calls);

    for (const transaction_status of ["pending", "chargeback", "refund", "unknown", "unavailable"]) {
      provider.mock.mockImplementationOnce(async () => transaction_status === "unavailable"
        ? new Response(null, { status: 503 })
        : Response.json({ order_id: "NEXCAL-" + id, currency: "IDR", gross_amount: "175000.00",
          transaction_status, status_code: "200", payment_type: "bank_transfer" }));
      assert.equal((await close()).success, false);
      assert.equal(await count(), 1);
      assert.equal((await read()).reviewedAt, null);
    }
    // Do not hold a database lock while waiting for Midtrans. A revoked owner cannot finish the write.
    provider.mock.mockImplementationOnce(async () => {
      await prisma.user.update({ where: { id: owner.id }, data: { role: "STAFF" } });
      return new Response(null, { status: 404 });
    });
    assert.equal((await close()).success, false);
    await prisma.user.update({ where: { id: owner.id }, data: { role: "OWNER" } });
    assert.equal((await read()).needsReview, true);
    const notes = [note, "Hasil pemeriksaan kedua tidak menemukan DP."];
    const decisions = await Promise.all(notes.map(reason => close(reason)));
    assert.equal(decisions.filter(d => d.success).length, 1);
    const first = decisions.find(d => d.success);
    assert.ok(first?.success);
    const saved = await read();
    assert.deepEqual([saved.outcome, saved.needsReview, saved.reviewedById, saved.reviewedByName, saved.reviewNote],
      ["NOT_FOUND", false, owner.id, owner.name, notes[decisions.indexOf(first)]]);
    assert.ok(saved.reviewedAt);
    assert.equal(first.booking.midtransRecoveryReview?.noReceiptDecision?.note, saved.reviewNote);
    assert.equal(first.booking.midtransRecoveryReview?.deadline, undefined);
    assert.ok(!JSON.stringify(first.booking).includes("private-checkout"));
    assert.equal(await count(), 0);
    assert.equal(await prisma.depositReviewRequest.count({ where: { bookingId: id } }), 0);
    assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: id } }), 0);
    const current = await prisma.booking.findUniqueOrThrow({ where: { id } });
    assert.deepEqual({ ...current, updatedAt: before.updatedAt }, before);
    assert.equal((await close("Catatan pengganti")).success, false);
    assert.deepEqual(await read(), saved);
  });
});
