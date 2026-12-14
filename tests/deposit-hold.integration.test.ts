import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";

test("an expired online reservation releases its slot and late settlement never takes it back", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  const { recordMidtransPayment, recordCashBalance, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const provider = await prisma.user.create({
    data: { name: "QA", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      serviceTypes: { create: { name: "Test", duration: 30 } } }, include: { serviceTypes: true },
  });
  const scope = { userId: provider.id };
  t.after(async () => {
    await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
    await prisma.booking.deleteMany({ where: scope });
    await prisma.user.delete({ where: { id: provider.id } });
    await prisma.$disconnect();
  });
  const startTime = new Date(Date.now() + 86400000 * 7);
  const visit = { ...scope, serviceTypeId: provider.serviceTypes[0].id, date: startTime, startTime,
    endTime: new Date(+startTime + 1800000), patientName: "QA", patientPhone: "0000000000",
    totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" };
  const old = await prisma.booking.create({ data: { ...visit, paymentDueAt: new Date(Date.now() - 60000) } });
  await assert.rejects(recordCashBalance(old.id, provider.id, 350000, "CASH"), /batas|berakhir/i);
  await expireDepositHolds(prisma, { userId: provider.id });
  const expired = await prisma.booking.findUniqueOrThrow({ where: { id: old.id } });
  assert.deepEqual([expired.status, expired.paymentStatus], ["CANCELLED", "FAILED"]);
  const replacement = await prisma.booking.create({ data: { ...visit, paymentDueAt: new Date(Date.now() + 1800000) } });
  await Promise.all([recordMidtransPayment(old.id, 175000, new Date()), recordMidtransPayment(old.id, 175000, new Date())]);
  const reviewed = await prisma.booking.findUniqueOrThrow({ where: { id: old.id }, include: { receipts: true } });
  assert.deepEqual([reviewed.status, reviewed.paymentStatus, reviewed.receipts.map(r => r.amount)], ["CANCELLED", "REVIEW", [175000]]);
  assert.equal(reviewed.midtransReviewReason, "EXPIRED_DEPOSIT");
  await recordMidtransPayment(replacement.id, 175000, new Date());
  await expireDepositHolds(prisma, scope);
  assert.equal(await prisma.booking.count({ where: { ...scope, status: "CONFIRMED" } }), 1);
  const later = { ...visit, startTime: visit.endTime, endTime: new Date(+visit.endTime + 1800000) };
  const gatewayExpired = await prisma.booking.create({ data: later }); // Older checkout with no local deadline.
  await expireDepositHolds(prisma, scope);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: gatewayExpired.id } })).status, "PENDING");
  await applyMidtransStatus(gatewayExpired.id, "EXPIRED");
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: gatewayExpired.id } })).status, "CANCELLED");
  const late = await prisma.booking.create({ data: { ...later, paymentDueAt: new Date(Date.now() - 60000) } });
  // Receipt and timed sweep can arrive in either order.
  await Promise.all([recordMidtransPayment(late.id, 175000, new Date()), expireDepositHolds(prisma, scope)]);
  const outcome = await prisma.booking.findUniqueOrThrow({ where: { id: late.id }, include: { receipts: true } });
  assert.deepEqual([outcome.status, outcome.paymentStatus, outcome.receipts.length], ["CANCELLED", "REVIEW", 1]);
  assert.equal(outcome.midtransReviewReason, "EXPIRED_DEPOSIT");
});
