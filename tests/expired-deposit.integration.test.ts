import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";
import { format } from "date-fns";
import { duringLockedChange, duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("only the clinic owner can clear a fully returned payment on an expired hold", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { expireDepositHolds, paymentExpiredReason } = await import("../src/lib/payment/deposit-hold");
  const { recordMidtransPayment, applyMidtransStatus, recordCashBalance } = await import("../src/lib/payment/receipts");
  const { readRefundBalance, recordRefund } = await import("../src/lib/payment/refunds");
  const { closeExpiredDeposit, closeOverpayment, expiredDepositState } = await import("../src/lib/payment/overpayment");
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
      await prisma.cashierCancellationReview.deleteMany({ where: { booking: scope } });
      await prisma.overpaymentReview.deleteMany({ where: { booking: scope } });
      await prisma.expiredDepositReview.deleteMany({ where: { booking: scope } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: scope } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.booking.deleteMany({ where: scope });
      await prisma.user.deleteMany({ where: { organizationId: clinics } });
      await prisma.organization.deleteMany({ where: { id: clinics } });
    } finally { await prisma.$disconnect(); }
  });

  const verifiedOwner = { ownerId: owner.id, organizationId: clinic.id };
  const note = "Pengembalian dana sesuai mutasi bank.";
  const read = (id: string) => prisma.booking.findUniqueOrThrow({
    where: { id }, include: { expiredDepositReview: true, receipts: { orderBy: { id: "asc" }, include: { refunds: { orderBy: { id: "asc" } } } } },
  });
  async function row(id: string, viewer = owner.id) {
    actorId = viewer;
    return (await getBookings()).rows.find(r => r.id === id)!;
  }
  let nextSlot = Date.now() + 7 * 86400000;
  async function late(mode: "sweep" | "inline" | "gateway" | "manual" | "rebook" = "sweep", dpAmount = 175000) {
    const startTime = new Date(nextSlot);
    nextSlot += 3600000;
    const slot = { ...scope, serviceTypeId: service.id, totalPrice: 350000,
      date: startTime, startTime, endTime: new Date(+startTime + 1800000) };
    const { id } = await prisma.booking.create({ data: {
      ...slot, patientName: "Pasien simulasi", patientPhone: "0000000000", paymentGateway: "MIDTRANS", dpAmount,
      paymentDueAt: mode === "gateway" ? null : new Date(Date.now() - 60000),
      ...(mode === "manual" && { status: "CANCELLED", cancelReason: "Dibatalkan petugas" }),
    } });
    if (mode === "sweep" || mode === "rebook") await expireDepositHolds(prisma, scope);
    if (mode === "gateway") await applyMidtransStatus(id, "EXPIRED");
    const replacement = mode === "rebook" ? await prisma.booking.create({ data: {
      ...slot, patientName: "Pasien pengganti", patientPhone: "0000000001", status: "CONFIRMED",
    } }) : null;
    await recordMidtransPayment(id, dpAmount || slot.totalPrice, new Date());
    const receipt = await prisma.paymentReceipt.findUniqueOrThrow({ where: { bookingId_source: { bookingId: id, source: "MIDTRANS" } } });
    const refund = async (amount = receipt.amount) => recordRefund(owner.id, {
      requestId: randomUUID(), receiptId: receipt.id, amount, method: "BANK_TRANSFER", reason: "Dana dikembalikan",
      balanceToken: (await readRefundBalance(prisma, id)).balanceToken, refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    return { id, refund, replacement };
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
      assert.equal((await closeExpiredDepositAction(id, note, 175000)).success, false);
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
      [firstWon ? owner.id : colleague.id, firstWon ? note : "Bukti kedua.", BigInt(175000)]);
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

  await t.test("a late full payment needs the whole charge returned and never reclaims the replacement slot", async () => {
    for (const dpAmount of [350000, 0]) {
      const { id, refund, replacement } = await late("rebook", dpAmount);
      assert.ok(replacement);
      assert.equal((await row(id)).expiredDepositState, "REFUND");
      await refund(175000);
      await applyMidtransStatus(id, "REFUND_NOTICE");
      await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      await refund(175000);
      assert.equal((await row(id)).expiredDepositState, "READY");
      await assert.rejects(closeExpiredDeposit(id, desk.id, note));
      await closeExpiredDeposit(id, owner.id, note);
      const closed = await read(id);
      assert.deepEqual([closed.status, closed.paymentStatus, closed.expiredDepositReview?.amount], ["CANCELLED", "REFUNDED", BigInt(350000)]);
      assert.deepEqual(closed.receipts.map(r => [r.source, r.amount, r.refunds.map(f => f.amount)]),
        [["MIDTRANS", 350000, [175000, 175000]]]);
      await Promise.all([recordMidtransPayment(id, 350000, new Date()), recordMidtransPayment(id, 350000, new Date(), verifiedOwner)]);
      await applyMidtransStatus(id, "REFUND_NOTICE");
      assert.deepEqual(await read(id), closed);
      assert.deepEqual(await prisma.booking.findMany({ where: { ...scope, startTime: replacement.startTime,
        status: { not: "CANCELLED" } } }), [replacement]);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: replacement.id } }), 0);
    }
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

  await t.test("unrelated cancellations, inconsistent receipts and gateway disputes stay out of this workflow", async () => {
    for (const mode of ["manual", "mismatch", "active", "legacy", "extra", "REVIEW", "DENIED_OR_CANCELLED"] as const) {
      const { id, refund } = await late(mode === "manual" ? mode : "sweep");
      await refund();
      if (mode === "mismatch") await prisma.booking.update({ where: { id }, data: { dpAmount: 0 } });
      if (mode === "active") await prisma.booking.update({ where: { id }, data: { status: "CONFIRMED" } });
      if (mode === "legacy") await prisma.booking.update({ where: { id }, data: { legacyPaymentReview: true } });
      if (mode === "extra") await prisma.paymentReceipt.create({ data: {
        bookingId: id, source: "MANUAL", amount: 175000, receivedAt: new Date(), cashierMethod: "CASH",
      } });
      if (mode === "REVIEW" || mode === "DENIED_OR_CANCELLED") await applyMidtransStatus(id, mode);
      await recordMidtransPayment(id, mode === "mismatch" ? 350000 : 175000, new Date(), verifiedOwner);
      assert.equal((await row(id)).expiredDepositState, null, mode);
      await assert.rejects(closeExpiredDeposit(id, owner.id, note), mode);
      assert.equal((await read(id)).expiredDepositReview, null);
    }
  });

  await t.test("the closing transaction rechecks access and disputes after waiting for a lock", async () => {
    const { id, refund } = await late();
    await refund();
    await assert.rejects(duringStaffDeactivation(prisma, colleague.id, () => closeExpiredDeposit(id, colleague.id, note)), /pemilik/i);
    // Later concurrent owner decisions require two active accounts.
    await prisma.user.update({ where: { id: colleague.id }, data: { deactivatedAt: null } });
    await assert.rejects(duringLockedChange(prisma,
      tx => tx.booking.update({ where: { id }, data: { midtransReviewReason: "GATEWAY" } }),
      () => closeExpiredDeposit(id, owner.id, note)), /berubah/i);
    assert.equal((await read(id)).expiredDepositReview, null);
  });

  const { cancelBookingByPatient } = await import("../src/actions/booking-manage");
  t.mock.method(nextCache, "revalidatePath", () => {});
  async function selfService(amount = 175000, totalPrice = 350000) {
    const startTime = new Date(nextSlot);
    nextSlot += 3600000;
    const visit = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, totalPrice, dpAmount: amount,
      startTime, date: startTime, endTime: new Date(+startTime + 1800000), paymentGateway: "MIDTRANS",
      paymentDueAt: new Date(Date.now() + 15 * 60000), paymentRefId: "issued", patientName: "Simulasi", patientPhone: "0000000000",
    } });
    const pay = () => recordMidtransPayment(visit.id, amount || totalPrice, new Date());
    const cancel = async () => assert.equal((await cancelBookingByPatient(visit.managementToken, 0)).success, true);
    const refund = async (value: number) => recordRefund(owner.id, {
      requestId: randomUUID(), receiptId: (await read(visit.id)).receipts[0].id, amount: value, method: "BANK_TRANSFER",
      reason: "Dikembalikan", balanceToken: (await readRefundBalance(prisma, visit.id)).balanceToken,
      refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    return { ...visit, pay, cancel, refund };
  }

  for (const order of ["payment first", "cancellation first", "concurrent", "full checkout"]) {
    await t.test("portal cancellation and verified payment share one review: " + order, async () => {
      const { id, pay, cancel, refund, dpAmount } = await selfService(order === "full checkout" ? 350000 : 175000);
      if (order === "concurrent") await Promise.all([cancel(), pay(), pay()]);
      else if (order === "payment first") { await pay(); await cancel(); }
      else { await cancel(); await pay(); }
      const open = await read(id);
      assert.deepEqual([open.status, open.paymentStatus, open.midtransReviewReason], ["CANCELLED", "REVIEW", "PATIENT_CANCELLED"]);
      assert.ok(open.patientCancelledAt);
      assert.equal(open.paymentExpiredAt, null);
      assert.deepEqual(open.receipts.map(r => [r.source, r.amount, r.refunds.length]), [["MIDTRANS", dpAmount, 0]]);
      const pending = async () => {
        actorId = owner.id;
        return (await getBookings({ visitId: id, reviewOnly: true })).total;
      };
      assert.equal(await pending(), 1);
      await applyMidtransStatus(id, "REFUND_NOTICE");
      await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      await refund(dpAmount - 1);
      await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      await refund(1);
      assert.equal(await pending(), 1);
      for (const actor of [staff, desk, outsider]) await assert.rejects(closeExpiredDeposit(id, actor.id, note));
      const results = await Promise.allSettled([closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, colleague.id, "Kedua")]);
      assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
      const closed = await read(id);
      assert.equal(closed.paymentStatus, "REFUNDED");
      assert.equal(closed.expiredDepositReview?.amount, BigInt(dpAmount));
      assert.equal(closed.receipts[0].amount - closed.receipts[0].refunds.reduce((sum, r) => sum + r.amount, 0), 0);
      await Promise.all([pay(), pay(), applyMidtransStatus(id, "REFUND_NOTICE")]);
      assert.equal(await pending(), 0);
      assert.deepEqual(await read(id), closed);
      await applyMidtransStatus(id, "REVIEW");
      assert.equal(await pending(), 1);
      assert.equal((await read(id)).midtransReviewReason, "GATEWAY");
      await assert.rejects(closeExpiredDeposit(id, owner.id, note));
    });
  }

  const { updateBookingStatus } = await import("../src/actions/admin-bookings");
  async function cancelInClinic(id: string, actor: string, reason = "Jadwal praktik berubah", revision = 0) {
    actorId = actor;
    const form = new FormData();
    form.set("bookingId", id);
    form.set("scheduleRevision", String(revision));
    form.set("status", "CANCELLED");
    form.set("cancelReason", reason);
    form.set("clinicCancelledById", outsider.id);
    return updateBookingStatus(form);
  }
  for (const by of [staff, owner]) {
    for (const order of ["before", "after", "concurrent"]) {
      await t.test("clinic cancellation by " + by.role + " with deposit " + order, async () => {
        const { id, pay, refund } = await selfService();
        const cancel = async () => assert.equal((await cancelInClinic(id, by.id)).success, true);
        if (order === "concurrent") await Promise.all([cancel(), pay(), pay()]);
        else if (order === "before") { await pay(); await cancel(); }
        else { await cancel(); await pay(); }

        const open = await read(id);
        assert.deepEqual([open.status, open.paymentStatus, open.midtransReviewReason], ["CANCELLED", "REVIEW", "CLINIC_CANCELLED"]);
        assert.ok(open.clinicCancelledAt);
        assert.deepEqual([open.clinicCancelledById, open.clinicCancelledByName, open.clinicCancelledByRole], [by.id, by.name, by.role]);
        assert.deepEqual([open.patientCancelledAt, open.paymentExpiredAt, open.paymentUrl], [null, null, null]);
        assert.deepEqual(open.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
        assert.equal((await cancelInClinic(id, colleague.id, "Percobaan kedua")).success, true);
        await applyMidtransStatus(id, "REFUND_NOTICE");
        await pay();
        assert.deepEqual(await read(id), open);
        actorId = owner.id;
        const queue = () => getBookings({ visitId: id, reviewOnly: true });
        const before = await queue();
        assert.equal(before.total, 1);
        assert.equal(before.rows[0].expiredDepositState, "REFUND");
        assert.equal(before.rows[0].clinicCancellation?.name, by.name);
        actorId = desk.id;
        assert.equal((await getBookings({ visitId: id })).rows[0].clinicCancellation, undefined);
        actorId = owner.id;
        await assert.rejects(closeExpiredDeposit(id, owner.id, note));
        if (order === "concurrent") {
          await refund(100000);
          await assert.rejects(closeExpiredDeposit(id, owner.id, note));
          await refund(75000);
        } else await refund(175000);
        assert.equal((await queue()).rows[0].expiredDepositState, "READY");
        for (const other of [desk, staff, outsider]) await assert.rejects(closeExpiredDeposit(id, other.id, note));
        const attempts = await Promise.allSettled([closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, colleague.id, "Kedua")]);
        assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
        const closed = await read(id);
        assert.equal(closed.paymentStatus, "REFUNDED");
        assert.equal(closed.expiredDepositReview?.amount, BigInt(175000));
        assert.equal(closed.receipts[0].amount - closed.receipts[0].refunds.reduce((sum, r) => sum + r.amount, 0), 0);
        await Promise.all([pay(), pay(), applyMidtransStatus(id, "REFUND_NOTICE")]);
        assert.deepEqual(await read(id), closed);
        assert.equal((await queue()).total, 0);
        await applyMidtransStatus(id, "REVIEW");
        assert.equal((await queue()).total, 1);
        assert.equal((await read(id)).midtransReviewReason, "GATEWAY");
        await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      });
    }
  }

  async function cashierVisit(method: "CASH" | "BANK_TRANSFER", dpAmount: number) {
    const startTime = new Date(nextSlot);
    nextSlot += 3600000;
    const visit = await prisma.booking.create({ data: {
      ...scope, serviceTypeId: service.id, totalPrice: 350000, dpAmount, status: "CONFIRMED",
      startTime, date: startTime, endTime: new Date(+startTime + 1800000),
      patientName: "Simulasi kasir", patientPhone: "0000000000",
    } });
    await recordCashBalance(visit.id, owner.id, visit.totalPrice, method);
    const receiptId = (await read(visit.id)).receipts[0].id;
    const refund = async (amount: number) => ({
      receiptId, requestId: randomUUID(), method, amount, reason: "Pembatalan di kasir",
      balanceToken: (await readRefundBalance(prisma, visit.id)).balanceToken, refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    return { id: visit.id, managementToken: visit.managementToken, refund };
  }

  for (const by of [null, staff, owner]) {
    for (const method of ["CASH", "BANK_TRANSFER"] as const) {
      await t.test(`cashier-only ${method} cancellation by ${by?.role ?? "patient"} requires a fully returned receipt`, async () => {
        // A portal visit can store a quoted DP even when online checkout is disabled.
        const { id, managementToken, refund } = await cashierVisit(method, method === "CASH" ? 0 : 175000);
        if (by) assert.equal((await cancelInClinic(id, by.id)).success, true);
        else assert.equal((await cancelBookingByPatient(managementToken, 0)).success, true);
        const open = await read(id);
        assert.deepEqual([open.status, open.paymentStatus, open.midtransReviewReason], ["CANCELLED", "REVIEW", null]);
        assert.deepEqual(open.receipts.map(r => [r.source, r.amount, r.cashierMethod]), [["MANUAL", 350000, method]]);
        await assert.rejects(recordCashBalance(id, owner.id, 350000, method), /tidak dapat ditagih/);
        actorId = owner.id;
        const queue = () => getBookings({ visitId: id, reviewOnly: true });
        const first = await refund(125000);
        const stale = await refund(125000);
        await recordRefund(owner.id, first);
        await recordRefund(owner.id, first);
        await assert.rejects(recordRefund(colleague.id, stale), /berubah/);
        const partial = await queue();
        assert.equal(partial.total, 1);
        assert.equal(partial.rows[0].expiredDepositState, "REFUND");
        assert.equal(partial.rows[0].amountRefunded, 125000);
        await assert.rejects(closeExpiredDeposit(id, owner.id, note), /berubah/);
        await recordRefund(owner.id, await refund(225000));
        assert.equal((await queue()).rows[0].expiredDepositState, "READY");
        for (const other of [desk, staff, outsider]) await assert.rejects(closeExpiredDeposit(id, other.id, note));
        const closed = await Promise.allSettled([
          closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, colleague.id, "Tab kedua"),
        ]);
        assert.equal(closed.filter(r => r.status === "fulfilled").length, 1);
        const result = await read(id);
        assert.deepEqual([result.status, result.paymentStatus, result.expiredDepositReview?.amount], ["CANCELLED", "REFUNDED", BigInt(350000)]);
        assert.equal(result.receipts.length, 1);
        assert.equal(result.receipts[0].id, first.receiptId);
        assert.deepEqual(result.receipts[0].refunds.map(f => f.amount).sort((a, b) => a - b), [125000, 225000]);
        assert.equal((await queue()).total, 0);
        await assert.rejects(recordMidtransPayment(id, 175000, new Date()), /Midtrans/);
        await applyMidtransStatus(id, "REFUND_NOTICE");
        assert.deepEqual(await read(id), result);
      });
    }
  }

  for (const returned of [125000, 350000]) {
    await t.test(`cashier cancellation credits Rp${returned} already returned before cancellation`, async () => {
      const { id, refund } = await cashierVisit("BANK_TRANSFER", 0);
      await recordRefund(owner.id, await refund(returned));
      assert.equal((await cancelInClinic(id, staff.id)).success, true);
      actorId = owner.id;
      const queue = await getBookings({ visitId: id, reviewOnly: true });
      assert.equal(queue.total, 1);
      assert.equal(queue.rows[0].amountRefunded, returned);
      assert.equal(queue.rows[0].expiredDepositState, returned === 350000 ? "READY" : "REFUND");
      if (returned < 350000) {
        await assert.rejects(closeExpiredDeposit(id, owner.id, note), /berubah/);
        await recordRefund(owner.id, await refund(350000 - returned));
      }
      await closeExpiredDeposit(id, owner.id, note);
      const closed = await read(id);
      assert.equal(closed.expiredDepositReview?.amount, BigInt(350000));
      assert.equal(closed.receipts[0].refunds.length, returned === 350000 ? 1 : 2);
    });
  }

  await t.test("a cashier-only review requires a documented cancellation and an unambiguous offline receipt", async () => {
    const { id, managementToken } = await cashierVisit("CASH", 350000);
    assert.equal((await cancelBookingByPatient(managementToken, 0)).success, true);
    const booking = await read(id);
    const receipt = { ...booking.receipts[0], refunds: [{ amount: 350000 }] };
    const paidBack = { ...booking, receipts: [receipt] };
    assert.equal(expiredDepositState(paidBack), "READY");
    for (const change of [
      { patientCancelledAt: null }, { legacyPaymentReview: true }, { paymentExpiredAt: new Date() },
      { paymentGateway: "MIDTRANS" }, { paymentGateway: "OTHER" }, { paymentRefId: "issued" },
      { paymentDueAt: new Date() }, { midtransReviewReason: "GATEWAY" as const }, { totalPrice: 360000 },
    ]) assert.equal(expiredDepositState({ ...paidBack, ...change }), null);
    for (const change of [
      { cashierMethod: null }, { receivedAt: null }, { source: "LEGACY" }, { amount: 200000 },
      { refunds: [{ amount: 350001 }] },
    ]) assert.equal(expiredDepositState({ ...booking, receipts: [{ ...receipt, ...change }] }), null);
    assert.equal(expiredDepositState({ ...booking, receipts: [receipt, { ...receipt, source: "MIDTRANS" }] }), null);
  });

  for (const by of [null, staff, owner]) {
    for (const order of ["paid", "concurrent", "cancelled"] as const) {
      await t.test(`cashier and ${by?.role ?? "patient"} cancellation: ${order}`, async () => {
        const visit = await selfService();
        const { id, pay, startTime, endTime } = visit;
        await pay();
        const settle = () => recordCashBalance(id, colleague.id, 175000, "CASH");
        const cancel = by ? async () => assert.equal((await cancelInClinic(id, by.id)).success, true) : visit.cancel;
        let collected = order === "paid";
        if (order === "concurrent") {
          const [cash, cancellation] = await Promise.allSettled([settle(), cancel()]);
          assert.equal(cancellation.status, "fulfilled");
          collected = cash.status === "fulfilled";
          if (cash.status === "rejected") assert.match(cash.reason.message, /tidak dapat ditagih/);
        } else {
          if (collected) await settle();
          await cancel();
        }
        await assert.rejects(settle(), /tidak dapat ditagih/);
        const open = await read(id);
        const gross = collected ? 350000 : 175000;
        assert.deepEqual([open.status, open.paymentStatus, open.midtransReviewReason],
          ["CANCELLED", "REVIEW", by ? "CLINIC_CANCELLED" : "PATIENT_CANCELLED"]);
        const sources = open.receipts.map(r => r.source).sort();
        assert.deepEqual(sources, collected ? ["MANUAL", "MIDTRANS"] : ["MIDTRANS"]);
        assert.ok(open.receipts.every(r => r.amount === 175000 && r.receivedAt && !r.refunds.length));
        const replacement = await prisma.booking.create({ data: {
          ...scope, serviceTypeId: service.id, totalPrice: 350000, startTime, endTime, date: startTime,
          patientName: "Pengganti", patientPhone: "0000000001", status: "CONFIRMED",
        } });
        actorId = owner.id;
        const queue = () => getBookings({ visitId: id, reviewOnly: true });
        const receipts = [...open.receipts].sort((a, b) => a.source.localeCompare(b.source));
        if (by === owner) receipts.reverse();
        for (const receipt of receipts) {
          await Promise.all([pay(), applyMidtransStatus(id, "REFUND_NOTICE")]);
          const pending = await queue();
          assert.equal(pending.total, 1);
          assert.equal(pending.rows[0].expiredDepositState, "REFUND");
          await assert.rejects(closeExpiredDeposit(id, owner.id, note), /berubah/);
          await recordRefund(owner.id, {
            requestId: randomUUID(), receiptId: receipt.id, amount: receipt.amount,
            method: receipt.source === "MANUAL" ? "CASH" : "BANK_TRANSFER",
            reason: "Pembatalan", balanceToken: (await readRefundBalance(prisma, id)).balanceToken,
            refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
          });
        }
        assert.equal((await queue()).rows[0].expiredDepositState, "READY");
        await assert.rejects(closeExpiredDeposit(id, staff.id, note), /pemilik/);
        const attempts = await Promise.allSettled([
          closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, colleague.id, "Kedua"),
        ]);
        assert.equal(attempts.filter(a => a.status === "fulfilled").length, 1);
        const closed = await read(id);
        assert.deepEqual([closed.status, closed.paymentStatus, closed.expiredDepositReview?.amount], ["CANCELLED", "REFUNDED", BigInt(gross)]);
        assert.deepEqual(closed.receipts.map(r => r.id).sort(), receipts.map(r => r.id).sort());
        for (const r of closed.receipts) assert.deepEqual(r.refunds.map(f => f.amount), [r.amount]);
        await Promise.all([pay(), pay(), applyMidtransStatus(id, "REFUND_NOTICE")]);
        assert.equal((await queue()).total, 0);
        assert.deepEqual(await read(id), closed);
        assert.deepEqual(await prisma.booking.findMany({ where: { ...scope, startTime, status: { not: "CANCELLED" } } }), [replacement]);
        await applyMidtransStatus(id, "REVIEW");
        assert.equal((await read(id)).midtransReviewReason, "GATEWAY");
        await assert.rejects(closeExpiredDeposit(id, owner.id, note));
      });
    }
  }

  async function returnReceipt(id: string, source: "MANUAL" | "MIDTRANS") {
    const receipt = (await read(id)).receipts.find(r => r.source === source)!;
    await recordRefund(owner.id, {
      requestId: randomUUID(), receiptId: receipt.id, amount: receipt.amount, method: receipt.cashierMethod ?? "BANK_TRANSFER",
      reason: "Dana dikembalikan", balanceToken: (await readRefundBalance(prisma, id)).balanceToken,
      refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
  }

  for (const dpAmount of [175000, 350000, 0]) {
    const charged = dpAmount || 350000;
    for (const by of [null, staff, owner]) {
      for (const order of ["before", "after", "concurrent", "overpayment closed", "cashier returned"] as const) {
        await t.test(`full cashier payment and Midtrans (dpAmount=${dpAmount}): ${order} cancellation by ${by?.role ?? "patient"}`, async () => {
          const { id, pay, cancel } = await selfService(dpAmount);
          const cancelVisit = by ? async () => assert.equal((await cancelInClinic(id, by.id)).success, true) : cancel;
          const queue = async () => {
            actorId = owner.id;
            return getBookings({ visitId: id, reviewOnly: true });
          };
          await recordCashBalance(id, owner.id, 350000, by === staff ? "BANK_TRANSFER" : "CASH");
          if (order === "concurrent") await Promise.all([pay(), cancelVisit(), pay()]);
          else {
            if (order === "before" || order === "overpayment closed") await pay();
            if (order === "overpayment closed") {
              await returnReceipt(id, "MIDTRANS");
              await closeOverpayment(id, owner.id, "Kelebihan DP dikembalikan");
            }
            await cancelVisit();
            if (order === "after" || order === "cashier returned") {
              const pending = await queue();
              assert.deepEqual([pending.total, pending.rows[0]?.expiredDepositState], [1, "REFUND"]);
              if (order === "cashier returned") {
                await returnReceipt(id, "MANUAL");
                await closeExpiredDeposit(id, owner.id, "Kuitansi kasir sudah kembali");
                assert.equal((await queue()).total, 0);
              }
              await pay();
            }
          }
          const open = await read(id);
          assert.deepEqual([open.status, open.paymentStatus, open.midtransReviewReason, open.receipts.length],
            ["CANCELLED", "REVIEW", by ? "CLINIC_CANCELLED" : "PATIENT_CANCELLED", 2]);
          const prior = await prisma.overpaymentReview.findUnique({ where: { bookingId: id } });
          const cashierNote = await prisma.cashierCancellationReview.findUnique({ where: { bookingId: id } });
          assert.equal(cashierNote?.amount, order === "cashier returned" ? 350000 : undefined);
          assert.equal(!!prior, order === "overpayment closed");
          const first = await queue();
          assert.equal(first.total, 1);
          assert.deepEqual(first.rows[0].mixedRefund, {
            cashier: cashierNote ? 0 : 350000, midtrans: prior ? 0 : charged,
          });
          assert.equal(first.rows[0].canCloseOverpayment, false);
          assert.equal((await readRefundBalance(prisma, id)).excess, null);
          await assert.rejects(closeOverpayment(id, owner.id, note));
          const cashierFirst = cashierNote || (by && !prior);
          if (!prior && !cashierNote) await returnReceipt(id, cashierFirst ? "MANUAL" : "MIDTRANS");
          await applyMidtransStatus(id, "REFUND_NOTICE");
          await pay();
          const partial = (await queue()).rows[0];
          assert.equal(partial.expiredDepositState, "REFUND");
          assert.deepEqual(partial.mixedRefund, { cashier: cashierFirst ? 0 : 350000, midtrans: cashierFirst ? charged : 0 });
          await assert.rejects(closeExpiredDeposit(id, owner.id, note));
          await returnReceipt(id, cashierFirst ? "MIDTRANS" : "MANUAL");
          assert.equal((await queue()).rows[0].expiredDepositState, "READY");
          await assert.rejects(closeExpiredDeposit(id, staff.id, note));
          if (cashierNote) {
            // A second tab still shows the original returned cashier receipt.
            const stale = await closeExpiredDepositAction(id, cashierNote.note, 350000);
            assert.ok(!stale.success && /berubah/.test(stale.error));
            assert.equal((await queue()).total, 1);
          }
          await Promise.all([closeExpiredDeposit(id, owner.id, note), closeExpiredDeposit(id, owner.id, note)]);
          const closed = await read(id);
          assert.deepEqual([closed.status, closed.paymentStatus, closed.expiredDepositReview?.amount], ["CANCELLED", "REFUNDED", BigInt(350000 + charged)]);
          assert.deepEqual(closed.receipts.map(r => [r.source, r.amount, r.refunds.map(f => f.amount)]),
            [["MANUAL", 350000, [350000]], ["MIDTRANS", charged, [charged]]]);
          await Promise.all([pay(), pay(), recordMidtransPayment(id, charged, new Date(), verifiedOwner)]);
          await applyMidtransStatus(id, "REFUND_NOTICE");
          assert.deepEqual(await read(id), closed);
          assert.deepEqual(await prisma.overpaymentReview.findUnique({ where: { bookingId: id } }), prior);
          assert.deepEqual(await prisma.cashierCancellationReview.findUnique({ where: { bookingId: id } }), cashierNote);
          assert.equal((await queue()).total, 0);
        });
      }
    }
  }

  await t.test("two full refunds may exceed the largest individual receipt amount", async () => {
    const price = 2_147_483_647;
    const { id, pay, cancel } = await selfService(price, price);
    await recordCashBalance(id, owner.id, price, "CASH");
    await cancel();
    await pay();
    await returnReceipt(id, "MANUAL");
    await returnReceipt(id, "MIDTRANS");
    await closeExpiredDeposit(id, owner.id, note, 2 * price);
    assert.equal((await read(id)).expiredDepositReview?.amount, BigInt(2 * price));
  });

  await t.test("mixed receipts require a matching deposit, balance and full return on each receipt", async () => {
    const { id, pay, cancel } = await selfService(100000);
    await pay();
    await recordCashBalance(id, owner.id, 250000, "BANK_TRANSFER");
    await cancel();
    const booking = await read(id);
    const online = booking.receipts.find(r => r.source === "MIDTRANS")!;
    const manual = booking.receipts.find(r => r.source === "MANUAL")!;
    const state = (dp: number, cash: number, change = {}) => expiredDepositState({
      ...booking, receipts: [
        { ...manual, refunds: [{ amount: cash }], ...change },
        { ...online, refunds: [{ amount: dp }] },
      ],
    });
    assert.equal(state(100000, 250000), "READY");
    assert.equal(state(100000, 249999), "REFUND");
    assert.equal(state(100001, 249999), null);
    assert.equal(state(99999, 250001), null);
    assert.equal(state(100000, 250000, { receivedAt: null }), null);
    assert.equal(state(100000, 250000, { source: "LEGACY" }), null);
    assert.equal(state(100000, 250000, { amount: 350000 }), "REFUND");
    assert.equal(state(100000, 350000, { amount: 350000 }), "READY");
    assert.equal(state(100000, 350000, { amount: 350000, cashierMethod: null }), null);
    assert.equal(state(100001, 349999, { amount: 350000 }), null);
    assert.equal(state(100000, 250000, { amount: 340000 }), null);
  });

  await t.test("only a current, authorized cancellation can mark a clinic payment, regardless of the note", async () => {
    const { id, pay } = await selfService();
    for (const actor of [desk, outsider]) assert.equal((await cancelInClinic(id, actor.id)).success, false);
    assert.equal((await cancelInClinic(id, staff.id, "Lama", 1)).scheduleChanged, true);
    assert.equal((await read(id)).clinicCancelledAt, null);
    assert.equal((await cancelInClinic(id, staff.id, paymentExpiredReason)).success, true);
    await prisma.booking.update({ where: { id }, data: {
      paymentStatus: "FAILED", paymentDueAt: new Date(Date.now() - 1000), paymentRefId: null,
    } });
    actorId = owner.id;
    assert.equal((await getBookings({ visitId: id })).rows[0].canRetryMidtransCheckout, false);
    const { missingMidtransCheckoutFilter } = await import("../src/lib/payment/booking-checkout");
    assert.equal(await prisma.booking.count({ where: { id, ...missingMidtransCheckoutFilter(owner.id) } }), 0);
    await pay();
    assert.equal((await read(id)).midtransReviewReason, "CLINIC_CANCELLED");
    assert.equal((await read(id)).patientCancelledAt, null);
  });

  await t.test("a cancellation note alone cannot prove the patient cancelled, and no receipt creates no refund", async () => {
    const { id, pay, refund } = await selfService();
    await prisma.booking.update({ where: { id }, data: { status: "CANCELLED", cancelReason: "Dibatalkan oleh pasien melalui portal" } });
    await pay();
    await refund(175000);
    await assert.rejects(closeExpiredDeposit(id, owner.id, note));
    const unpaid = await selfService();
    await unpaid.cancel();
    const b = await read(unpaid.id);
    assert.deepEqual([b.paymentStatus, b.receipts, b.expiredDepositReview], ["UNPAID", [], null]);
  });
});
