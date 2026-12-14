import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { duringStaffDeactivation } from "./fixtures/during-staff-deactivation";
import { addDays, format, set, startOfDay, subDays } from "date-fns";

test("refunds keep gross cash history, use the actual return day, and serialize retries and partial returns", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { recordRefund, readRecordedRefund, readRefundBalance } = await import("../src/lib/payment/refunds");
  const token = async (id: string) => (await readRefundBalance(prisma, id)).balanceToken;
  const { applyMidtransStatus, recordCashBalance, reconcileLegacyPayment, recordMidtransPayment } = await import("../src/lib/payment/receipts");
  const { receiptReportQuery } = await import("../src/lib/payment/receipt-report");
  const account = (name: string) => ({ name, email: randomUUID() + "@example.invalid", hashedPassword: "unused" });
  const clinic = await prisma.organization.create({ data: { name: "Refund fixture", slug: randomUUID() } });
  const owner = await prisma.user.create({ data: { ...account("Kasir simulasi"), role: "OWNER", organizationId: clinic.id } });
  const staff = await prisma.user.create({ data: { ...account("Praktisi simulasi"), organizationId: clinic.id, serviceTypes: { create: {
    name: "Konsultasi simulasi", duration: 30,
  } } }, include: { serviceTypes: true } });
  const coworker = await prisma.user.create({ data: { ...account("Staf lain"), organizationId: clinic.id } });
  const outsider = await prisma.user.create({ data: { ...account("Pemilik lain"), role: "OWNER" } });
  const scope = { userId: staff.id };
  t.after(async () => {
    try {
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: scope } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.deleteMany({ where: { id: { in: [owner.id, staff.id, coworker.id, outsider.id] } } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const receivedAt = set(subDays(startOfDay(new Date()), 2), { hours: 10, seconds: 45 });
  const returnedAt = set(addDays(receivedAt, 1), { hours: 14, seconds: 0 });
  const booking = await prisma.booking.create({ data: {
    userId: staff.id, serviceTypeId: staff.serviceTypes[0].id, status: "COMPLETED", paymentStatus: "PAID",
    patientName: "Pasien simulasi", patientPhone: "0000000000", totalPrice: 350000, dpAmount: 175000,
    paymentGateway: "MIDTRANS", date: receivedAt, startTime: receivedAt, endTime: new Date(+receivedAt + 1800000),
    receipts: { create: [
      { source: "MIDTRANS", amount: 175000, receivedAt }, { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt },
    ] },
  }, include: { receipts: true } });
  const online = booking.receipts.find(r => r.source === "MIDTRANS")!;
  const cash = booking.receipts.find(r => r.source === "MANUAL")!;
  const minute = (day: Date) => format(day, "yyyy-MM-dd'T'HH:mm");
  const request = {
    balanceToken: await token(booking.id),
    requestId: randomUUID(), receiptId: online.id, amount: 175000, method: "CASH" as const, reason: " Pengembalian DP ", refundedAt: minute(returnedAt),
  };
  for (const id of [outsider.id, coworker.id, "missing-user"]) {
    await assert.rejects(() => recordRefund(id, request), /tidak ditemukan/);
  }
  for (const amount of [0, -1, 0.5, NaN, 2147483648]) {
    await assert.rejects(() => recordRefund(owner.id, { ...request, amount }), /nominal/i);
  }
  for (const invalid of [undefined, null, "", "CARD"]) {
    // Simulate a stale or malformed action request received at runtime.
    await assert.rejects(() => recordRefund(owner.id, { ...request, method: invalid as typeof request.method }), /cara pengembalian/i);
  }
  await assert.rejects(() => recordRefund(owner.id, { ...request, reason: " " }), /alasan/i);
  await assert.rejects(() => recordRefund(owner.id, { ...request, refundedAt: "2026-02-31T09:00" }), /valid/);
  await assert.rejects(() => recordRefund(owner.id, { ...request, refundedAt: minute(addDays(new Date(), 2)) }), /masa depan/);
  await assert.rejects(() => recordRefund(owner.id, { ...request, refundedAt: minute(subDays(receivedAt, 1)) }), /lebih awal/);
  assert.deepEqual(await Promise.all([1, 2, 3].map(() => recordRefund(owner.id, request))), Array(3).fill(request.requestId));
  const lookup = { bookingId: booking.id, requestId: request.requestId };
  assert.deepEqual(await readRecordedRefund(owner.id, lookup), { state: "recorded", period: format(returnedAt, "yyyy-MM-dd") });
  assert.deepEqual(await readRecordedRefund(owner.id, { ...lookup, requestId: randomUUID() }), { state: "missing" });
  assert.deepEqual(await readRecordedRefund(owner.id, { ...lookup, bookingId: "missing-booking" }), { state: "unavailable" });
  assert.deepEqual(await readRecordedRefund(owner.id, { ...lookup, requestId: "invalid" }), { state: "unavailable" });
  assert.deepEqual(await readRecordedRefund(staff.id, lookup), { state: "missing" });
  assert.deepEqual(await readRecordedRefund(coworker.id, lookup), { state: "unavailable" });
  assert.deepEqual(await readRecordedRefund(outsider.id, lookup), { state: "unavailable" });
  await assert.rejects(() => recordRefund(owner.id, { ...request, method: "BANK_TRANSFER" }), /sudah dipakai/);
  await assert.rejects(() => recordRefund(owner.id, { ...request, amount: 1000 }), /sudah dipakai/);
  await assert.rejects(() => recordRefund(owner.id, { ...request, receiptId: cash.id }), /sudah dipakai/);
  await assert.rejects(() => recordRefund(owner.id, { ...request, requestId: randomUUID() }), /Saldo reservasi berubah/);
  await assert.rejects(async () => recordRefund(owner.id, { ...request, balanceToken: await token(booking.id), requestId: randomUUID() }), /melebihi/);

  await Promise.all([1, 2].map(() => recordMidtransPayment(booking.id, 175000, receivedAt)));
  await recordCashBalance(booking.id, owner.id, 175000, "CASH");
  await assert.rejects(() => recordCashBalance(booking.id, owner.id, 10000, "CASH"), /berubah/);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).paymentStatus, "PAID");
  const dayAmounts = async (day: Date) => {
    const query = receiptReportQuery(format(day, "yyyy-MM-dd"), booking.id, {
      currentUserId: staff.id, organizationId: clinic.id, role: "STAFF", userFilter: scope,
    });
    const receipts = await prisma.paymentReceipt.aggregate({ where: query.where, _sum: { amount: true } });
    const refunds = await prisma.paymentRefund.aggregate({ where: query.refundWhere, _sum: { amount: true } });
    return [receipts._sum.amount ?? 0, refunds._sum.amount ?? 0];
  };
  assert.deepEqual(await dayAmounts(receivedAt), [350000, 0]);
  assert.deepEqual(await dayAmounts(returnedAt), [0, 175000]);
  const refund = await prisma.paymentRefund.findUniqueOrThrow({ where: { id: request.requestId } });
  assert.equal(refund.recordedById, owner.id);
  assert.equal(refund.recordedByName, owner.name);
  assert.equal(refund.reason, "Pengembalian DP");
  assert.equal(refund.method, "CASH");
  assert.deepEqual(refund.refundedAt, returnedAt);
  assert.ok(refund.recordedAt > refund.refundedAt);

  // Verified provider refund notifications flag the booking for manual review; they never dispense or record cash.
  await Promise.all([1, 2].map(() => applyMidtransStatus(booking.id, "REVIEW")));
  await recordMidtransPayment(booking.id, 175000, receivedAt);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).paymentStatus, "REVIEW");
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: booking.id } }), 2);
  assert.equal(await prisma.paymentRefund.count({ where: { receipt: { bookingId: booking.id } } }), 1);

  const partial = { ...request, balanceToken: await token(booking.id), receiptId: cash.id, amount: 100000, method: "BANK_TRANSFER" as const, refundedAt: minute(receivedAt) };
  const race = await Promise.allSettled([1, 2].map(() => recordRefund(staff.id, { ...partial, requestId: randomUUID() })));
  assert.equal(race.filter(row => row.status === "fulfilled").length, 1);
  assert.match(String(race.find(row => row.status === "rejected")?.reason), /Saldo reservasi berubah/);
  const second = randomUUID();
  const balanceToken = await token(booking.id);
  const competing = await Promise.allSettled((["BANK_TRANSFER", "PAYMENT_GATEWAY"] as const).map(method =>
    recordRefund(staff.id, { ...partial, balanceToken, amount: 75000, requestId: second, method })));
  const winner = competing.findIndex(result => result.status === "fulfilled");
  assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
  assert.match(String(competing.find(result => result.status === "rejected")?.reason), /sudah dipakai/);
  assert.equal((await prisma.paymentRefund.findUniqueOrThrow({ where: { id: second } })).method,
    ["BANK_TRANSFER", "PAYMENT_GATEWAY"][winner]);
  assert.deepEqual((await prisma.paymentRefund.findUniqueOrThrow({ where: { id: second } })).refundedAt, receivedAt);
  assert.deepEqual(await readRecordedRefund(staff.id, { ...lookup, requestId: second }), { state: "recorded", period: format(receivedAt, "yyyy-MM-dd") });
  assert.deepEqual(await readRecordedRefund(owner.id, { ...lookup, requestId: second }), { state: "missing" });
  assert.equal((await prisma.paymentRefund.aggregate({ where: { receiptId: cash.id }, _sum: { amount: true } }))._sum.amount, 175000);

  const legacyBooking = await prisma.booking.create({ data: {
    userId: staff.id, serviceTypeId: staff.serviceTypes[0].id, status: "COMPLETED", paymentStatus: "PAID",
    patientName: "Reservasi lama", patientPhone: "0000000000", totalPrice: 50000,
    date: receivedAt, startTime: receivedAt, endTime: new Date(+receivedAt + 1800000),
    receipts: { create: { source: "LEGACY", amount: 50000, receivedAt: null } },
  }, include: { receipts: true } });
  const legacyRequest = { ...request, balanceToken: await token(legacyBooking.id), method: "PAYMENT_GATEWAY" as const, requestId: randomUUID(), receiptId: legacyBooking.receipts[0].id, amount: 25000 };
  const legacyReview = await prisma.booking.create({ data: {
    userId: staff.id, serviceTypeId: staff.serviceTypes[0].id, status: "COMPLETED", paymentStatus: "REVIEW",
    legacyPaymentReview: true, patientName: "Simulasi", patientPhone: "000", totalPrice: 350000, dpAmount: 175000,
    date: receivedAt, startTime: receivedAt, endTime: new Date(+receivedAt + 1800000),
    receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt } },
  } });
  // A cashier request already in flight must observe the deactivation when its lock is released.
  await assert.rejects(() => duringStaffDeactivation(prisma, staff.id,
    () => reconcileLegacyPayment(legacyReview.id, staff.id, "RECORDED_ONLY", 175000)), /tidak ditemukan/);
  assert.deepEqual(await readRecordedRefund(staff.id, { ...lookup, requestId: second }), { state: "unavailable" });
  await assert.rejects(() => recordRefund(staff.id, legacyRequest), /tidak ditemukan/);
  await assert.rejects(() => reconcileLegacyPayment(legacyReview.id, staff.id, "RECORDED_ONLY", 175000), /tidak ditemukan/);
  await reconcileLegacyPayment(legacyReview.id, owner.id, "RECORDED_ONLY", 175000);
  await assert.rejects(() => recordCashBalance(legacyReview.id, staff.id, 175000, "CASH"), /tidak ditemukan/);
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: legacyReview.id } }), 1);
  await recordCashBalance(legacyReview.id, owner.id, 175000, "CASH");
  await recordRefund(owner.id, { ...legacyRequest, requestId: randomUUID(), amount: 12500 });
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: legacyReview.id } })).paymentStatus, "PAID");
  assert.deepEqual(await prisma.paymentReceipt.aggregate({ where: { bookingId: legacyReview.id }, _count: true, _sum: { amount: true } }),
    { _count: 2, _sum: { amount: 350000 } });
  await prisma.user.update({ where: { id: staff.id }, data: { deactivatedAt: null } });
  assert.deepEqual(await readRecordedRefund(owner.id, { ...lookup, bookingId: legacyBooking.id }), { state: "missing" });
  await prisma.user.update({ where: { id: owner.id }, data: { role: "STAFF" } });
  assert.deepEqual(await readRecordedRefund(owner.id, lookup), { state: "unavailable" });
  await assert.rejects(() => recordRefund(owner.id, legacyRequest), /tidak ditemukan/);
  await assert.rejects(recordRefund(staff.id, legacyRequest), /Saldo reservasi berubah/);
  await recordRefund(staff.id, { ...legacyRequest, balanceToken: await token(legacyBooking.id) });
  assert.deepEqual((await prisma.paymentRefund.findUniqueOrThrow({ where: { id: legacyRequest.requestId } })).refundedAt, returnedAt);
  await prisma.user.delete({ where: { id: owner.id } });
  const archived = await prisma.paymentRefund.findUniqueOrThrow({ where: { id: refund.id } });
  assert.equal(archived.method, "CASH");
  assert.equal(archived.recordedById, null);
  assert.equal(archived.recordedByName, owner.name);
});
