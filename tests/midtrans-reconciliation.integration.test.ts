import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { format } from "date-fns";

test("recover a missing Midtrans notification without racing another worker, the cashier or a webhook", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { reconcileNextMidtransPayment } = await import("../src/lib/payment/midtrans-reconciliation");
  const { recordMidtransPayment, recordCashBalance } = await import("../src/lib/payment/receipts");
  const { openBookingCheckout } = await import("../src/lib/payment/booking-checkout");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  const { closeOverpayment } = await import("../src/lib/payment/overpayment");
  const { readRefundBalance, recordRefund } = await import("../src/lib/payment/refunds");
  const key = "SB-Mid-server-" + randomUUID();
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), midtransServerKey: key, name: "Simulasi" } });
  const owner = await prisma.user.create({ data: {
    role: "OWNER", organizationId: clinic.id, name: "Owner", hashedPassword: "unused", email: randomUUID() + "@example.invalid",
  } });
  const scope = { userId: owner.id };
  t.after(async () => {
    try {
      await prisma.overpaymentReview.deleteMany({ where: { booking: scope } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: scope } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.delete({ where: { id: owner.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const service = await prisma.serviceType.create({ data: { ...scope, duration: 30, price: 350000, name: "Konsultasi" } });
  let slot = Date.now() + 7 * 86400000;
  const past = new Date(Date.now() - 60000);
  async function create(dpAmount = 175000) {
    slot += 3600000;
    const startTime = new Date(slot);
    return prisma.booking.create({ data: {
      ...scope, startTime, endTime: new Date(slot + 1800000), date: startTime, serviceTypeId: service.id,
      patientName: "Pasien simulasi", patientPhone: "0000000000", totalPrice: 350000, dpAmount,
      paymentGateway: "MIDTRANS", paymentDueAt: new Date(Date.now() + 1800000),
      paymentRefId: randomUUID(), midtransNextCheckAt: past,
    } });
  }
  const read = (id: string) => prisma.booking.findUniqueOrThrow({ where: { id }, include: { receipts: true } });
  const due = (id: string) => prisma.booking.update({ where: { id }, data: { midtransNextCheckAt: past } });
  const settlement = (id: string, amount = 175000) => Response.json({ order_id: "NEXCAL-" + id, status_code: "200",
    transaction_status: "settlement", payment_type: "bank_transfer", gross_amount: amount + ".00", currency: "IDR" });
  const http = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));

  await t.test("Snap schedules a durable lookup, only one worker claims it and a replay leaves one DP", async () => {
    const { id } = await create();
    await prisma.booking.update({ where: { id }, data: { paymentRefId: null, midtransNextCheckAt: null } });
    http.mock.mockImplementationOnce(async () => Response.json({
      token: "snap", redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/snap",
    }));
    await openBookingCheckout(id);
    const scheduled = await read(id);
    assert.ok(scheduled.midtransNextCheckAt && scheduled.midtransNextCheckAt > new Date());
    assert.equal(await reconcileNextMidtransPayment(), false);
    await due(id);
    http.mock.mockImplementationOnce(async (url: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(url, "https://api.sandbox.midtrans.com/v2/NEXCAL-" + id + "/status");
      assert.equal(new Headers(init?.headers).get("authorization"), "Basic " + Buffer.from(key + ":").toString("base64"));
      return settlement(id);
    });
    const workers = await Promise.all([reconcileNextMidtransPayment(), reconcileNextMidtransPayment()]);
    assert.equal(workers.filter(Boolean).length, 1);
    assert.equal(http.mock.callCount(), 2);
    const confirmed = await read(id);
    assert.deepEqual([confirmed.status, confirmed.paymentStatus, confirmed.midtransNextCheckAt], ["CONFIRMED", "PARTIAL", null]);
    assert.deepEqual(confirmed.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
    await recordMidtransPayment(id, 175000, new Date());
    assert.deepEqual(await read(id), confirmed);
    assert.equal(await reconcileNextMidtransPayment(), false);
  });

  await t.test("unavailable, missing, pending or inconsistent results do not create receipts or release a slot", async () => {
    const { id } = await create(350000);
    for (const result of [new Response(null, { status: 503 }), new Response(null, { status: 404 }),
      settlement("other", 350000), settlement(id), Response.json({ order_id: "NEXCAL-" + id, status_code: "201",
        currency: "IDR", gross_amount: "350000.00", transaction_status: "pending" })]) {
      await due(id);
      http.mock.mockImplementationOnce(async () => result);
      assert.equal(await reconcileNextMidtransPayment(), true);
      const pending = await read(id);
      assert.deepEqual([pending.status, pending.paymentStatus, pending.receipts], ["PENDING", "UNPAID", []]);
      assert.ok(pending.midtransNextCheckAt && pending.midtransNextCheckAt > new Date());
      assert.equal(await reconcileNextMidtransPayment(), false);
    }
    await due(id);
    http.mock.mockImplementationOnce(async () => settlement(id, 350000));
    await reconcileNextMidtransPayment();
    assert.equal((await read(id)).paymentStatus, "PAID");
  });

  await t.test("a payment found after expiry cannot reclaim the slot", async () => {
    const visit = await create();
    await prisma.booking.update({ where: { id: visit.id }, data: { paymentDueAt: past } });
    await expireDepositHolds(prisma, scope);
    const replacement = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, startTime: visit.startTime, endTime: visit.endTime, date: visit.date,
      status: "CONFIRMED", patientName: "Pengganti", patientPhone: "0000000001",
    } });
    http.mock.mockImplementationOnce(async () => settlement(visit.id));
    await reconcileNextMidtransPayment();
    const late = await read(visit.id);
    assert.deepEqual([late.status, late.midtransReviewReason, late.receipts.length], ["CANCELLED", "EXPIRED_DEPOSIT", 1]);
    assert.deepEqual(await read(replacement.id), { ...replacement, receipts: [] });
  });

  await t.test("a cashier or webhook can finish while the lookup is still in flight", async () => {
    for (const cash of [true, false]) {
      const { id } = await create();
      http.mock.mockImplementationOnce(async () => {
        if (cash) await recordCashBalance(id, owner.id, 350000, "CASH");
        else await recordMidtransPayment(id, 175000, new Date());
        return settlement(id);
      });
      await reconcileNextMidtransPayment();
      const fresh = await read(id);
      assert.deepEqual([fresh.receipts.length, fresh.midtransReviewReason], cash ? [2, "OVERPAYMENT"] : [1, null]);
      assert.equal(fresh.receipts.filter(r => r.source === "MIDTRANS").length, 1);
    }
  });

  await t.test("a full Snap payment after a full cashier payment is closable only after returning the excess", async () => {
    for (const dpAmount of [0, 350000]) {
      const { id } = await create(dpAmount);
      await recordCashBalance(id, owner.id, 350000, "CASH");
      http.mock.mockImplementationOnce(async () => settlement(id, 350000));
      await reconcileNextMidtransPayment();
      const before = await read(id);
      assert.deepEqual([before.paymentStatus, before.midtransReviewReason, before.receipts.length], ["REVIEW", "OVERPAYMENT", 2]);
      const receiptId = before.receipts.find(r => r.source === "MIDTRANS")!.id;
      const note = "Pembayaran ganda sudah dikembalikan.";
      await assert.rejects(closeOverpayment(id, owner.id, note));
      await recordRefund(owner.id, {
        requestId: randomUUID(), receiptId, amount: 350000, method: "BANK_TRANSFER", reason: note,
        balanceToken: (await readRefundBalance(prisma, id)).balanceToken, refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
      });
      await closeOverpayment(id, owner.id, note);
      const closed = await read(id);
      const review = await prisma.overpaymentReview.findUniqueOrThrow({ where: { bookingId: id } });
      assert.deepEqual([closed.paymentStatus, review.gross, review.refunded], ["PAID", BigInt(700000), 350000]);
      await recordMidtransPayment(id, 350000, new Date());
      assert.deepEqual(await read(id), closed);
    }
  });

  await t.test("a replaced checkout or newly disputed charge invalidates an in-flight lookup", async () => {
    for (const data of [{ paymentRefId: randomUUID() }, { paymentStatus: "REVIEW" as const, midtransReviewReason: "GATEWAY" as const }]) {
      const { id } = await create();
      http.mock.mockImplementationOnce(async () => {
        await prisma.booking.update({ where: { id }, data });
        return settlement(id);
      });
      await reconcileNextMidtransPayment();
      assert.equal((await read(id)).receipts.length, 0);
    }
  });

  await t.test("ignore stale, unissued, historical, refunded and disputed payments", async () => {
    const previous = http.mock.callCount();
    for (const data of [{ paymentDueAt: new Date(Date.now() - 25 * 3600000) }, { paymentRefId: null },
      { legacyPaymentReview: true }, { paymentStatus: "REFUNDED" as const }, { paymentStatus: "REVIEW" as const }]) {
      const { id } = await create();
      await prisma.booking.update({ where: { id }, data });
      await reconcileNextMidtransPayment();
      assert.equal((await read(id)).receipts.length, 0);
    }
    assert.equal(http.mock.callCount(), previous);
  });
});
