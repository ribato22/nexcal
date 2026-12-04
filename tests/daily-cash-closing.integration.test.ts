import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, format, setHours, startOfDay, subDays } from "date-fns";
import type { Role } from "@prisma/client";

test("the clinic keeps one original daily closing across retries, role changes and later transactions", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { saveDailyCashClosing, reviewDailyCashClosing } = await import("../src/lib/payment/cash-closing");
  const org = await prisma.organization.create({ data: { name: "Klinik Simulasi", slug: randomUUID() } });
  const users: string[] = [];
  async function user(name: string, role: Role, organizationId: string | null = org.id) {
    const record = await prisma.user.create({ data: { name, role, organizationId,
      email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
    users.push(record.id);
    return record;
  }
  t.after(async () => {
    const booking = { userId: { in: users } };
    try {
      await prisma.dailyCashClosing.deleteMany({ where: { closedById: { in: users } } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking } });
      await prisma.booking.deleteMany({ where: booking });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });
  const owner = await user("Mawar", "OWNER");
  const partner = await user("Melati", "OWNER");
  const staff = await user("Sari", "STAFF");
  const desk = await user("Ayu", "RECEPTIONIST");
  const solo = await user("Praktik mandiri", "OWNER", null);
  const service = await prisma.serviceType.create({ data: { name: "Konsultasi", userId: staff.id, duration: 30 } });
  const receivedAt = setHours(startOfDay(subDays(new Date(), 2)), 9);
  const period = format(receivedAt, "yyyy-MM-dd");
  const booking = await prisma.booking.create({ data: {
    userId: staff.id, serviceTypeId: service.id, date: receivedAt, startTime: receivedAt,
    endTime: new Date(+receivedAt + 1800000), patientName: "Pasien Simulasi", patientPhone: "0000000000",
    paymentStatus: "PAID", status: "COMPLETED", totalPrice: 350000, dpAmount: 175000, receipts: { create: [
      { source: "MIDTRANS", amount: 175000, receivedAt }, { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt },
    ] },
  }, include: { receipts: true } });
  const deposit = booking.receipts.find(receipt => receipt.source === "MIDTRANS")!;

  // Use the real report and its access checks, substituting only the signed-in identity.
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const authModule = new Module(authPath);
  let actor = owner.id;
  authModule.exports = { auth: async () => ({ user: { id: actor } }) };
  loader.cache[authPath] = authModule;
  t.after(() => { if (previous) loader.cache[authPath] = previous; else delete loader.cache[authPath]; });
  const { getReceiptReport } = await import("../src/actions/analytics");
  const report = () => getReceiptReport(period);
  const first = await report();
  assert.equal(first.closing?.saved, null);
  assert.equal(first.closingHistory, null);
  assert.ok(first.closing?.dayToken);
  assert.equal((await getReceiptReport(period, booking.id)).closing, null);
  assert.equal((await getReceiptReport(period.slice(0, 7))).closing, null);
  const month = period.slice(0, 7);
  assert.deepEqual((await getReceiptReport(month)).closingHistory, []);
  const initial = { period, opening: "100000", counted: "220000", note: "Selisih saat serah terima", dayToken: first.closing.dayToken };
  for (const id of [staff.id, desk.id, "missing-user", solo.id, partner.id]) {
    await assert.rejects(() => saveDailyCashClosing(id, initial));
  }
  for (const input of [{ opening: "-1" }, { counted: "3.14" }, { opening: "1000000000000000" },
    { period: "2026-02-31" }, { period: format(addDays(new Date(), 1), "yyyy-MM-dd") }, { note: "x".repeat(501) }]) {
    await assert.rejects(() => saveDailyCashClosing(owner.id, { ...initial, ...input }));
  }
  const refundData = { receiptId: deposit.id, amount: 50000, refundedAt: receivedAt, reason: "Penyesuaian",
    recordedById: owner.id, recordedByName: owner.name };
  await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), method: "CASH" } });
  await assert.rejects(() => saveDailyCashClosing(owner.id, initial), /berubah/i);
  assert.equal((await report()).closing?.saved, null);
  const input = { ...initial, dayToken: (await report()).closing!.dayToken };
  await Promise.all([saveDailyCashClosing(owner.id, input), saveDailyCashClosing(owner.id, input)]);
  const original = (await report()).closing!.saved!;
  assert.ok(original.closedAt && Number.isFinite(Date.parse(original.closedAt)));
  assert.deepEqual([original.opening, original.counted, original.cashIn, original.cashOut, original.expected, original.variance,
    original.note, original.closedByName, original.needsReview],
    ["100000", "220000", "175000", "50000", "225000", "-5000", input.note, owner.name, false]);
  await assert.rejects(() => saveDailyCashClosing(owner.id, { ...input, counted: "225000" }));
  actor = partner.id;
  assert.deepEqual((await report()).closing?.saved, original);
  const historyRow = { period, closedByName: owner.name, variance: "-5000" };
  assert.deepEqual((await getReceiptReport(month)).closingHistory, [{ ...historyRow, status: "closed" }]);
  assert.equal((await getReceiptReport(month, booking.id)).closingHistory, null);
  const nextOwnerInput = { ...input, dayToken: (await report()).closing!.dayToken };
  await assert.rejects(() => saveDailyCashClosing(partner.id, nextOwnerInput));
  actor = staff.id;
  assert.equal((await report()).closing, null);
  assert.equal((await getReceiptReport(month)).closingHistory, null);
  actor = solo.id;
  const soloReport = await report();
  assert.deepEqual((await getReceiptReport(month)).closingHistory, []);
  assert.equal(soloReport.total, 0);
  assert.equal(soloReport.closing?.saved, null);
  await saveDailyCashClosing(solo.id, { ...input, opening: "0", counted: "0", note: "", dayToken: soloReport.closing!.dayToken });
  assert.equal((await report()).closing?.saved?.expected, "0");
  actor = owner.id;

  // A transfer on a different date leaves this day's closing current. A transfer backdated
  // to its own day affects the ledger even though the money in the drawer did not change.
  await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), method: "BANK_TRANSFER", refundedAt: addDays(receivedAt, 1) } });
  assert.equal((await report()).closing?.saved?.needsReview, false);
  const transfer = await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), method: "BANK_TRANSFER" } });
  assert.deepEqual((await report()).closing?.saved, { ...original, needsReview: true });
  assert.deepEqual((await getReceiptReport(month)).closingHistory, [{ ...historyRow, status: "needs-review" }]);
  await saveDailyCashClosing(owner.id, input);
  assert.equal(await prisma.dailyCashClosing.count({ where: { closedById: owner.id } }), 1);
  assert.equal((await report()).count, 2);
  assert.equal((await report()).total, 350000);
  await t.test("only the changes the owner saw are acknowledged; further entries reopen the day", async () => {
    const inspection = (await report()).closing!.inspection!;
    assert.equal(inspection.legacyBaseline, false);
    assert.deepEqual(inspection.entries.map(e => [e.kind, e.id, e.bookingId, e.cashImpact]), [["refund", transfer.id, booking.id, "0"]]);
    const staleInput = { period, reviewToken: inspection.reviewToken, requestId: randomUUID(), note: "Transfer cocok dengan bukti." };
    for (const id of [staff.id, desk.id, solo.id, partner.id]) {
      await assert.rejects(() => reviewDailyCashClosing(id, staleInput));
    }
    for (const badNote of ["  ", "x".repeat(501)]) {
      await assert.rejects(() => reviewDailyCashClosing(owner.id, { ...staleInput, note: badNote }));
    }
    const lateCash = await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), amount: 10000, method: "CASH" } });
    await assert.rejects(() => reviewDailyCashClosing(owner.id, staleInput), /berubah/i);
    const current = (await report()).closing!.inspection!;
    assert.equal(current.cashChange, "-10000");
    assert.deepEqual(current.entries.map(e => e.id).sort(), [transfer.id, lateCash.id].sort());
    const fresh = { ...staleInput, requestId: randomUUID(), reviewToken: current.reviewToken, note: "Transfer dan kas keluar telah dicocokkan." };
    await Promise.all([reviewDailyCashClosing(owner.id, fresh), reviewDailyCashClosing(owner.id, fresh)]);
    const reviewed = (await report()).closing!;
    assert.deepEqual(reviewed.saved, original);
    assert.equal(reviewed.inspection!.reviews.length, 1);
    const review = reviewed.inspection!.reviews[0];
    assert.equal(review.reviewedByName, owner.name);
    assert.equal(review.note, fresh.note);
    assert.ok(Number.isFinite(Date.parse(review.reviewedAt)));
    assert.deepEqual((await getReceiptReport(month)).closingHistory, [{ ...historyRow, status: "reviewed" }]);
    await assert.rejects(() => reviewDailyCashClosing(owner.id, { ...fresh, note: "Revisi yang bertentangan" }));

    const secondBooking = await prisma.booking.create({ data: {
      userId: staff.id, serviceTypeId: service.id, date: receivedAt, startTime: receivedAt, endTime: new Date(+receivedAt + 1800000),
      patientName: "Pasien simulasi kedua", patientPhone: "0000000000", status: "COMPLETED", paymentStatus: "PAID",
      totalPrice: 20000, receipts: { create: { source: "MANUAL", amount: 20000, cashierMethod: "CASH", receivedAt } },
    }, include: { receipts: true } });
    const reopened = (await report()).closing!;
    assert.equal(reopened.saved!.needsReview, true);
    assert.deepEqual(reopened.inspection!.entries.map(e => [e.kind, e.id, e.cashImpact]), [["receipt", secondBooking.receipts[0].id, "20000"]]);
    assert.deepEqual(reopened.inspection!.reviews, [review]);
    // A lost success response retried after another transaction must not approve the new entry.
    await reviewDailyCashClosing(owner.id, fresh);
    assert.equal((await report()).closing!.saved!.needsReview, true);
    actor = partner.id;
    const partnerToken = (await report()).closing!.inspection!.reviewToken;
    actor = owner.id;
    const race = await Promise.allSettled([
      reviewDailyCashClosing(owner.id, { ...fresh, requestId: randomUUID(), reviewToken: reopened.inspection!.reviewToken }),
      reviewDailyCashClosing(partner.id, { ...fresh, requestId: randomUUID(), reviewToken: partnerToken }),
    ]);
    assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
    assert.equal((await report()).closing!.inspection!.reviews.length, 2);
    assert.equal((await report()).closing!.saved!.variance, "-5000");
    actor = solo.id;
    assert.deepEqual((await report()).closing!.inspection?.reviews ?? [], []);
    actor = owner.id;
  });
  const otherDay = format(addDays(receivedAt, 1), "yyyy-MM-dd");
  await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), amount: 1000, refundedAt: addDays(receivedAt, 1) } });
  const unknown = await getReceiptReport(otherDay);
  await assert.rejects(() => saveDailyCashClosing(owner.id, { ...input, period: otherDay, dayToken: unknown.closing!.dayToken }), /metode/i);
  await t.test("a historical closing reports an aggregate until its first verified baseline", async () => {
    actor = solo.id;
    await prisma.dailyCashClosing.updateMany({ where: { soloOwnerId: solo.id }, data: { membershipToken: null, entryKeys: [] } });
    const soloService = await prisma.serviceType.create({ data: { userId: solo.id, name: "Kontrol", duration: 30 } });
    const soloBooking = await prisma.booking.create({ data: {
      userId: solo.id, serviceTypeId: soloService.id, date: receivedAt, startTime: receivedAt, endTime: new Date(+receivedAt + 1800000),
      patientName: "Simulasi mandiri", patientPhone: "0000000000", status: "COMPLETED", paymentStatus: "PAID", totalPrice: 20000,
      receipts: { create: { amount: 20000, source: "MANUAL", cashierMethod: "CASH", receivedAt } },
    }, include: { receipts: true } });
    const legacy = (await report()).closing!;
    assert.equal(legacy.saved!.needsReview, true);
    assert.equal(legacy.inspection!.legacyBaseline, true);
    assert.equal(legacy.inspection!.cashChange, "20000");
    assert.deepEqual(legacy.inspection!.entries, []);
    await reviewDailyCashClosing(solo.id, { period, reviewToken: legacy.inspection!.reviewToken, requestId: randomUUID(),
      note: "Selisih lama sudah dicocokkan dengan bukti kas." });
    const later = await prisma.paymentRefund.create({ data: { ...refundData, id: randomUUID(), amount: 1000,
      receiptId: soloBooking.receipts[0].id, recordedById: solo.id, recordedByName: solo.name } });
    const again = (await report()).closing!;
    assert.equal(again.saved!.needsReview, true);
    assert.equal(again.inspection!.legacyBaseline, false);
    assert.deepEqual(again.inspection!.entries.map(e => [e.id, e.cashImpact]), [[later.id, null]]);
    assert.equal(again.inspection!.reviews.length, 1);
    assert.equal(again.saved!.expected, "0");
    actor = owner.id;
  });
  await prisma.user.update({ where: { id: owner.id }, data: { deactivatedAt: new Date() } });
  await assert.rejects(() => saveDailyCashClosing(owner.id, input));
});
