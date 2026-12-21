import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addHours, addMonths, endOfMonth, format, formatISO, startOfMonth, subMilliseconds, subMonths } from "date-fns";
import type { BookingStatus, PaymentStatus, Role } from "@prisma/client";
import nextCache from "next/cache";

test("dashboard counts appointments by schedule and gross cash by receipt date within the staff and owner scopes", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const fixture = randomUUID();
  const org = await prisma.organization.create({ data: { name: "Cash report fixture", slug: fixture } });
  const providers: string[] = [];
  t.after(async () => {
    try {
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { userId: { in: providers } } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { userId: { in: providers } } } });
      await prisma.booking.deleteMany({ where: { userId: { in: providers } } });
      await prisma.user.deleteMany({ where: { id: { in: providers } } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally {
      await prisma.$disconnect();
    }
  });
  async function makeProvider(label: string, organizationId: string | null, role: Role = "STAFF") {
    const provider = await prisma.user.create({
      data: {
        name: label, email: `${fixture}-${label}@example.invalid`, hashedPassword: "unused", organizationId, role,
        serviceTypes: { create: { name: label, duration: 30 } },
      },
      include: { serviceTypes: true },
    });
    providers.push(provider.id);
    return provider;
  }
  const staff = await makeProvider("staff", org.id);
  const owner = await makeProvider("owner", org.id, "OWNER");
  const other = await makeProvider("other", null);

  // Only replace the login boundary; the dashboard uses its normal RBAC and Prisma queries.
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const authModule = new Module(authPath);
  let signedIn: { id: string; role: string; organizationId: string } | null = { id: staff.id, role: "STAFF", organizationId: org.id };
  authModule.exports = { auth: async () => signedIn && { user: signedIn } };
  loader.cache[authPath] = authModule;
  t.after(() => {
    if (previous) loader.cache[authPath] = previous;
    else delete loader.cache[authPath];
  });
  const { getAnalytics, getReceiptReport } = await import("../src/actions/analytics");
  const { GET: downloadReceipts } = await import("../src/app/api/reports/receipts/route");
  function download(period: string, booking = "", kind = "receipts") {
    const query = new URLSearchParams({ period, booking, kind });
    return downloadReceipts(new Request(`http://localhost/api/reports/receipts?${query}`));
  }
  const now = new Date(2026, 0, 1, 0, 5);
  t.mock.timers.enable({ apis: ["Date"], now });
  const lastMonth = subMilliseconds(startOfMonth(now), 1);
  const nextMonth = addHours(startOfMonth(addMonths(now, 1)), 9);
  const oldDate = subMonths(now, 3);
  const otherService = await prisma.serviceType.create({ data: { name: "Deposit only", duration: 30, userId: staff.id } });
  async function makeBooking(userId: string, serviceTypeId: string, startTime: Date, status: BookingStatus, paymentStatus: PaymentStatus) {
    return prisma.booking.create({ data: {
      userId, serviceTypeId, date: startTime, startTime, endTime: addHours(startTime, 1),
      patientName: "Fixture", patientPhone: "0000000000", totalPrice: 100000,
      status, paymentStatus,
    } });
  }
  const serviceId = staff.serviceTypes[0].id;
  const scheduled = await makeBooking(staff.id, serviceId, now, "COMPLETED", "PAID");
  const deposit = await makeBooking(staff.id, otherService.id, nextMonth, "PENDING", "PARTIAL");
  const cancelled = await makeBooking(staff.id, serviceId, oldDate, "CANCELLED", "REVIEW");
  const legacy = await makeBooking(staff.id, serviceId, oldDate, "COMPLETED", "PAID");
  const ownerDeposit = await makeBooking(owner.id, owner.serviceTypes[0].id, nextMonth, "PENDING", "PARTIAL");
  const outside = await makeBooking(other.id, other.serviceTypes[0].id, now, "COMPLETED", "PAID");
  await prisma.paymentReceipt.createMany({ data: [
    { bookingId: scheduled.id, amount: 100000, receivedAt: lastMonth, source: "MANUAL" },
    { bookingId: deposit.id, amount: 25000, receivedAt: now, source: "MIDTRANS" },
    { bookingId: cancelled.id, amount: 40000, receivedAt: now, source: "MANUAL" },
    { bookingId: legacy.id, amount: 100000, receivedAt: null, source: "LEGACY" },
    { bookingId: ownerDeposit.id, amount: 15000, receivedAt: now, source: "MIDTRANS" },
    { bookingId: outside.id, amount: 100000, receivedAt: now, source: "MANUAL" },
  ] });

  const report = await getAnalytics();
  assert.equal(report.revenue.currentMonth, 65000);
  assert.equal(report.revenue.previousMonth, 100000);
  assert.equal(report.revenue.paidCount, 1);
  assert.equal(report.revenue.unpaidCount, 0);
  assert.equal(report.isOwner, false);
  const today = report.dailyTrend.find(day => day.date === format(now, "yyyy-MM-dd"));
  assert.deepEqual([today?.bookings, today?.revenue], [1, 65000]);
  const yesterday = report.dailyTrend.find(day => day.date === format(lastMonth, "yyyy-MM-dd"));
  assert.deepEqual([yesterday?.bookings, yesterday?.revenue], [0, 100000]);
  assert.deepEqual(report.topServices.map(row => [row.serviceId, row.bookingCount, row.revenue]), [
    [serviceId, 1, 40000], [otherService.id, 0, 25000],
  ]);
  assert.deepEqual(report.providerPerformance.map(row => [row.userId, row.bookingCount, row.completedCount, row.revenue]), [
    [staff.id, 1, 1, 65000],
  ]);

  signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
  const orgReport = await getAnalytics();
  assert.equal(orgReport.isOwner, true);
  assert.equal(orgReport.revenue.currentMonth, 80000);
  assert.deepEqual(orgReport.providerPerformance.map(row => [row.userId, row.bookingCount, row.revenue]), [
    [staff.id, 1, 65000], [owner.id, 0, 15000],
  ]);

  // On the 31st, the first day of the month falls outside the 30-day trend.
  t.mock.timers.setTime(endOfMonth(now).getTime());
  const monthEnd = await getAnalytics();
  assert.equal(monthEnd.revenue.currentMonth, 80000);
  assert.equal(monthEnd.dailyTrend.reduce((sum, day) => sum + day.revenue, 0), 0);

  await t.test("a deposit and cashier balance add exactly the same rupiah to the dashboard and dated receipt reports", async () => {
    const received = new Date(2026, 0, 8, 12);
    const paid = await prisma.booking.create({ data: {
      userId: owner.id, serviceTypeId: owner.serviceTypes[0].id,
      date: nextMonth, startTime: nextMonth, endTime: addHours(nextMonth, 1),
      patientName: "Paid fixture", patientPhone: "000", totalPrice: 350000, dpAmount: 175000,
      paymentStatus: "PAID", status: "COMPLETED",
    } });
    const before = await getReceiptReport("2026-01");
    await prisma.paymentReceipt.createMany({ data: [
      { bookingId: paid.id, source: "MIDTRANS", amount: 175000, receivedAt: received },
      { bookingId: paid.id, source: "MANUAL", cashierMethod: "BANK_TRANSFER", amount: 175000, receivedAt: addHours(received, 1) },
    ] });
    const dashboard = await getAnalytics();
    const [month, day, focused] = await Promise.all([
      getReceiptReport("2026-01"), getReceiptReport("2026-01-08"), getReceiptReport("2026-01", paid.id),
    ]);
    assert.equal(month.total - before.total, 350000);
    assert.equal(month.count - before.count, 2);
    assert.equal(dashboard.revenue.currentMonth, month.total);
    assert.equal(dashboard.revenue.midtrans, month.sources.find(g => g.source === "MIDTRANS")?.amount);
    assert.equal(dashboard.revenue.cashier, month.sources.find(g => g.source === "MANUAL")?.amount);
    assert.deepEqual([day.total, day.count, focused.total, focused.count], [350000, 2, 350000, 2]);
    assert.deepEqual(day.cashier, { cash: 0, transfer: 175000, unknown: 0 });
    assert.equal(month.cashier.unknown, 40000);
    assert.deepEqual(focused.rows.map(r => [r.source, r.amount]), [["MANUAL", 175000], ["MIDTRANS", 175000]]);
    const response = await download("2026-01-08", paid.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "text/csv; charset=utf-8");
    assert.match(response.headers.get("Content-Disposition") ?? "", /attachment; filename="nexcal-penerimaan-2026-01-08-reservasi\.csv"/);
    assert.match(response.headers.get("Cache-Control") ?? "", /no-store/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual(Array.from(bytes.slice(0, 3)), [0xef, 0xbb, 0xbf]);
    const [header, ...records] = new TextDecoder().decode(bytes).trimEnd().split("\r\n");
    assert.equal(header, "ID penerimaan,ID reservasi,Waktu diterima,Layanan,Sumber,Nominal bruto (IDR)");
    assert.deepEqual(records, focused.rows.map(r =>
      `"${r.id}","${paid.id}","${formatISO(r.receivedAt!)}","owner","${r.source === "MANUAL" ? "Kasir" : "Midtrans"}",175000`));
    const methodCSV = await downloadReceipts(new Request(`http://localhost/api/reports/receipts?period=2026-01-08&booking=${paid.id}&cashierMethod=1`));
    const [methodHeader, ...methodRows] = (await methodCSV.text()).trimEnd().split("\r\n");
    assert.equal(methodHeader, header + ",Metode kasir");
    assert.deepEqual(methodRows, [records[0] + ',"Transfer bank"', records[1] + ',""']);
    assert.equal(records.reduce((sum, line) => sum + Number(line.split(",").at(-1)), 0), day.total);
    const refundId = randomUUID();
    const refundTime = new Date(2026, 0, 9, 0, 0);
    const cashierReceipt = focused.rows.find(r => r.source === "MANUAL")!;
    await prisma.paymentRefund.create({ data: {
      id: refundId, amount: 175000, receiptId: cashierReceipt.id, refundedAt: refundTime,
      reason: "Pembatalan simulasi", recordedById: owner.id, recordedByName: owner.name,
    } });
    const originalDay = await getReceiptReport("2026-01-08", paid.id);
    const followingDay = await getReceiptReport("2026-01-09", paid.id);
    const fullMonth = await getReceiptReport("2026-01", paid.id);
    assert.deepEqual([originalDay.total, originalDay.refundTotal, originalDay.net], [350000, 0, 350000]);
    assert.deepEqual([followingDay.total, followingDay.refundTotal, followingDay.net], [0, 175000, -175000]);
    assert.deepEqual([fullMonth.total, fullMonth.refundTotal, fullMonth.net], [350000, 175000, 175000]);
    assert.equal(followingDay.selectedBooking?.patientName, paid.patientName);
    assert.equal(followingDay.selectedBooking?.receipts.find(r => r.id === cashierReceipt.id)?.refunded, 175000);
    assert.equal(followingDay.refundRows[0].recordedByName, owner.name);
    assert.equal(followingDay.refundRows[0].method, null);
    assert.deepEqual(followingDay.cashMovement, { cashIn: 0, cashOut: 0, net: 0, unknownReceipts: 0, unknownRefunds: 175000 });
    assert.equal(originalDay.cashMovement.unknownRefunds, 0);
    assert.equal(month.cashMovement.unknownReceipts, 40000);
    const methodRefundCSV = await downloadReceipts(new Request(`http://localhost/api/reports/receipts?period=2026-01-09&booking=${paid.id}&kind=refunds&refundMethod=1`));
    assert.match((await methodRefundCSV.text()).trimEnd(), /175000,"Metode belum tercatat"$/);
    assert.equal((await download("2026-01-09", paid.id, "cash-summary")).status, 400);
    assert.equal((await getAnalytics()).revenue.currentMonth, dashboard.revenue.currentMonth);
    const refundCSV = await download("2026-01-09", paid.id, "refunds");
    assert.match(refundCSV.headers.get("Content-Disposition") ?? "", /nexcal-pengembalian-2026-01-09-reservasi\.csv/);
    const [refundHeader, ...refundRecords] = (await refundCSV.text()).trimEnd().split("\r\n");
    assert.deepEqual(refundRecords, [
      `"${refundId}","${cashierReceipt.id}","${paid.id}","${formatISO(refundTime)}","owner","Kasir",175000`,
    ]);
    assert.equal(await (await download("2026-01-08", paid.id, "refunds")).text(), refundHeader + "\r\n");
    assert.equal(await (await download("2026-01-09", paid.id)).text(), header + "\r\n");
    signedIn = { id: staff.id, role: "STAFF", organizationId: org.id };
    try {
      const hidden = await getReceiptReport("2026-01", paid.id);
      assert.equal(hidden.total, 0);
      assert.equal(hidden.rows.length, 0);
      assert.equal(hidden.selectedBooking, null);
      assert.equal(hidden.refundCount, 0);
      assert.equal(hidden.cashMovement.unknownRefunds, 0);
      assert.equal((await download("2026-01-09", "", "cash-summary")).status, 403);
      assert.equal(await (await download("2026-01-09", paid.id, "refunds")).text(), refundHeader + "\r\n");
      const scoped = await download("2026-01-08", paid.id);
      assert.equal(await scoped.text(), header + "\r\n");
    } finally {
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
    }
  });

  await t.test("a cash settlement goes entirely into gross drawer receipts once", async () => {
    const { recordCashBalance, recordMidtransPayment } = await import("../src/lib/payment/receipts");
    const booked = await makeBooking(owner.id, owner.serviceTypes[0].id, subMonths(now, 4), "COMPLETED", "UNPAID");
    await prisma.booking.update({ where: { id: booked.id }, data: { totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" } });
    const paymentDay = new Date();
    await recordMidtransPayment(booked.id, 175000, paymentDay);
    await Promise.all([1, 2].map(() => recordCashBalance(booked.id, owner.id, 175000, "CASH")));
    const report = await getReceiptReport(format(paymentDay, "yyyy-MM-dd"), booked.id);
    assert.deepEqual([report.count, report.total, report.cashier], [2, 350000, { cash: 175000, transfer: 0, unknown: 0 }]);
  });

  await t.test("a cash refund after midnight changes only the following day's drawer", async () => {
    const midnight = new Date(2025, 11, 28, 0, 0);
    const receivedAt = subMilliseconds(midnight, 1);
    const visit = await makeBooking(owner.id, owner.serviceTypes[0].id, receivedAt, "COMPLETED", "PAID");
    const original = await prisma.paymentReceipt.create({ data: {
      bookingId: visit.id, source: "MIDTRANS", amount: 175000, receivedAt,
    } });
    await prisma.paymentReceipt.create({ data: {
      bookingId: visit.id, source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt,
    } });
    await prisma.paymentRefund.create({ data: {
      id: randomUUID(), receiptId: original.id, amount: 50000, method: "CASH", refundedAt: midnight,
      reason: "Uji batas hari", recordedByName: owner.name, recordedById: owner.id,
    } });
    const before = await getReceiptReport("2025-12-27", visit.id);
    const after = await getReceiptReport("2025-12-28", visit.id);
    assert.deepEqual([before.count, before.refundCount, before.cashMovement.cashIn, before.cashMovement.cashOut, before.cashMovement.net],
      [2, 0, 175000, 0, 175000]);
    assert.deepEqual([after.count, after.refundCount, after.cashMovement.cashIn, after.cashMovement.cashOut, after.cashMovement.net],
      [0, 1, 0, 50000, -50000]);
    const exported = await download("2025-12-28", "", "cash-summary");
    assert.equal((await exported.text()).trimEnd().split("\r\n")[1], '"2025-12-28",0,50000,-50000,0,0');
  });

  await t.test("receipt pages have a stable order, the local day boundary is exclusive and undated history stays outside the period", async () => {
    const cashier = await makeProvider("paging", null);
    signedIn = { id: cashier.id, role: "STAFF", organizationId: "" };
    try {
      const targetDay = new Date(2026, 0, 15);
      const nextDay = new Date(2026, 0, 16);
      const receiptTimes = [...Array<Date>(26).fill(targetDay), subMilliseconds(nextDay, 1), nextDay, null];
      const bookingIds = receiptTimes.map(() => randomUUID());
      await prisma.booking.createMany({ data: bookingIds.map(id => ({
        id, userId: cashier.id, serviceTypeId: cashier.serviceTypes[0].id,
        date: targetDay, startTime: targetDay, endTime: addHours(targetDay, 1),
        status: "COMPLETED", paymentStatus: "PAID", patientName: "Ledger fixture", patientPhone: "000",
        totalPrice: 100,
      })) });
      await prisma.paymentReceipt.createMany({ data: bookingIds.map((bookingId, i) => ({
        bookingId, amount: 100, source: receiptTimes[i] ? "MANUAL" : "LEGACY", receivedAt: receiptTimes[i],
      })) });
      const first = await getReceiptReport("2026-01-15");
      const last = await getReceiptReport("2026-01-15", "", 999);
      assert.deepEqual([first.page, last.page, first.pageCount, first.count, first.total], [1, 2, 2, 27, 2700]);
      assert.deepEqual([first.rows.length, last.rows.length], [25, 2]);
      assert.equal(first.rows[0].bookingId, bookingIds[26]);
      assert.equal(new Set([...first.rows, ...last.rows].map(row => row.bookingId)).size, 27);
      const sheet = await download("2026-01-15");
      const lines = (await sheet.text()).trimEnd().split("\r\n").slice(1);
      assert.deepEqual(lines.map(line => line.split(",")[0]), [...first.rows, ...last.rows].map(r => `"${r.id}"`));
      assert.equal(lines.reduce((sum, line) => sum + Number(line.split(",").at(-1)), 0), first.total);
      const month = await getReceiptReport("2026-01");
      assert.deepEqual([month.count, month.total], [28, 2800]);
      assert.equal((await getReceiptReport("2026-01-16")).total, 100);
      assert.equal((await getReceiptReport("2026-02-30")).period, "2026-01");
    } finally {
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
    }
  });

  await t.test("the daily CSV requires a session and a valid day and quotes spreadsheet text", async () => {
    try {
      signedIn = null;
      assert.equal((await download("2026-01-01")).status, 401);
      signedIn = { id: other.id, role: "STAFF", organizationId: "" };
      for (const period of ["", "2026-01", "2026-02-30"]) {
        assert.equal((await download(period)).status, 400);
      }
      await prisma.serviceType.update({ where: { id: other.serviceTypes[0].id }, data: { name: ' =1+1, "Terapi"\nlanjutan' } });
      const csv = await (await download("2026-01-01")).text();
      assert.ok(csv.includes(`"' =1+1, ""Terapi""\nlanjutan","Kasir",100000\r\n`));
      assert.ok(csv.includes(outside.id));
      assert.equal(csv.includes(ownerDeposit.id), false);
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
      assert.equal((await (await download("2026-01-01", outside.id)).text()).includes(outside.id), false);
    } finally {
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
    }
  });

  await t.test("an existing session follows the owner's current staff scope after a role change", async () => {
    await prisma.user.update({ where: { id: owner.id }, data: { role: "STAFF" } });
    try {
      const csv = await (await download("2026-01-01")).text();
      assert.ok(csv.includes(ownerDeposit.id));
      assert.equal(csv.includes(deposit.id), false);
      const day = await getReceiptReport("2026-01-01");
      assert.deepEqual(day.rows.map(r => r.bookingId), [ownerDeposit.id]);
    } finally {
      await prisma.user.update({ where: { id: owner.id }, data: { role: "OWNER" } });
    }
  });

  await t.test("the review queue combines reservation filters without crossing staff or organization scopes", async () => {
    const { getBookings, getDashboardStats } = await import("../src/actions/admin-bookings");
    const awaitingReview = await makeBooking(owner.id, owner.serviceTypes[0].id, oldDate, "COMPLETED", "REVIEW");
    await prisma.booking.update({ where: { id: awaitingReview.id }, data: { legacyPaymentReview: true, patientName: "Owner review" } });
    await makeBooking(other.id, other.serviceTypes[0].id, oldDate, "CANCELLED", "REVIEW");
    const missed = await makeBooking(staff.id, serviceId, oldDate, "CANCELLED", "FAILED");
    const foreign = await makeBooking(other.id, other.serviceTypes[0].id, oldDate, "CANCELLED", "FAILED");
    for (const { id } of [missed, foreign]) {
      await prisma.booking.update({ where: { id }, data: {
        patientName: "Missed checkout", paymentGateway: "MIDTRANS", paymentRefId: "private-ref",
        midtransRecoveryChecks: { create: { attempt: 1, scheduledFor: oldDate, startedAt: now,
          finishedAt: now, outcome: "REVIEW", needsReview: true } },
      } });
    }
    const ids = ({ rows }: { rows: { id: string }[] }) => rows.map(row => row.id).sort();
    try {
      signedIn = { id: staff.id, role: "STAFF", organizationId: org.id };
      assert.deepEqual(ids(await getBookings({ reviewOnly: true })), [cancelled.id]);
      assert.deepEqual(ids(await getBookings({ reviewOnly: true, search: "Owner review" })), []);
      assert.equal((await getDashboardStats()).paymentReviewCount, 0);
      const own = (await getBookings({ visitId: missed.id })).rows[0];
      assert.equal(own.id, missed.id);
      assert.equal("midtransRecoveryChecks" in own, false);

      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
      assert.deepEqual(ids(await getBookings({ reviewOnly: true })), [cancelled.id, awaitingReview.id, missed.id].sort());
      assert.equal((await getDashboardStats()).paymentReviewCount, 3);
      const queue = await getBookings({ reviewOnly: true, status: "CANCELLED", search: "Missed checkout" });
      assert.deepEqual(ids(queue), [missed.id]);
      assert.equal(queue.rows[0].midtransRecoveryChecks?.[0].needsReview, true);
      assert.equal(queue.rows[0].amountReceived, 0);
      assert.ok(!JSON.stringify(queue.rows).includes("private-ref"));
      assert.deepEqual(ids(await getBookings({ reviewOnly: true, status: "CANCELLED", search: "fixture" })), [cancelled.id]);
      assert.deepEqual(ids(await getBookings({ reviewOnly: true, status: "CANCELLED", search: "Owner review" })), []);
      assert.ok(ids(await getBookings({})).includes(deposit.id));
    } finally {
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
    }
  });

  await t.test("each receipt keeps its original practitioner and service when the visit moves", async () => {
    const departing = await makeProvider("departing", org.id);
    const replacement = await makeProvider("replacement", org.id);
    const visit = await makeBooking(departing.id, departing.serviceTypes[0].id, nextMonth, "CONFIRMED", "PARTIAL");
    const stamp = new Date(2026, 0, 8, 12);
    const period = format(stamp, "yyyy-MM-dd");
    const dp = await prisma.paymentReceipt.create({ data: { bookingId: visit.id, amount: 175000, source: "MIDTRANS", receivedAt: stamp } });
    await prisma.booking.update({ where: { id: visit.id }, data: { userId: replacement.id, serviceTypeId: replacement.serviceTypes[0].id, totalPrice: 348000 } });
    const balance = await prisma.paymentReceipt.create({ data: { bookingId: visit.id, amount: 175000, source: "MANUAL", cashierMethod: "CASH", receivedAt: stamp } });
    const clinic = await getAnalytics();
    assert.deepEqual([departing, replacement].map(p => clinic.providerPerformance.find(row => row.userId === p.id)?.revenue), [175000, 175000]);
    const clinicReport = await getReceiptReport(period, visit.id);
    assert.equal(clinicReport.total, 350000);
    assert.deepEqual(clinicReport.selectedBooking?.receipts.map(r => r.id).sort(), [dp.id, balance.id].sort());
    const exported = await (await download(period, visit.id)).text();
    assert.ok(exported.split("\r\n").some(line => line.includes(dp.id) && line.includes('"departing"')));
    assert.ok(exported.split("\r\n").some(line => line.includes(balance.id) && line.includes('"replacement"')));
    const { recordRefund, readRecordedRefund } = await import("../src/lib/payment/refunds");
    const refund = { balanceToken: clinicReport.selectedBooking!.balanceToken, requestId: randomUUID(), receiptId: dp.id, amount: 1000, method: "PAYMENT_GATEWAY" as const, reason: "Uji atribusi",
      refundedAt: format(stamp, "yyyy-MM-dd'T'HH:mm") };
    try {
      signedIn = { id: replacement.id, role: "STAFF", organizationId: org.id };
      const received = await getReceiptReport(period, visit.id);
      assert.deepEqual([received.total, received.rows.map(row => row.id)], [175000, [balance.id]]);
      assert.deepEqual(received.selectedBooking?.receipts.map(row => row.id), [balance.id]);
      assert.equal(received.selectedBooking?.excess, null);
      assert.equal(received.selectedBooking?.limitedBalance, true);
      assert.equal((await getAnalytics()).revenue.currentMonth, 175000);
      await assert.rejects(() => recordRefund(replacement.id, refund), /tidak ditemukan/);
      signedIn = { id: departing.id, role: "STAFF", organizationId: org.id };
      const original = await getReceiptReport(period, visit.id);
      assert.deepEqual(original.selectedBooking?.receipts.map(row => row.id), [dp.id]);
      const recorded = await recordRefund(departing.id, refund);
      const lookup = { requestId: recorded, bookingId: visit.id };
      assert.deepEqual(await readRecordedRefund(departing.id, lookup), { state: "recorded", period });
      assert.deepEqual(await readRecordedRefund(replacement.id, lookup), { state: "missing" });
      await prisma.user.update({ where: { id: departing.id }, data: { deactivatedAt: new Date() } });
      await assert.rejects(() => recordRefund(departing.id, refund), /tidak ditemukan/);
      signedIn = { id: owner.id, role: "OWNER", organizationId: org.id };
      const refreshed = await getReceiptReport(period, visit.id);
      await recordRefund(owner.id, { ...refund, balanceToken: refreshed.selectedBooking!.balanceToken, requestId: randomUUID() });
      const after = await prisma.paymentRefund.aggregate({ where: { receiptId: dp.id }, _sum: { amount: true } });
      assert.equal(after._sum.amount, 2000);
      signedIn = { id: replacement.id, role: "STAFF", organizationId: org.id };
      const stale = { ...refund, receiptId: balance.id, requestId: randomUUID(), separateRefund: true };
      await assert.rejects(recordRefund(replacement.id, stale), /Saldo reservasi berubah/);
      const limited = (await getReceiptReport(period, visit.id)).selectedBooking!;
      assert.equal(limited.excess, null);
      assert.deepEqual(limited.receipts.map(r => [r.id, r.refunded]), [[balance.id, 0]]);
      await assert.rejects(recordRefund(replacement.id, { ...stale, balanceToken: limited.balanceToken, separateRefund: false }), /bukti pengembalian/i);
      await recordRefund(replacement.id, { ...stale, balanceToken: limited.balanceToken });
    } finally { signedIn = { id: owner.id, role: "OWNER", organizationId: org.id }; }
  });

  await t.test("deactivation closes public booking and keeps future visits, unpaid balances and both paid receipts", async () => {
    t.mock.method(nextCache, "revalidatePath", () => {});
    const { deactivateStaffAction } = await import("../src/actions/staff");
    const { getBookings } = await import("../src/actions/admin-bookings");
    const { getProviders, getActiveServices, getAvailableSlotsAction, getNearestSlotsAction } = await import("../src/actions/slots");
    const { getBookingByToken, getRescheduleTimes } = await import("../src/actions/booking-manage");
    const { createBookingAction } = await import("../src/actions/booking");
    const unpaid = await makeBooking(staff.id, serviceId, oldDate, "COMPLETED", "UNPAID");
    const paid = await makeBooking(staff.id, serviceId, lastMonth, "COMPLETED", "PAID");
    await prisma.booking.update({ where: { id: paid.id }, data: { totalPrice: 350000, dpAmount: 175000 } });
    await prisma.paymentReceipt.createMany({ data: [
      { bookingId: paid.id, source: "MIDTRANS", amount: 175000, receivedAt: now },
      { bookingId: paid.id, source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: now },
    ] });
    const original = await getReceiptReport("2026-01", paid.id);
    assert.deepEqual([original.count, original.total], [2, 350000]);
    assert.ok((await getProviders()).some(p => p.id === staff.id));
    assert.equal((await deactivateStaffAction(other.id)).success, false);
    assert.equal((await deactivateStaffAction(owner.id)).success, false);
    signedIn = { id: staff.id, organizationId: org.id, role: "STAFF" };
    assert.equal((await deactivateStaffAction(staff.id)).success, false);
    signedIn = { id: owner.id, organizationId: org.id, role: "OWNER" };
    assert.equal((await deactivateStaffAction(staff.id)).success, true);
    assert.equal((await deactivateStaffAction(staff.id)).success, true);
    assert.ok(!(await getProviders()).some(p => p.id === staff.id));
    assert.deepEqual(await getActiveServices(staff.id), []);
    assert.ok((await getAvailableSlotsAction("2026-02-02", serviceId)).error);
    assert.ok((await getNearestSlotsAction(serviceId)).error);
    const request = new FormData();
    for (const [field, value] of Object.entries({ serviceTypeId: serviceId, date: "2026-02-02", startTime: "09:00",
      patientName: "Pasien Simulasi", patientPhone: "080000000000" })) request.set(field, value);
    const creation = await createBookingAction({ success: false, error: null, bookingId: null, summary: null }, request);
    assert.match(creation.error ?? "", /layanan.*tidak tersedia/i);
    const unpaidPortal = await getBookingByToken(unpaid.managementToken);
    assert.deepEqual([unpaidPortal?.paymentStatus, unpaidPortal?.totalPrice, unpaidPortal?.amountReceived], ["UNPAID", 100000, 0]);
    const paidPortal = await getBookingByToken(paid.managementToken);
    assert.deepEqual([paidPortal?.paymentStatus, paidPortal?.amountReceived], ["PAID", 350000]);
    assert.deepEqual(await getReceiptReport("2026-01", paid.id), original);
    const future = await getBookings({ inactiveUpcoming: true });
    assert.deepEqual(future.rows.map(row => row.id), [deposit.id]);
    assert.equal(future.rows[0].canRescheduleAtDesk, false);
    assert.match((await getRescheduleTimes(deposit.managementToken, "2026-02-04", deposit.rescheduleCount)).error ?? "", /nonaktif/i);
    assert.ok((await getBookings({ reviewOnly: true })).rows.some(row => row.id === cancelled.id));
    await assert.rejects(prisma.booking.delete({ where: { id: deposit.id } }), { code: "P2003" });
  });
});
