import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { format } from "date-fns";
import { duringLockedChange, duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("only the clinic owner can clear a fully returned deposit on an expired hold", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { expireDepositHolds, paymentExpiredReason } = await import("../src/lib/payment/deposit-hold");
  const { recordMidtransPayment, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const { readRefundBalance, recordRefund } = await import("../src/lib/payment/refunds");
  const { closeExpiredDeposit, closeOverpayment } = await import("../src/lib/payment/overpayment");
  let actorId: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { getBookings, closeExpiredDepositAction } = await import("../src/actions/admin-bookings");

  const clinic = await prisma.organization.create({ data: { name: "Klinik simulasi", slug: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Klinik lain", slug: randomUUID() } });
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST", organizationId = clinic.id) =>
    prisma.user.create({ data: { role, organizationId, name: role, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [owner, colleague, staff, desk, outsider] = await Promise.all([
    user("OWNER"), user("OWNER"), user("STAFF"), user("RECEPTIONIST"), user("OWNER", other.id),
  ]);
  const scope = { userId: staff.id };
  const service = await prisma.serviceType.create({ data: { ...scope, name: "Konsultasi", duration: 30, price: 350000, dpPercentage: 50 } });
  t.after(async () => {
    const clinics = { in: [clinic.id, other.id] };
    try {
      await prisma.expiredDepositReview.deleteMany({ where: { booking: scope } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: scope } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.deleteMany({ where: { organizationId: clinics } });
      await prisma.organization.deleteMany({ where: { id: clinics } });
    } finally { await prisma.$disconnect(); }
  });

  const verifiedOwner = { ownerId: owner.id, organizationId: clinic.id };
  const note = "Pengembalian DP sesuai mutasi bank.";
  const read = (id: string) => prisma.booking.findUniqueOrThrow({
    where: { id }, include: { expiredDepositReview: true, receipts: { include: { refunds: { orderBy: { id: "asc" } } } } },
  });
  async function row(id: string, viewer = owner.id) {
    actorId = viewer;
    return (await getBookings()).rows.find(r => r.id === id)!;
  }
  let nextSlot = Date.now() + 7 * 86400000;
  async function late(mode: "sweep" | "inline" | "gateway" | "manual" | "full-price" = "sweep") {
    const startTime = new Date(nextSlot);
    nextSlot += 3600000;
    const { id } = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, patientName: "Pasien simulasi", patientPhone: "0000000000",
      date: startTime, startTime, endTime: new Date(+startTime + 1800000), paymentGateway: "MIDTRANS",
      totalPrice: 350000, dpAmount: mode === "full-price" ? 0 : 175000,
      paymentDueAt: mode === "gateway" ? null : new Date(Date.now() - 60000),
      ...(mode === "manual" && { status: "CANCELLED", cancelReason: "Dibatalkan petugas" }),
    } });
    if (mode === "sweep" || mode === "full-price") await expireDepositHolds(prisma, scope);
    if (mode === "gateway") await applyMidtransStatus(id, "EXPIRED");
    await recordMidtransPayment(id, mode === "full-price" ? 350000 : 175000, new Date());
    const receipt = await prisma.paymentReceipt.findUniqueOrThrow({ where: { bookingId_source: { bookingId: id, source: "MIDTRANS" } } });
    const refund = async (amount = receipt.amount) => recordRefund(owner.id, {
      requestId: randomUUID(), receiptId: receipt.id, amount, method: "BANK_TRANSFER", reason: "DP dikembalikan",
      balanceToken: (await readRefundBalance(prisma, id)).balanceToken, refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    return { id, refund };
  }

  await t.test("full return, owner access and a note are required, concurrent closures preserve one audit", async () => {
    const { id, refund } = await late();
    await applyMidtransStatus(id, "REFUND_NOTICE");
    assert.equal((await read(id)).receipts[0].refunds.length, 0);
    assert.equal((await row(id)).expiredDepositState, "REFUND");
    await assert.rejects(closeExpiredDeposit(id, owner.id, note));
    await refund(100000);
    assert.equal((await row(id)).expiredDepositState, "REFUND");
    await assert.rejects(closeExpiredDeposit(id, owner.id, note));
    await refund(75000);
    assert.equal((await row(id)).expiredDepositState, "READY");
    for (actorId of [null, staff.id, outsider.id, desk.id]) {
      assert.equal((await closeExpiredDepositAction(id, note)).success, false);
    }
    for (const invalid of ["   ", "x".repeat(501)]) await assert.rejects(closeExpiredDeposit(id, owner.id, invalid));
    await assert.rejects(closeOverpayment(id, owner.id, note));
    assert.equal((await read(id)).expiredDepositReview, null);
    const attempts = await Promise.allSettled([
      closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, colleague.id, "Bukti kedua."),
    ]);
    assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
    const closed = await read(id);
    const review = closed.expiredDepositReview!;
    const firstWon = attempts[0].status === "fulfilled";
    assert.deepEqual([closed.status, closed.paymentStatus, closed.midtransReviewReason], ["CANCELLED", "REFUNDED", null]);
    assert.deepEqual([review.reviewedById, review.note, review.amount],
      [firstWon ? owner.id : colleague.id, firstWon ? note : "Bukti kedua.", 175000]);
    assert.equal((await row(id)).expiredDepositReview?.note, review.note);
    for (const viewer of [staff, desk]) {
      const visible = await row(id, viewer.id);
      assert.equal(visible.expiredDepositReview, null);
      assert.equal(visible.expiredDepositState, null);
    }
    await closeExpiredDeposit(id, review.reviewedById!, review.note);
    await assert.rejects(closeExpiredDeposit(id, review.reviewedById!, "Mengganti catatan."));
    await applyMidtransStatus(id, "REFUND_NOTICE");
    await Promise.all([recordMidtransPayment(id, 175000, new Date()), recordMidtransPayment(id, 175000, new Date(), verifiedOwner)]);
    assert.deepEqual(await read(id), closed);
    await applyMidtransStatus(id, "REVIEW");
    await recordMidtransPayment(id, 175000, new Date(), verifiedOwner);
    const disputed = await read(id);
    assert.deepEqual([disputed.status, disputed.paymentStatus, disputed.midtransReviewReason], ["CANCELLED", "REVIEW", "GATEWAY"]);
    assert.deepEqual(disputed.expiredDepositReview, review);
    await assert.rejects(closeExpiredDeposit(id, review.reviewedById!, review.note));
  });

  await t.test("expiry at settlement and gateway expiry without a local deadline both keep the slot released", async () => {
    for (const mode of ["inline", "gateway"] as const) {
      const { id, refund } = await late(mode);
      const expired = await read(id);
      assert.ok(expired.paymentExpiredAt);
      assert.deepEqual([expired.status, expired.midtransReviewReason], ["CANCELLED", "EXPIRED_DEPOSIT"]);
      await refund();
      await closeExpiredDeposit(id, owner.id, note);
      assert.equal((await read(id)).status, "CANCELLED");
    }
  });

  for (const status of ["PAID", "REFUND_NOTICE"] as const) {
    await t.test("only a verified owner lookup can classify a historical expiry via " + status, async () => {
      const { id, refund } = await late();
      await refund();
      await prisma.booking.update({ where: { id }, data: {
        paymentExpiredAt: null, midtransReviewReason: null, cancelReason: paymentExpiredReason,
      } });
      await recordMidtransPayment(id, 175000, new Date());
      await applyMidtransStatus(id, "REFUND_NOTICE");
      assert.equal((await row(id)).expiredDepositState, "CHECK");
      await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      if (status === "PAID") await recordMidtransPayment(id, 175000, new Date(), verifiedOwner);
      else await applyMidtransStatus(id, status, verifiedOwner);
      assert.equal((await row(id)).expiredDepositState, "READY");
      await closeExpiredDeposit(id, owner.id, note);
      assert.equal((await read(id)).paymentStatus, "REFUNDED");
    });
  }

  await t.test("a verified refund notice alone never authorizes a closure or clears a dispute", async () => {
    const { id, refund } = await late();
    await applyMidtransStatus(id, "REFUND_NOTICE", verifiedOwner);
    await assert.rejects(closeExpiredDeposit(id, owner.id, note));
    await refund();
    await applyMidtransStatus(id, "REVIEW");
    await applyMidtransStatus(id, "REFUND_NOTICE", verifiedOwner);
    assert.equal((await read(id)).midtransReviewReason, "GATEWAY");
    await assert.rejects(closeExpiredDeposit(id, owner.id, note));
  });

  await t.test("unrelated cancellations, full charges, inconsistent receipts and gateway disputes stay out of this workflow", async () => {
    for (const mode of ["manual", "full-price", "active", "legacy", "extra", "REVIEW", "DENIED_OR_CANCELLED"] as const) {
      const { id, refund } = await late(mode === "manual" || mode === "full-price" ? mode : "sweep");
      await refund();
      if (mode === "active") await prisma.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
      if (mode === "legacy") await prisma.booking.update({ where: { id }, data: { legacyPaymentReview: true } });
      if (mode === "extra") await prisma.paymentReceipt.create({ data: {
        bookingId: id, source: "MANUAL", amount: 175000, receivedAt: new Date(), cashierMethod: "CASH",
      } });
      if (mode === "REVIEW" || mode === "DENIED_OR_CANCELLED") await applyMidtransStatus(id, mode);
      await recordMidtransPayment(id, mode === "full-price" ? 350000 : 175000, new Date(), verifiedOwner);
      assert.equal((await row(id)).expiredDepositState, null, mode);
      await assert.rejects(closeExpiredDeposit(id, owner.id, note), mode);
      assert.equal((await read(id)).expiredDepositReview, null);
    }
  });

  await t.test("the closing transaction rechecks access and disputes after waiting for a lock", async () => {
    const { id, refund } = await late();
    await refund();
    await assert.rejects(duringStaffDeactivation(prisma, colleague.id, () => closeExpiredDeposit(id, colleague.id, note)), /pemilik/i);
    await assert.rejects(duringLockedChange(prisma,
      tx => tx.booking.update({ where: { id }, data: { midtransReviewReason: "GATEWAY" } }),
      () => closeExpiredDeposit(id, owner.id, note)), /berubah/i);
    assert.equal((await read(id)).expiredDepositReview, null);
  });
});
