import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import { format } from "date-fns";
import test from "node:test";
import { duringLockedChange, duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("an owner can close only the settled excess on their clinic's booking", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { recordCashBalance, recordMidtransPayment, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const { recordRefund } = await import("../src/lib/payment/refunds");
  const { closeOverpayment } = await import("../src/lib/payment/overpayment");
  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { getBookings, closeOverpaymentAction } = await import("../src/actions/admin-bookings");
  const { getReceiptReport } = await import("../src/actions/analytics");
  const clinic = await prisma.organization.create({ data: { name: "Klinik simulasi", slug: randomUUID() } });
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST", organizationId: string | null = clinic.id) =>
    prisma.user.create({ data: { role, name: role, organizationId, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [owner, colleague, provider, desk, outsider] = await Promise.all([
    user("OWNER"), user("OWNER"), user("STAFF"), user("RECEPTIONIST"), user("OWNER", null),
  ]);
  const service = await prisma.serviceType.create({ data: { name: "Kunjungan", duration: 30, userId: provider.id } });
  const scope = { userId: provider.id };
  t.after(async () => {
    try {
      await prisma.overpaymentReview.deleteMany({ where: { booking: scope } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: scope } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.deleteMany({ where: { id: { in: [owner.id, colleague.id, provider.id, desk.id, outsider.id] } } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });

  const now = new Date();
  const note = "Bukti pengembalian sesuai.";
  async function lateDeposit() {
    const booking = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, date: now, startTime: now, endTime: new Date(+now + 1800000),
      patientName: "Pasien simulasi", patientPhone: "0000000000", status: "COMPLETED",
      paymentGateway: "MIDTRANS", totalPrice: 350000, dpAmount: 175000,
    } });
    await recordCashBalance(booking.id, owner.id, 350000, "CASH");
    await recordMidtransPayment(booking.id, 175000, now);
    const receipts = await prisma.paymentReceipt.findMany({ where: { bookingId: booking.id }, orderBy: { source: "asc" } });
    assert.deepEqual(receipts.map(row => [row.source, row.amount]), [["MANUAL", 350000], ["MIDTRANS", 175000]]);
    const refund = async (amount: number) => recordRefund(owner.id, {
      balanceToken: (await report(booking.id)).balanceToken,
      receiptId: receipts[1].id, requestId: randomUUID(), amount, method: "BANK_TRANSFER",
      reason: "Kelebihan bayar", refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    return { id: booking.id, receipts, refund };
  }
  const read = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id }, include: { overpaymentReview: true } });

  async function report(id: string) {
    actorId = owner.id;
    return (await getReceiptReport("", id)).selectedBooking!;
  }

  for (const otherReceipt of [false, true]) {
    await t.test("two open forms record one excess return on " + (otherReceipt ? "different receipts" : "one cashier receipt"), async () => {
      const { id, receipts } = await lateDeposit();
      const { balanceToken } = await report(id);
      const requests = [0, otherReceipt ? 1 : 0].map(index => ({
        receiptId: receipts[index].id, balanceToken, requestId: randomUUID(), amount: 175000, method: "BANK_TRANSFER" as const,
        reason: "Kelebihan bayar", refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
      }));
      const actors = [owner.id, provider.id];
      const results = await Promise.allSettled(requests.map((request, i) => recordRefund(actors[i], request)));
      assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
      const winner = results.findIndex(result => result.status === "fulfilled");
      assert.match(String(results.find(result => result.status === "rejected")?.reason), /Saldo reservasi berubah/);
      const after = await report(id);
      assert.equal(after.receipts.reduce((net, row) => net + row.amount - row.refunded, 0), 350000);
      assert.equal(after.excess, 0);
      const stale = { ...requests[0], requestId: randomUUID(), balanceToken: after.balanceToken, separateRefund: true };
      await closeOverpayment(id, owner.id, note);
      await assert.rejects(recordRefund(owner.id, stale), /Saldo reservasi berubah/);
      await assert.rejects(recordRefund(owner.id, requests[1 - winner]), /Saldo reservasi berubah/);
      assert.equal(await recordRefund(actors[winner], requests[winner]), requests[winner].requestId);
      const closed = await read(id);
      await Promise.all([1, 2, 3].map(() => recordMidtransPayment(id, 175000, now)));
      assert.deepEqual(await read(id), closed);
      assert.equal(closed.paymentStatus, "PAID");
      assert.deepEqual(await prisma.paymentReceipt.findMany({ where: { bookingId: id }, orderBy: { source: "asc" } }), receipts);
      assert.equal(await prisma.paymentRefund.count({ where: { receipt: { bookingId: id } } }), 1);
    });
  }

  await t.test("a fresh form distinguishes an intentional additional return from a duplicate excess return", async () => {
    const { id, receipts, refund } = await lateDeposit();
    const request = { requestId: randomUUID(), receiptId: receipts[0].id, amount: 175000, method: "CASH" as const,
      refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"), reason: "Pengembalian layanan" };
    await refund(100000);
    const partial = await report(id);
    assert.equal(partial.excess, 75000);
    await assert.rejects(recordRefund(owner.id, { ...request, balanceToken: partial.balanceToken }), /bukti pengembalian/i);
    await refund(75000);
    await closeOverpayment(id, owner.id, note);
    const fresh = { ...request, balanceToken: (await report(id)).balanceToken };
    await assert.rejects(recordRefund(owner.id, fresh), /bukti pengembalian/i);
    await assert.rejects(recordRefund(owner.id, { ...fresh, balanceToken: "" }), /Saldo reservasi berubah/);
    await recordRefund(owner.id, { ...fresh, separateRefund: true });
    assert.equal(await prisma.paymentRefund.count({ where: { receipt: { bookingId: id } } }), 3);
  });

  await t.test("partial refunds, wrong actors and an empty note cannot clear the queue", async () => {
    const { id, refund, receipts } = await lateDeposit();
    await assert.rejects(closeOverpayment(id, owner.id, note));
    await refund(100000);
    await assert.rejects(closeOverpayment(id, owner.id, note));
    await refund(75000);
    for (actorId of [null, provider.id, outsider.id, desk.id]) {
      assert.equal((await closeOverpaymentAction(id, note)).success, false);
    }
    for (const invalid of ["   ", "x".repeat(501)]) await assert.rejects(closeOverpayment(id, owner.id, invalid));
    assert.equal((await read(id)).paymentStatus, "REVIEW");
    assert.equal((await read(id)).overpaymentReview, null);
    const attempts = await Promise.allSettled([closeOverpayment(id, owner.id, note), closeOverpayment(id, colleague.id, "Tinjauan lain")]);
    assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
    const closed = await read(id);
    const review = closed.overpaymentReview!;
    assert.equal(closed.paymentStatus, "PAID");
    assert.equal(closed.status, "COMPLETED");
    assert.deepEqual([review.gross, review.refunded], [BigInt(525000), 175000]);
    assert.equal(review.reviewedById, attempts[0].status === "fulfilled" ? owner.id : colleague.id);
    for (actorId of [provider.id, desk.id, owner.id]) {
      const { rows } = await getBookings();
      const row = rows.find(row => row.id === id)!;
      assert.equal(row.overpaymentReview?.note, actorId === owner.id ? review.note : undefined);
      assert.equal(row.canCloseOverpayment, false);
    }
    await closeOverpayment(id, review.reviewedById!, review.note);
    await Promise.all([1, 2, 3].map(() => recordMidtransPayment(id, 175000, now)));
    assert.deepEqual(await read(id), closed);
    assert.deepEqual(await prisma.paymentReceipt.findMany({ where: { bookingId: id }, orderBy: { source: "asc" } }), receipts);
    await applyMidtransStatus(id, "REVIEW");
    assert.equal((await read(id)).paymentStatus, "REVIEW");
    await assert.rejects(closeOverpayment(id, review.reviewedById!, review.note));
    assert.deepEqual((await read(id)).overpaymentReview, review);
  });

  await t.test("a new dispute or cancellation must still reach an owner", async () => {
    for (const event of ["DENIED_OR_CANCELLED", "REVIEW", "CANCELLED"] as const) {
      const { id, refund } = await lateDeposit();
      await refund(175000);
      if (event === "CANCELLED") await prisma.booking.update({ where: { id }, data: { status: "CANCELLED" } });
      else await applyMidtransStatus(id, event);
      await recordMidtransPayment(id, 175000, now, { ownerId: owner.id, organizationId: clinic.id });
      await assert.rejects(closeOverpayment(id, owner.id, note));
      assert.equal((await read(id)).paymentStatus, "REVIEW");
      assert.equal((await read(id)).overpaymentReview, null);
    }
  });

  await t.test("an older review needs a verified owner lookup before closure", async () => {
    const { id, refund } = await lateDeposit();
    await refund(175000);
    await prisma.booking.update({ where: { id }, data: { midtransReviewReason: null } });
    await recordMidtransPayment(id, 175000, now);
    await assert.rejects(closeOverpayment(id, owner.id, note));
    await recordMidtransPayment(id, 175000, now, { ownerId: owner.id, organizationId: clinic.id });
    await closeOverpayment(id, owner.id, note);
    assert.equal((await read(id)).paymentStatus, "PAID");
  });

  await t.test("recheck owner and refunds after waiting for concurrent writes", async () => {
    const { id, refund, receipts } = await lateDeposit();
    await refund(175000);
    await assert.rejects(duringStaffDeactivation(prisma, colleague.id, () => closeOverpayment(id, colleague.id, note)), /pemilik/);
    await assert.rejects(duringLockedChange(prisma, async tx => {
      await tx.$queryRaw`SELECT id FROM payment_receipts WHERE id = ${receipts[0].id} FOR UPDATE`;
      await tx.paymentRefund.create({ data: { id: randomUUID(), receiptId: receipts[0].id, amount: 5000,
        method: "CASH", refundedAt: new Date(), reason: "Koreksi kas", recordedById: owner.id, recordedByName: owner.name } });
    }, () => closeOverpayment(id, owner.id, note)), /berubah/);
    assert.equal((await read(id)).paymentStatus, "REVIEW");
    assert.equal((await read(id)).overpaymentReview, null);
  });
});
