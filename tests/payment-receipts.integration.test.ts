import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

test("receipts preserve deposits, cash balances, retries and legacy review under a row lock", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { recordMidtransPayment, recordCashBalance, reconcileLegacyPayment, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const { prisma } = await import("../src/lib/prisma");
  const user = await prisma.user.create({
    data: { name: "Test", email: randomUUID()+"@example.invalid", hashedPassword: "unused", serviceTypes: { create: { name: "Test", duration: 30 } } },
    include: { serviceTypes: true },
  });
  const scope = { userId: user.id };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.delete({ where: { id: user.id } });
    } finally { await prisma.$disconnect(); }
  });
  const received = new Date("2026-11-30T16:59:00Z");
  let slot = 0;
  function booking(status: "PENDING" | "CANCELLED" | "COMPLETED" = "PENDING", legacy = false, dp = 100000) {
    const startTime = new Date(1900000000000 + slot++ * 86400000);
    return prisma.booking.create({ data: {
      ...scope, serviceTypeId: user.serviceTypes[0].id, date: startTime, startTime, endTime: new Date(+startTime + 1800000),
      totalPrice: 200000, dpAmount: dp, patientName: "Test", patientPhone: "0000000000",
      status, paymentGateway: "MIDTRANS", paymentUrl: "https://example.invalid/checkout", legacyPaymentReview: legacy, paymentStatus: legacy ? "REVIEW" : "UNPAID",
    } });
  }
  const read = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id }, include: { receipts: { orderBy: { source: "asc" } } } });

  const deposit = await booking();
  const repeated = await Promise.all([1, 2, 3].map(() => recordMidtransPayment(deposit.id, 100000, received)));
  assert.equal(repeated.filter(result => result.confirmed).length, 1);
  await applyMidtransStatus(deposit.id, "PENDING");
  await applyMidtransStatus(deposit.id, "FAILED");
  const partial = await read(deposit.id);
  assert.deepEqual([partial.status, partial.paymentStatus, partial.receipts.length, partial.receipts[0].receivedAt], ["CONFIRMED", "PARTIAL", 1, received]);
  await assert.rejects(() => recordCashBalance(deposit.id, "another-practice", 100000, "CASH"));
  await assert.rejects(() => recordCashBalance(deposit.id, user.id, 200000, "CASH"), /berubah/);
  await assert.rejects(() => recordCashBalance(deposit.id, user.id, 100000, undefined as never), /Pilih metode/);
  await Promise.all([1, 2].map(() => recordCashBalance(deposit.id, user.id, 100000, "BANK_TRANSFER")));
  await assert.rejects(() => recordCashBalance(deposit.id, user.id, 100000, "CASH"), /metode berbeda/);
  const settled = await read(deposit.id);
  assert.equal(settled.paymentStatus, "PAID");
  assert.deepEqual(settled.receipts.map(row => [row.source, row.amount, row.cashierMethod]), [["MANUAL", 100000, "BANK_TRANSFER"], ["MIDTRANS", 100000, null]]);
  await applyMidtransStatus(deposit.id, "DENIED_OR_CANCELLED");
  assert.equal((await read(deposit.id)).paymentStatus, "REVIEW");

  const cashFirst = await booking("COMPLETED");
  await recordCashBalance(cashFirst.id, user.id, 200000, "CASH");
  await recordMidtransPayment(cashFirst.id, 100000, received);
  const excess = await read(cashFirst.id);
  assert.equal(excess.paymentStatus, "REVIEW");
  assert.equal(excess.receipts.reduce((sum, row) => sum + row.amount, 0), 300000);
  assert.equal(excess.receipts.find(row => row.source === "MANUAL")?.cashierMethod, "CASH");
  await assert.rejects(() => recordCashBalance(cashFirst.id, user.id, 200000, "CASH"));

  const cancelled = await booking("CANCELLED", false, 200000);
  assert.equal((await recordMidtransPayment(cancelled.id, 200000, received)).confirmed, false);
  const late = await read(cancelled.id);
  assert.deepEqual([late.status, late.paymentStatus, late.receipts.length], ["CANCELLED", "REVIEW", 1]);
  const historic = await booking("COMPLETED", true, 200000);
  await recordMidtransPayment(historic.id, 200000, null);
  assert.equal((await read(historic.id)).receipts[0].receivedAt, null);
  await recordMidtransPayment(historic.id, 200000, received);
  assert.deepEqual((await read(historic.id)).receipts.map(r => r.receivedAt), [received]);
  for (const decision of ["CASH_SETTLED", "RECORDED_ONLY"] as const) {
    const old = await booking("COMPLETED", true);
    await recordMidtransPayment(old.id, 100000, received);
    assert.equal((await read(old.id)).paymentStatus, "REVIEW");
    await assert.rejects(() => reconcileLegacyPayment(old.id, user.id, decision, 0), /berubah/);
    await reconcileLegacyPayment(old.id, user.id, decision, 100000);
    const reconciled = await read(old.id);
    assert.equal(reconciled.legacyPaymentReview, false);
    assert.equal(reconciled.paymentUrl, null);
    assert.equal(reconciled.paymentStatus, decision === "CASH_SETTLED" ? "PAID" : "PARTIAL");
    if (decision === "CASH_SETTLED") {
      assert.deepEqual(reconciled.receipts.map(r => [r.amount, r.receivedAt]), [[100000, null], [100000, received]]);
    }
  }
});
