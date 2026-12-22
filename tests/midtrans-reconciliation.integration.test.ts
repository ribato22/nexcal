import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { format } from "date-fns";

test("recover a missing Midtrans notification without racing another worker, the cashier or a webhook", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { reconcileNextMidtransPayment } = await import("../src/lib/payment/midtrans-reconciliation");
  const { recordMidtransPayment, recordCashBalance, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const { openBookingCheckout } = await import("../src/lib/payment/booking-checkout");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  const { closeExpiredDeposit, closeOverpayment } = await import("../src/lib/payment/overpayment");
  const { readRefundBalance, recordRefund } = await import("../src/lib/payment/refunds");
  const key = "SB-Mid-server-" + randomUUID();
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), midtransServerKey: key, name: "Simulasi" } });
  const owner = await prisma.user.create({ data: {
    role: "OWNER", organizationId: clinic.id, name: "Owner", hashedPassword: "unused", email: randomUUID() + "@example.invalid",
  } });
  const scope = { userId: owner.id };
  t.after(async () => {
    try {
      await prisma.cashierCancellationReview.deleteMany({ where: { booking: scope } });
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

  async function cancelledCashier(settled: boolean, dpAmount = 175000) {
    const { id } = await create(dpAmount);
    await recordCashBalance(id, owner.id, 350000, "CASH");
    await prisma.booking.update({ where: { id }, data: {
      status: "CANCELLED", patientCancelledAt: new Date(), cancelReason: "Dibatalkan oleh pasien melalui portal",
      paymentStatus: "REVIEW", midtransReviewReason: "PATIENT_CANCELLED",
    } });
    if (settled) {
      await recordRefund(owner.id, {
        requestId: randomUUID(), receiptId: (await read(id)).receipts[0].id, amount: 350000, method: "CASH",
        reason: "Pembatalan pasien", balanceToken: (await readRefundBalance(prisma, id)).balanceToken,
        refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
      });
      await closeExpiredDeposit(id, owner.id, "Kasir sudah mengembalikan dana", 350000);
    }
    return id;
  }

  await t.test("a gateway refund notice before the first DP cannot be mistaken for a cashier refund replay", async () => {
    for (const settled of [false, true]) {
      const id = await cancelledCashier(settled);
      await applyMidtransStatus(id, "REFUND_NOTICE");
      const current = await read(id);
      assert.deepEqual([current.paymentStatus, current.midtransReviewReason, current.receipts.length], ["REVIEW", "GATEWAY", 1]);
      await reconcileNextMidtransPayment();
    }
  });

  await t.test("automatic checks recover partial and full payments after cancellation and full cashier payment", async () => {
    for (const dpAmount of [175000, 350000, 0]) for (const settled of [false, true]) {
      const id = await cancelledCashier(settled, dpAmount);
      const charge = dpAmount || 350000;
      http.mock.mockImplementationOnce(async () => settlement(id, charge));
      await reconcileNextMidtransPayment();
      const recovered = await read(id);
      assert.deepEqual([recovered.status, recovered.paymentStatus, recovered.midtransReviewReason, recovered.receipts.length],
        ["CANCELLED", "REVIEW", "PATIENT_CANCELLED", 2]);
      await recordMidtransPayment(id, charge, new Date());
      assert.deepEqual(await read(id), recovered);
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

  async function missedCheckout() {
    const { id } = await create();
    const offline = Date.now() - 30 * 3600000;
    return prisma.booking.update({ where: { id }, data: {
      paymentDueAt: new Date(offline + 1800000), midtransNextCheckAt: new Date(offline + 120000),
    } });
  }
  const history = (bookingId: string) => prisma.midtransRecoveryCheck.findMany({
    where: { bookingId }, orderBy: { attempt: "asc" },
  });

  const { closeMidtransRecovery, closeUnpaidDeposit } = await import("../src/lib/payment/overpayment");
  const deskRequest = (bookingId: string) => prisma.depositReviewRequest.create({ data: {
    bookingId, organizationId: clinic.id, requestedByName: "Resepsionis",
  } });

  await t.test("three missed DP checks after returning the cashier payment need a separate owner decision", async () => {
    for (const dpAmount of [175000, 350000, 0]) for (const found of [false, true]) {
      const id = await cancelledCashier(true, dpAmount);
      const charge = dpAmount || 350000;
      if (found && charge < 350000) await deskRequest(id);
      const paymentDueAt = new Date(Date.now() - 30 * 3600000);
      await prisma.booking.update({ where: { id }, data: {
        paymentDueAt, midtransNextCheckAt: new Date(+paymentDueAt - 60000),
      } });
      for (const attempt of [1, 2, 3]) {
        if (attempt > 1) await due(id);
        http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
        assert.equal(await reconcileNextMidtransPayment(), true);
      }
      assert.equal((await history(id))[2].needsReview, true);
      http.mock.mockImplementationOnce(async () => found ? settlement(id, charge) : new Response(null, { status: 404 }));
      const closing = closeMidtransRecovery(id, owner.id, "Mutasi diperiksa", paymentDueAt.toISOString());
      if (found) await assert.rejects(closing, charge === 350000 ? /Pembayaran Midtrans tercatat/ : /DP tercatat/);
      else await closing;
      const last = (await history(id))[2];
      assert.deepEqual([last.needsReview, last.reviewNote], [false, found ? null : "Mutasi diperiksa"]);
      const before = await read(id);
      assert.equal(before.paymentStatus, found ? "REVIEW" : "REFUNDED");
      await recordMidtransPayment(id, charge, new Date());
      const after = await read(id);
      assert.deepEqual([after.status, after.midtransReviewReason, after.receipts.length], ["CANCELLED", "PATIENT_CANCELLED", 2]);
    }
  });

  await t.test("only a matching desk decision resolves an inconclusive third attempt, including a crash", async () => {
    for (const outcome of ["NOT_FOUND", "INTERRUPTED", "UNAVAILABLE", "PENDING", "new window", "PAID"]) {
      const visit = await missedCheckout();
      const { id } = visit;
      await deskRequest(id);
      await expireDepositHolds(prisma, scope);
      for (const attempt of [1, 2]) {
        if (attempt === 2) await due(id);
        http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
        assert.ok(await reconcileNextMidtransPayment());
      }
      http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
      await closeUnpaidDeposit(id, owner.id, "Mutasi diperiksa", visit.paymentDueAt!.toISOString());
      const decision = await prisma.depositRequestDecision.findFirstOrThrow({ where: { bookingId: id } });
      await due(id);
      if (outcome === "INTERRUPTED") {
        await prisma.midtransRecoveryCheck.create({ data: { bookingId: id, attempt: 3, scheduledFor: past } });
      } else {
        if (outcome === "new window") await prisma.booking.update({ where: { id },
          data: { paymentDueAt: new Date(+visit.paymentDueAt! + 60000) } });
        http.mock.mockImplementationOnce(async () => {
          if (outcome === "PENDING") return Response.json({ order_id: "NEXCAL-" + id, status_code: "201",
            transaction_status: "pending", payment_type: "bank_transfer", gross_amount: "175000.00", currency: "IDR" });
          if (outcome === "PAID") return settlement(id);
          return new Response(null, { status: outcome === "UNAVAILABLE" ? 503 : 404 });
        });
      }
      assert.ok(await reconcileNextMidtransPayment());
      const last = (await history(id))[2];
      assert.deepEqual([last.outcome, last.needsReview], [outcome === "new window" ? "NOT_FOUND" : outcome,
        ["PENDING", "new window"].includes(outcome)]);
      assert.deepEqual(await prisma.depositRequestDecision.findMany({ where: { bookingId: id } }), [decision]);
      assert.equal((await read(id)).midtransNextCheckAt, null);
      assert.deepEqual((await read(id)).receipts.map(r => r.amount), outcome === "PAID" ? [175000] : []);
    }
  });

  await t.test("an owner can finish while the third check is waiting for Midtrans", async () => {
    const { id, paymentDueAt } = await missedCheckout();
    await deskRequest(id);
    await expireDepositHolds(prisma, scope);
    await prisma.midtransRecoveryCheck.createMany({ data: [1, 2].map(attempt => ({
      bookingId: id, attempt, scheduledFor: past, finishedAt: past, outcome: "NOT_FOUND",
    })) });
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<Response>();
    http.mock.mockImplementationOnce(async () => {
      started.resolve();
      return response.promise;
    });
    const worker = reconcileNextMidtransPayment();
    try {
      await Promise.race([started.promise, worker.then(() => assert.fail("worker skipped the third lookup"))]);
      http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
      await closeUnpaidDeposit(id, owner.id, "Tidak ditemukan di mutasi.", paymentDueAt!.toISOString());
    } finally {
      response.resolve(new Response(null, { status: 404 }));
      await worker;
    }
    const last = (await history(id))[2];
    assert.deepEqual([last.outcome, last.needsReview], ["NOT_FOUND", false]);
    assert.equal(await prisma.depositRequestDecision.count({ where: { bookingId: id } }), 1);
  });

  await t.test("a previous pending response cannot be dismissed as three missing orders", async () => {
    const { id, paymentDueAt } = await missedCheckout();
    await deskRequest(id);
    await expireDepositHolds(prisma, scope);
    await prisma.booking.update({ where: { id }, data: { midtransNextCheckAt: null } });
    await prisma.midtransRecoveryCheck.createMany({ data: [1, 2, 3].map(attempt => ({
      bookingId: id, attempt, scheduledFor: past, finishedAt: past,
      outcome: attempt === 1 ? "PENDING" : "NOT_FOUND", needsReview: attempt === 3,
    })) });
    http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
    await assert.rejects(closeUnpaidDeposit(id, owner.id, "Mutasi diperiksa", paymentDueAt!.toISOString()), /tetap terbuka/);
    assert.equal((await history(id))[2].needsReview, true);
    assert.equal(await prisma.depositRequestDecision.count({ where: { bookingId: id } }), 0);
  });

  for (const desk of [false, true]) await t.test(
    `a ${desk ? "desk" : "recovery"} decision cannot hide a late DP before, during or after closure`, async () => {
    const { ownerPaymentReviewFilter } = await import("../src/lib/payment/deposit-hold");
    for (const when of ["during", "after", "fresh lookup", "other tab"]) {
      const visit = await missedCheckout();
      const { id } = visit;
      if (desk) await deskRequest(id);
      await expireDepositHolds(prisma, scope);
      const replacement = await prisma.booking.create({ data: {
        ...scope, serviceTypeId: service.id, startTime: visit.startTime, endTime: visit.endTime, date: visit.date,
        status: "CONFIRMED", patientName: "Pasien berikut", patientPhone: "0000000001",
      } });
      for (let attempt = 1; attempt <= 3; attempt++) {
        if (attempt > 1) await due(id);
        http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
        assert.equal(await reconcileNextMidtransPayment(), true);
      }
      assert.equal((await history(id))[2].needsReview, true);
      const close = () => (desk ? closeUnpaidDeposit : closeMidtransRecovery)(id, owner.id, "Tidak ditemukan di mutasi.", visit.paymentDueAt!.toISOString());
      const pay = () => recordMidtransPayment(id, 175000, new Date());
      const requested = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      http.mock.mockImplementationOnce(async () => {
        requested.resolve();
        return response.promise;
      });
      const closing = close();
      await Promise.race([requested.promise, closing.then(() => assert.fail("closed without checking Midtrans"))]);
      if (when === "during") await pay();
      if (when === "other tab") {
        // The other tab finishes before the in-flight settlement. No webhook follows.
        http.mock.mockImplementationOnce(async () => new Response(null, { status: 404 }));
        await close();
        assert.equal((await read(id)).receipts.length, 0);
      }
      response.resolve(["fresh lookup", "other tab"].includes(when) ? settlement(id) : new Response(null, { status: 404 }));
      if (when === "after") {
        await closing;
        assert.equal((await read(id)).receipts.length, 0);
        assert.equal(await prisma.booking.count({ where: { id, ...ownerPaymentReviewFilter } }), 0);
        await pay();
      } else {
        await assert.rejects(closing, /berubah|tercatat/);
        assert.equal((await read(id)).receipts.length, 1);
      }
      const decisions = await history(id);
      const expected = ["after", "other tab"].includes(when) ? 1 : 0;
      assert.equal(decisions.filter(row => row.reviewedAt).length, desk ? 0 : expected);
      assert.equal(await prisma.depositRequestDecision.count({ where: { bookingId: id } }), desk ? expected : 0);
      assert.deepEqual(decisions.map(row => row.outcome), ["NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);
      await Promise.all([pay(), pay(), pay()]);
      await assert.rejects(close());
      assert.deepEqual(await history(id), decisions);
      const late = await read(id);
      assert.deepEqual([late.status, late.paymentStatus, late.midtransReviewReason], ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT"]);
      assert.deepEqual(late.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
      assert.equal(await prisma.booking.count({ where: { id, ...ownerPaymentReviewFilter } }), 1);
      assert.deepEqual(await prisma.booking.findUnique({ where: { id: replacement.id } }), replacement);
    }
  });

  await t.test("30 hours offline: catch up once and never replace the next patient even after webhook replays", async () => {
    const visit = await missedCheckout();
    await expireDepositHolds(prisma, scope);
    const replacement = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, startTime: visit.startTime, endTime: visit.endTime, date: visit.date,
      status: "CONFIRMED", patientName: "Pasien berikut", patientPhone: "0000000001",
    } });
    const calls = http.mock.callCount();
    http.mock.mockImplementationOnce(async () => settlement(visit.id));
    const workers = await Promise.all([reconcileNextMidtransPayment(), reconcileNextMidtransPayment()]);
    assert.equal(workers.filter(Boolean).length, 1);
    assert.equal(http.mock.callCount(), calls + 1);
    const late = await read(visit.id);
    assert.deepEqual([late.status, late.paymentStatus, late.midtransReviewReason, late.midtransNextCheckAt],
      ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT", null]);
    assert.deepEqual(late.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
    await Promise.all([recordMidtransPayment(visit.id, 175000, new Date()), recordMidtransPayment(visit.id, 175000, new Date())]);
    assert.deepEqual(await read(visit.id), late);
    assert.deepEqual(await read(replacement.id), { ...replacement, receipts: [] });
    const checks = await history(visit.id);
    assert.deepEqual(checks.map(c => [c.outcome, c.needsReview, c.scheduledFor]), [["PAID", false, visit.midtransNextCheckAt]]);
    assert.equal(await reconcileNextMidtransPayment(), false);
  });

  await t.test("a missed check can expire a hold itself, or flag a cashier overpayment without reopening the slot", async () => {
    for (const cash of [false, true]) {
      const visit = await create();
      if (cash) await recordCashBalance(visit.id, owner.id, 350000, "CASH");
      await prisma.booking.update({ where: { id: visit.id }, data: {
        paymentDueAt: new Date(Date.now() - 30 * 3600000), midtransNextCheckAt: new Date(Date.now() - 8 * 3600000),
      } });
      http.mock.mockImplementationOnce(async () => settlement(visit.id));
      await reconcileNextMidtransPayment();
      const updated = await read(visit.id);
      assert.equal(updated.paymentStatus, "REVIEW");
      assert.equal(updated.receipts.filter(r => r.source === "MIDTRANS").length, 1);
      assert.equal(updated.midtransReviewReason, cash ? "OVERPAYMENT" : "EXPIRED_DEPOSIT");
      if (!cash) assert.equal(updated.status, "CANCELLED");
    }
  });

  await t.test("unverified status retries twice, then waits for owner or webhook without moving money", async () => {
    for (const paid of [false, true]) {
      const { id } = await missedCheckout();
      await expireDepositHolds(prisma, scope);
      const before = await read(id);
      const replies = [settlement(id, 350000), new Response(null, { status: 404 }), new Response(null, { status: 503 })];
      for (const [index, response] of replies.entries()) {
        if (index) await due(id);
        http.mock.mockImplementationOnce(async () => response);
        assert.equal(await reconcileNextMidtransPayment(), true);
        const booking = await read(id);
        assert.deepEqual([booking.status, booking.paymentStatus, booking.receipts], [before.status, before.paymentStatus, []]);
        const latest = (await history(id))[index];
        assert.ok(latest.finishedAt);
        assert.equal(latest.needsReview, index === 2);
        if (index < 2) assert.equal(+booking.midtransNextCheckAt! - +latest.startedAt, [5, 15][index] * 60000);
        else assert.equal(booking.midtransNextCheckAt, null);
        assert.equal(await reconcileNextMidtransPayment(), false);
      }
      assert.deepEqual((await history(id)).map(c => c.outcome), ["UNAVAILABLE", "NOT_FOUND", "UNAVAILABLE"]);
      await applyMidtransStatus(id, "PENDING");
      assert.equal((await history(id))[2].needsReview, true);
      if (paid) await recordMidtransPayment(id, 175000, new Date());
      else await applyMidtransStatus(id, "EXPIRED", { ownerId: owner.id, organizationId: clinic.id });
      assert.deepEqual((await history(id)).map(c => c.needsReview), [false, false, false]);
      assert.equal((await read(id)).receipts.length, paid ? 1 : 0);
    }
  });

  await t.test("on restart only an unfinished lease is retried and a stale result cannot overwrite it", async () => {
    const { id } = await missedCheckout();
    http.mock.mockImplementationOnce(async () => {
      await due(id);
      // The second worker receives the default 503 while this request is in flight.
      await reconcileNextMidtransPayment();
      return settlement(id);
    });
    await reconcileNextMidtransPayment();
    assert.deepEqual((await history(id)).map(c => c.outcome), ["INTERRUPTED", "UNAVAILABLE"]);
    assert.equal((await read(id)).receipts.length, 0);
    await due(id);
    http.mock.mockImplementationOnce(async () => settlement(id));
    await reconcileNextMidtransPayment();
    assert.deepEqual((await history(id)).map(c => c.outcome), ["INTERRUPTED", "UNAVAILABLE", "PAID"]);
    assert.equal((await read(id)).receipts.length, 1);
  });

  await t.test("a cleared checkout cannot get stuck or be escalated on a worker restart", async () => {
    const { id } = await missedCheckout();
    await prisma.midtransRecoveryCheck.create({ data: { bookingId: id, attempt: 3, scheduledFor: past } });
    await prisma.booking.update({ where: { id }, data: { paymentRefId: null } });
    assert.ok(await reconcileNextMidtransPayment());
    const [last] = await history(id);
    assert.deepEqual([last.outcome, last.needsReview, (await read(id)).midtransNextCheckAt], ["INTERRUPTED", false, null]);
  });

  await t.test("an interrupted final attempt goes to the owner instead of issuing a fourth lookup", async () => {
    const { id } = await missedCheckout();
    const calls = http.mock.callCount();
    await prisma.midtransRecoveryCheck.createMany({ data: [1, 2, 3].map(attempt => ({
      bookingId: id, attempt, scheduledFor: past, outcome: attempt === 3 ? "CHECKING" : "UNAVAILABLE",
      finishedAt: attempt === 3 ? null : past,
    })) });
    await reconcileNextMidtransPayment();
    assert.equal(http.mock.callCount(), calls);
    const last = (await history(id))[2];
    assert.deepEqual([last.outcome, last.needsReview, (await read(id)).midtransNextCheckAt], ["INTERRUPTED", true, null]);
  });

  await t.test("terminal statuses stop retries without a receipt, while reversals are shown to the owner", async () => {
    for (const [status, outcome, review] of [
      ["expire", "EXPIRED", false], ["deny", "DENIED_OR_CANCELLED", false], ["failure", "FAILED", false],
      ["refund", "REFUND_NOTICE", true], ["reversal", "REVIEW", true],
    ] as const) {
      const { id } = await missedCheckout();
      await expireDepositHolds(prisma, scope);
      http.mock.mockImplementationOnce(async () => Response.json({ order_id: "NEXCAL-" + id, status_code: "200",
        transaction_status: status, gross_amount: "175000.00", currency: "IDR" }));
      await reconcileNextMidtransPayment();
      const booking = await read(id);
      assert.deepEqual([booking.status, booking.midtransNextCheckAt, booking.receipts], ["CANCELLED", null, []]);
      assert.deepEqual((await history(id)).map(c => [c.outcome, c.needsReview]), [[outcome, review]]);
    }
  });

  await t.test("do not revive completed polling, an unscheduled checkout or a disputed payment after an outage", async () => {
    const calls = http.mock.callCount();
    for (const data of [{ midtransNextCheckAt: new Date(Date.now() - 6 * 3600000) },
      { midtransNextCheckAt: null }, { legacyPaymentReview: true }, { paymentStatus: "REVIEW" as const },
      { paymentStatus: "REFUNDED" as const }, { paymentRefId: "" }, { paymentGateway: null }]) {
      const { id } = await missedCheckout();
      await prisma.booking.update({ where: { id }, data: { paymentDueAt: new Date(Date.now() - 31 * 3600000), ...data } });
      await reconcileNextMidtransPayment();
      assert.deepEqual(await history(id), []);
      assert.equal((await read(id)).midtransNextCheckAt, null);
    }
    assert.equal(http.mock.callCount(), calls);
  });

  await t.test("a concurrent webhook or replaced checkout supersedes the in-flight recovery", async () => {
    for (const ref of [undefined, null, randomUUID()]) {
      const { id } = await missedCheckout();
      http.mock.mockImplementationOnce(async () => {
        if (ref === undefined) await recordMidtransPayment(id, 175000, new Date());
        else await prisma.booking.update({ where: { id }, data: { paymentRefId: ref } });
        return settlement(id);
      });
      await reconcileNextMidtransPayment();
      assert.deepEqual((await history(id)).map(c => [c.outcome, c.needsReview]), [["SUPERSEDED", false]]);
      assert.equal((await read(id)).receipts.length, ref === undefined ? 1 : 0);
      const calls = http.mock.callCount();
      await due(id);
      await reconcileNextMidtransPayment();
      assert.equal(http.mock.callCount(), calls);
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
