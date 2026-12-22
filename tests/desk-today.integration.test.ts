import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("Hari ini shows only the current clinic's local day and never changes a reservation", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const now = new Date("2031-01-12T12:00:00+07:00");
  t.mock.timers.enable({ apis: ["Date"], now: +now });
  let actor: { id: string; role: string; organizationId: string | null } | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const mock = new Module(path);
  mock.exports = { auth: async () => actor && { user: actor } };
  loader.cache[path] = mock;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { readDeskToday } = await import("../src/lib/desk-today");
  const { readNotifications } = await import("../src/actions/notifications");
  const { prisma } = await import("../src/lib/prisma");
  assert.equal(await readDeskToday(), null);

  const clinic = await prisma.organization.create({ data: { name: "Klinik Hari Ini", slug: randomUUID() } });
  const soloId = randomUUID();
  t.after(async () => {
    const user = { OR: [{ organizationId: clinic.id }, { id: soloId }] };
    try {
      await prisma.expiredDepositReview.deleteMany({ where: { booking: { user } } });
      await prisma.cashierCancellationReview.deleteMany({ where: { booking: { user } } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { user } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user } } });
      await prisma.booking.deleteMany({ where: { user } });
      await prisma.user.deleteMany({ where: user });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const member = (role: "OWNER" | "RECEPTIONIST" | "STAFF", name: string, solo = false) =>
    prisma.user.create({ data: { role, name, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      ...(solo ? { id: soloId } : { organizationId: clinic.id }) } });
  const owner = await member("OWNER", "Rina");
  const desk = await member("RECEPTIONIST", "Ayu");
  const doctor = await member("STAFF", "Intan");
  const solo = await member("OWNER", "Budi", true);
  const service = await prisma.serviceType.create({ data: { userId: doctor.id, name: "Terapi", duration: 30 } });
  const outside = await prisma.serviceType.create({ data: { userId: solo.id, name: "Praktik lain", duration: 30 } });

  function visit(patientName: string, minutes: number) {
    const startTime = addMinutes(now, minutes);
    return { id: randomUUID(), patientName, patientPhone: "080000000000", patientNotes: "Catatan privat",
      startTime, date: toDatabaseDate(startTime), endTime: addMinutes(startTime, 30),
      userId: doctor.id, serviceTypeId: service.id, totalPrice: 350000 };
  }
  const earlier = Array.from({ length: 26 }, (_, i) => visit("Kemarin", -1500 + i * 30));
  const nextDay = visit("Besok", 720);
  const morning = visit("Lunas", -720); // Midnight in Jakarta is still yesterday in UTC.
  const pending = visit("Menunggu DP", 60);
  const expired = visit("Lewat batas", 90);
  const cancelled = visit("Batal", 120);
  const received = visit("Ada kuitansi", 240);
  const other = visit("Klinik lain", -600);
  const deposit = { paymentGateway: "MIDTRANS", dpAmount: 175000, paymentDueAt: addMinutes(now, 15) };
  await prisma.booking.createMany({ data: [
    ...earlier, { ...pending, ...deposit, paymentRefId: "token-checkout" },
    { ...expired, ...deposit, paymentDueAt: now },
    { ...morning, ...deposit, status: "CONFIRMED", paymentStatus: "PAID" },
    { ...cancelled, status: "CANCELLED" }, { ...visit("Selesai", 150), status: "COMPLETED" },
    { ...visit("Pembayaran penuh", 180), ...deposit, dpAmount: 350000 },
    { ...visit("Manual", 210), dpAmount: 175000 }, { ...received, ...deposit }, nextDay,
    { ...other, userId: solo.id, serviceTypeId: outside.id },
  ] });
  await prisma.paymentReceipt.createMany({ data: [
    { bookingId: morning.id, source: "MIDTRANS", amount: 175000, receivedAt: now },
    { bookingId: morning.id, source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: now },
    // A receipt must suppress the DP prompt even if a legacy status still says UNPAID.
    { bookingId: received.id, source: "MIDTRANS", amount: 175000, receivedAt: now },
  ] });
  await prisma.whatsAppFollowUp.createMany({ data: [...earlier, other, cancelled].map(b =>
    ({ bookingId: b.id, kind: "cancelled" })) });
  const upcoming = await prisma.whatsAppFollowUp.create({ data: { bookingId: nextDay.id, kind: "reminder" } });
  const first = await prisma.whatsAppFollowUp.create({ data: {
    bookingId: morning.id, kind: "confirmed", openedAt: addMinutes(now, -10),
  } });
  const second = await prisma.whatsAppFollowUp.create({ data: {
    bookingId: morning.id, kind: "reminder", openedAt: addMinutes(now, -5),
  } });
  await prisma.whatsAppFollowUp.create({ data: {
    bookingId: pending.id, kind: "received", reviewedAt: now, actorId: desk.id, actorName: desk.name,
    reviewedVisitAt: pending.startTime, reviewedPractitioner: doctor.name, outcome: "manual",
  } });
  await prisma.whatsAppHandlingEvent.createMany({ data: [
    { followUpId: first.id, bookingId: morning.id, kind: first.kind, actorId: desk.id,
      actorName: desk.name, action: "claim", expiresAt: addMinutes(now, 5) },
    { followUpId: second.id, bookingId: morning.id, kind: second.kind, actorId: owner.id,
      actorName: owner.name, action: "claim", expiresAt: now },
  ] });

  actor = doctor;
  assert.equal(await readDeskToday(), null);
  actor = desk;
  const today = await readDeskToday();
  assert.ok(today);
  assert.equal(today.owner, false);
  assert.equal(today.now, +now);
  assert.equal(today.timeZone, "Asia/Jakarta");
  assert.deepEqual(today.visits.map(v => [v.patient, v.pendingDeposit]), [
    ["Lunas", false], ["Menunggu DP", true], ["Pembayaran penuh", false], ["Manual", false], ["Ada kuitansi", false],
  ]);
  assert.deepEqual(today.messages.map(m => [m.patient, m.reminder, m.handler, m.mine, m.expired, m.expiresAt]), [
    ["Lunas", false, desk.name, true, false, +addMinutes(now, 5)], ["Lunas", true, null, false, true, null],
    ["Batal", false, null, false, false, null],
  ]);
  assert.equal(today.otherCount, 27);
  assert.equal(today.handoff, null);
  const shift = await readDeskToday({ previous: 1, upcoming: 1 });
  assert.ok(shift?.handoff);
  assert.deepEqual(shift.visits, today.visits);
  assert.equal(shift.handoff.previous.total, 26);
  assert.equal(shift.handoff.previous.items.length, 25);
  assert.deepEqual(shift.handoff.upcoming.items.map(row => row.id), [upcoming.id]);
  const last = await readDeskToday({ previous: 99, upcoming: 1 });
  assert.equal(last?.handoff?.previous.page, 2);
  assert.equal(last?.handoff?.previous.items.length, 1);
  assert.equal(new Set([...shift.handoff.previous.items, ...last!.handoff!.previous.items].map(m => m.id)).size, 26);
  assert.doesNotMatch(JSON.stringify(shift), /080000000000|Catatan privat|token-checkout|managementToken|paymentRefId|Klinik lain/);
  for (const { id } of [...today.messages, ...shift.handoff.upcoming.items]) {
    assert.ok((await readNotifications({ caseId: id }))?.rows.some(row => row.id === id));
  }
  assert.doesNotMatch(JSON.stringify(today), /080000000000|Catatan privat|token-checkout|managementToken|paymentRefId|Klinik lain/);
  actor = owner;
  const overview = await readDeskToday();
  assert.ok(overview?.owner);
  assert.notEqual(overview.viewer, today.viewer);
  assert.equal(overview.messages[0].mine, false);
  assert.equal(overview.messages[1].mine, false);

  const { closeExpiredDeposit } = await import("../src/lib/payment/overpayment");
  const { recordMidtransPayment } = await import("../src/lib/payment/receipts");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  for (const [dpAmount, offset, marked] of [
    [175000, -2880, false], [350000, 330, false], [0, 4320, false], [175000, 5760, true],
  ] as const) {
    await t.test(`one owner task for expired Midtrans ${dpAmount}, offset ${offset}, marked ${marked}`, async () => {
      const slot = visit("Pembayaran terlambat", offset);
      const { id, managementToken } = await prisma.booking.create({ data: {
        ...slot, ...deposit, dpAmount, paymentDueAt: addMinutes(now, -10), paymentRefId: "private-checkout",
        ...(marked && { depositReviewRequest: { create: {
          requestedById: desk.id, requestedByName: desk.name, organizationId: clinic.id,
        } } }),
      } });
      await expireDepositHolds(prisma, { managementToken });
      const replacement = await prisma.booking.create({ data: {
        ...slot, id: randomUUID(), patientName: "Pengganti", status: "CONFIRMED",
      } });
      const tasks = async (handoff = false) => (await readDeskToday(handoff ? { previous: 1, upcoming: 1 } : undefined))!
        .depositTasks.filter(task => task.id === id);
      actor = owner;
      assert.deepEqual((await tasks()).map(task => task.state), marked ? ["expired"] : []);
      const amount = dpAmount || 350000;
      const paid = () => recordMidtransPayment(id, amount, now);
      await Promise.all([paid(), paid()]);
      const receipts = await prisma.paymentReceipt.findMany({ where: { bookingId: id } });
      assert.deepEqual(receipts.map(r => r.amount), [amount]);
      const check = async (remaining: number) => {
        const rows = await tasks();
        assert.deepEqual(rows.map(task => [task.state, task.today, task.requestedByName, task.refund]), [
          ["late", +slot.startTime >= today.dayStart && +slot.startTime < today.dayEnd, marked ? desk.name : null, { gross: amount, remaining }],
        ]);
        assert.deepEqual(await tasks(true), rows);
        assert.doesNotMatch(JSON.stringify(rows), /Catatan privat|private-checkout|managementToken|receiptId/);
      };
      await check(amount);
      actor = solo;
      assert.deepEqual(await tasks(), []);
      actor = desk;
      assert.deepEqual((await tasks()).map(task => [task.state, task.refund]), marked ? [["late", undefined]] : []);
      actor = owner;
      let remaining = amount;
      for (const part of [100000, amount - 100000]) {
        await prisma.paymentRefund.create({ data: {
          id: randomUUID(), receiptId: receipts[0].id, amount: part, reason: "Pengembalian",
          method: "BANK_TRANSFER", refundedAt: now, recordedById: owner.id, recordedByName: owner.name,
        } });
        remaining -= part;
        await check(remaining);
      }
      await closeExpiredDeposit(id, owner.id, "Dana telah dikembalikan.");
      await Promise.all([paid(), paid()]);
      assert.deepEqual(await tasks(), []);
      assert.deepEqual(await tasks(true), []);
      assert.equal(await prisma.depositReviewRequest.count({ where: { bookingId: id } }), marked ? 1 : 0);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: id } }), 1);
      assert.deepEqual(await prisma.booking.findUnique({ where: { id: replacement.id } }), replacement);
    });
  }

  await t.test("no automatic refund prompt for disputed, missing or mismatched receipts", async () => {
    actor = owner;
    for (const [index, kind] of ["disputed", "missing", "wrong amount", "undated", "legacy"].entries()) {
      const { id } = await prisma.booking.create({ data: {
        ...visit("Periksa transaksi", -4320 - index * 60), ...deposit, status: "CANCELLED", paymentStatus: "REVIEW",
        paymentDueAt: addMinutes(now, -15), paymentExpiredAt: addMinutes(now, -10),
        midtransReviewReason: kind === "disputed" ? "GATEWAY" : "EXPIRED_DEPOSIT",
        legacyPaymentReview: kind === "legacy",
        ...(kind !== "missing" && { receipts: { create: {
          source: "MIDTRANS", amount: kind === "wrong amount" ? 350000 : 175000, receivedAt: kind === "undated" ? null : now,
        } } }),
      } });
      assert.equal((await readDeskToday())!.depositTasks.some(task => task.id === id), false, kind);
    }
  });

  const cancellations = [null, doctor, owner].flatMap(by => ([
    [null, null], ["CASH", null], ["BANK_TRANSFER", null], ["CASH", 175000], ["BANK_TRANSFER", 175000],
    ["CASH", 350000], ["BANK_TRANSFER", 350000], ["CASH", 0],
  ] as const).map(([method, lateAmount]) => ({ by, method, lateAmount })));
  for (const [index, { by, method, lateAmount }] of cancellations.entries()) {
    const late = lateAmount !== null;
    const charged = lateAmount || 350000;
    await t.test(`one ${method ?? "mixed"}${late ? " + late Midtrans " + lateAmount : ""} refund task after cancellation by ${by?.role ?? "patient"}`, async () => {
      const original = visit("Kunjungan dibatalkan", 1440 + 60 * index);
      const marked = (!method || lateAmount === 175000) && by !== owner;
      const booking = await prisma.booking.create({ data: {
        ...original, status: "CANCELLED", paymentStatus: "REVIEW",
        ...(method && !late ? { dpAmount: by === owner ? 350000 : by === doctor ? 175000 : 0 } : {
          ...deposit, dpAmount: lateAmount ?? deposit.dpAmount, paymentRefId: late ? randomUUID() : null,
          midtransReviewReason: by ? "CLINIC_CANCELLED" as const : "PATIENT_CANCELLED" as const,
        }),
        ...(by ? { clinicCancelledAt: now,
          clinicCancelledById: by.id, clinicCancelledByName: by.name, clinicCancelledByRole: by.role }
          : { patientCancelledAt: now, cancelReason: "Dibatalkan oleh pasien melalui portal" }),
        ...(marked && { depositReviewRequest: { create: {
          requestedById: desk.id, requestedByName: desk.name, organizationId: clinic.id,
        } } }),
        receipts: { create: method ? [
          { source: "MANUAL", amount: 350000, receivedAt: now, cashierMethod: method },
        ] : [
          { source: "MANUAL", amount: 175000, receivedAt: now, cashierMethod: "CASH" },
          { source: "MIDTRANS", amount: 175000, receivedAt: now },
        ] },
      }, include: { receipts: true } });
      const tasks = async (handoff = false) => (await readDeskToday(handoff ? { previous: 1, upcoming: 1 } : undefined))!
        .depositTasks.filter(task => task.id === booking.id);
      async function checkDesk(waiting: boolean) {
        actor = desk;
        const rows = await tasks();
        assert.deepEqual(rows.map(task => [task.state, task.showDepositOnly, task.dpAmount, task.refund, task.cashierMethod]),
          marked ? [[waiting ? "cancelledPending" : "cancelled", true, 175000, undefined, undefined]] : []);
        assert.deepEqual(await tasks(true), rows);
        assert.doesNotMatch(JSON.stringify(rows), /amountReceived|paymentRefId|cashierMethod|refund|gross|remaining|Catatan kasir/);
        actor = owner;
      }
      await checkDesk(late);
      actor = solo;
      assert.deepEqual(await tasks(), []);
      actor = owner;
      async function check(remaining: number, gross = 350000) {
        const current = await tasks();
        assert.deepEqual(current.map(task => [task.state, !!task.cancelledByClinic, task.today, task.cashierMethod, task.refund]),
          [["cancelled", !!by, false, gross === 350000 ? method ?? undefined : undefined, { gross, remaining }]]);
        assert.deepEqual(await tasks(true), current);
        assert.doesNotMatch(JSON.stringify(current), /Catatan privat|Catatan kasir|managementToken|receiptId/);
      }
      await check(350000);
      async function refund(source: "MANUAL" | "MIDTRANS", amount: number) {
        await prisma.paymentRefund.create({ data: {
          id: randomUUID(), receiptId: booking.receipts.find(r => r.source === source)!.id, amount,
          reason: "Catatan kasir", method: "BANK_TRANSFER", refundedAt: now, recordedById: owner.id, recordedByName: owner.name,
        } });
      }
      await refund("MANUAL", 100000);
      await check(250000);
      const closedEarlier = late && method === "BANK_TRANSFER";
      if (closedEarlier) {
        await refund("MANUAL", 250000);
        await check(0);
        await closeExpiredDeposit(booking.id, owner.id, "Catatan kasir sebelum DP.");
        assert.deepEqual(await tasks(), []);
        assert.deepEqual(await tasks(true), []);
      }
      const gross = late ? 350000 + charged : 350000;
      if (late) {
        await recordMidtransPayment(booking.id, charged, now);
        booking.receipts.push(await prisma.paymentReceipt.findFirstOrThrow({
          where: { bookingId: booking.id, source: "MIDTRANS" },
        }));
        await checkDesk(false);
        await check(closedEarlier ? charged : charged + 250000, gross);
        await refund("MIDTRANS", charged);
        if (!closedEarlier) await check(250000, gross);
      }
      if (!closedEarlier) {
        await refund(method ? "MANUAL" : "MIDTRANS", 175000);
        await check(75000, gross);
        await refund("MANUAL", 75000);
      }
      await check(0, gross);
      await closeExpiredDeposit(booking.id, owner.id, "Seluruh pengembalian sudah diperiksa.");
      if (late) await recordMidtransPayment(booking.id, charged, now);
      assert.deepEqual(await tasks(), []);
      assert.deepEqual(await tasks(true), []);
    });
  }

  await prisma.user.update({ where: { id: desk.id }, data: { deactivatedAt: now } });
  assert.equal((await readDeskToday())?.messages[0].handler, null);
  actor = desk;
  assert.equal(await readDeskToday(), null);
  actor = solo;
  const personal = await readDeskToday();
  assert.deepEqual(personal?.visits.map(v => v.patient), ["Klinik lain"]);
  assert.deepEqual(personal?.messages.map(m => m.patient), ["Klinik lain"]);
  assert.equal(personal?.otherCount, 0);
  assert.deepEqual(personal?.openings, []);
  assert.equal(personal?.availabilityUnknown, false);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: expired.id } })).status, "PENDING");
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: morning.id } }), 2);
  assert.equal(await prisma.whatsAppHandlingEvent.count({ where: { bookingId: morning.id } }), 2);
});
