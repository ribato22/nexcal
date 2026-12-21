import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import nextCache from "next/cache";
import { toDatabaseDate } from "../src/lib/booking-date";
import { duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("a waitlist does not reserve a slot until an authorized staff member confirms the patient's agreement", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { prisma } = await import("../src/lib/prisma");
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const auth = new Module(path);
  let actorId: string | null = null;
  auth.exports = { auth: async () => actorId ? { user: { id: actorId } } : null };
  loader.cache[path] = auth;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { readWaitlist, addToWaitlist, removeFromWaitlist, bookFromWaitlist, waitlistTimes,
    updateWaitlistContact, resolveWaitlistPhone } = await import("../src/actions/waitlist");

  const [clinic, other] = await Promise.all(["Melati", "Klinik lain"].map(name =>
    prisma.organization.create({ data: { name, slug: randomUUID() } })));
  t.after(async () => {
    const organizationId = { in: [clinic.id, other.id] };
    try {
      await prisma.waitlistEntry.deleteMany({ where: { organizationId } });
      const bookings = { user: { organizationId } };
      await prisma.expiredDepositReview.deleteMany({ where: { booking: bookings } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: bookings } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
      await prisma.booking.deleteMany({ where: { user: { organizationId } } });
      await prisma.user.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const user = (role: "OWNER" | "RECEPTIONIST" | "STAFF", organizationId = clinic.id) =>
    prisma.user.create({ data: { name: role, email: randomUUID() + "@example.invalid", role, organizationId, hashedPassword: "unused" } });
  const [owner, desk, doctor, otherDesk, temporary] = await Promise.all([
    user("OWNER"), user("RECEPTIONIST"), user("STAFF"), user("RECEPTIONIST", other.id), user("RECEPTIONIST"),
  ]);
  const day = addDays(startOfDay(new Date()), 3);
  const service = await prisma.serviceType.create({ data: {
    userId: doctor.id, name: "Pemeriksaan", duration: 30, price: 350000, dpPercentage: 50,
  } });
  await prisma.schedule.create({ data: { userId: doctor.id, dayOfWeek: day.getDay(), startTime: "09:00", endTime: "11:00" } });
  const visit = {
    userId: doctor.id, serviceTypeId: service.id, date: toDatabaseDate(day), startTime: setHours(day, 9),
    endTime: addMinutes(setHours(day, 9), 30), patientName: "Pasien pertama", patientPhone: "0000000000",
  };
  const first = await prisma.booking.create({ data: { ...visit, status: "CONFIRMED" } });
  const request = { serviceTypeId: service.id, date: format(day, "yyyy-MM-dd"), startTime: "09:00",
    patientName: "Ayu Simulasi", patientPhone: "0812 3456 7801" };
  actorId = desk.id;
  const queue = async () => (await readWaitlist())!.entries;
  await t.test("the desk cannot store a bare international number as an Indonesian contact", async () => {
    assert.equal((await addToWaitlist({ ...request, patientPhone: "81 90-1234-5678" })).success, false);
    assert.equal(await prisma.waitlistEntry.count({ where: { serviceTypeId: service.id } }), 0);
  });
  await t.test("retiring a service preserves its queue when a different service took the time", async () => {
    const { deleteServiceAction } = await import("../src/actions/service-actions");
    const otherService = await prisma.serviceType.create({ data: {
      userId: doctor.id, name: "Layanan kedua", duration: 30,
    } });
    assert.ok((await addToWaitlist({ ...request, serviceTypeId: otherService.id })).success);
    const [waiting] = await queue();
    assert.equal(waiting.state, "waiting");
    actorId = doctor.id;
    assert.ok((await deleteServiceAction(otherService.id)).success);
    actorId = desk.id;
    const [retained] = await queue();
    assert.equal(retained?.id, waiting.id);
    assert.equal(retained.state, "inactive");
    // A concurrent hard delete based on a stale count must not cascade into the queue.
    await assert.rejects(prisma.serviceType.delete({ where: { id: otherService.id } }), { code: "P2003" });
    assert.ok((await removeFromWaitlist(waiting.id)).success);
    actorId = doctor.id;
    assert.ok((await deleteServiceAction(otherService.id)).success);
    assert.equal(await prisma.serviceType.findUnique({ where: { id: otherService.id } }), null);
    actorId = desk.id;
  });
  const attempts = await Promise.all([addToWaitlist(request), addToWaitlist({ ...request, patientPhone: "+6281234567801" })]);
  assert.equal(attempts.filter(result => result.success).length, 1);
  const [entry] = await queue();
  assert.equal(entry.state, "waiting");
  assert.equal(entry.patientName, request.patientName);
  assert.equal(await prisma.booking.count({ where: { userId: doctor.id } }), 1);
  const booking = { entryId: entry.id, revision: null as string | null, patientAgreed: true, expectedPrice: service.price,
    expectedServiceName: service.name, expectedProviderName: doctor.name,
    expectedDuration: service.duration, expectedProviderId: doctor.id };
  await t.test("reject free, past, invalid times and attempts to reserve an occupied slot", async () => {
    for (const override of [{ startTime: "09:30" }, { startTime: "09:12" }, { date: "2000-01-01" },
      { date: "2028-02-31" }, { patientPhone: "123" }, { patientName: " " }]) {
      assert.equal((await addToWaitlist({ ...request, ...override })).success, false);
    }
    assert.equal((await bookFromWaitlist(booking)).success, false);
    assert.equal((await queue()).length, 1);
    assert.deepEqual(await prisma.booking.findUnique({ where: { id: first.id } }), first);
  });
  await t.test("no cross-clinic, practitioner, deactivated or anonymous access", async () => {
    actorId = temporary.id;
    assert.equal((await duringStaffDeactivation(prisma, temporary.id, () => removeFromWaitlist(entry.id))).success, false);
    for (actorId of [null, doctor.id, otherDesk.id, temporary.id]) {
      assert.equal((await readWaitlist())?.entries.length ?? 0, 0);
      assert.equal((await waitlistTimes(service.id, request.date)).success, false);
      assert.equal((await addToWaitlist({ ...request, patientPhone: "081234567802" })).success, false);
      assert.equal((await bookFromWaitlist(booking)).success, false);
      assert.equal((await removeFromWaitlist(entry.id)).success, false);
    }
  });
  actorId = owner.id;
  const second = { ...request, patientName: "Bima Simulasi", patientPhone: "081234567802" };
  assert.equal((await addToWaitlist(second)).success, true);
  const cancelled = await prisma.booking.update({ where: { id: first.id }, data: { status: "CANCELLED" } });
  const claim = (entryId: string, revision: string | null = null) =>
    updateWaitlistContact({ entryId, revision, action: "claim" });
  await t.test("only one handler can contact a patient, including from another service at the same time", async () => {
    assert.equal((await bookFromWaitlist(booking)).success, false, "consent alone cannot bypass contact ownership");
    const [head, next] = await queue();
    assert.equal(head.patientPhone.includes("628123"), false);
    assert.equal((await claim(next.id)).success, false);
    const parallel = await prisma.serviceType.create({ data: { userId: doctor.id, name: "Kontrol", duration: 60 } });
    const adjacent = await prisma.waitlistEntry.create({ data: { organizationId: clinic.id, serviceTypeId: parallel.id,
      patientName: "Siti", patientPhone: "+6281200000122", startTime: visit.startTime } });
    const claims = await Promise.all([claim(head.id), claim(head.id)]);
    assert.equal(claims.filter(r => r.success).length, 1);
    assert.equal((await claim(adjacent.id)).success, false);
    const owned = (await queue()).find(e => e.id === head.id)!;
    assert.equal(owned.contact?.mine, true);
    assert.ok(!owned.patientPhone.includes("628123"));
    assert.ok(owned.revision);
    assert.equal((await queue()).find(e => e.id === adjacent.id)?.contact?.otherEntry, true);
    const args = { entryId: head.id, revision: owned.revision };
    assert.deepEqual(await resolveWaitlistPhone(args), { success: true, phone: "+6281234567801" });
    for (actorId of [otherDesk.id, doctor.id, temporary.id, desk.id]) {
      assert.equal((await resolveWaitlistPhone(args)).success, false);
      assert.equal((await claim(head.id, owned.revision)).success, false);
      assert.equal((await updateWaitlistContact({ ...args, action: "release" })).success, false);
      assert.equal((await removeFromWaitlist(head.id, owned.revision)).success, false);
      assert.equal((await bookFromWaitlist({ ...booking, ...args })).success, false);
    }
    const view = await readWaitlist();
    assert.equal(view?.entries.find(e => e.id === head.id)?.contact?.mine, false);
    assert.ok(!JSON.stringify(view).includes("6281234567801"));
    actorId = owner.id;
    assert.ok((await updateWaitlistContact({ ...args, action: "wait" })).success);
    assert.equal((await bookFromWaitlist({ ...booking, ...args })).success, false);
    const pending = (await queue()).find(e => e.id === head.id)!;
    assert.equal(pending.contact?.waiting, true);
    assert.ok(pending.revision);
    assert.equal((await updateWaitlistContact({ ...args, revision: pending.revision, action: "wait" })).success, false);
    await prisma.waitlistEvent.update({ where: { id: pending.revision }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await bookFromWaitlist({ ...booking, revision: pending.revision })).success, false);
    actorId = desk.id;
    assert.equal((await queue()).find(e => e.id === head.id)?.takeover, true);
    assert.ok((await claim(head.id, pending.revision)).success);
    const taken = (await queue()).find(e => e.id === head.id)!;
    assert.ok(taken.contact?.mine);
    actorId = owner.id;
    assert.equal((await updateWaitlistContact({ ...args, revision: pending.revision, action: "decline" })).success, false);
    assert.equal((await removeFromWaitlist(head.id, pending.revision)).success, false);
    actorId = desk.id;
    assert.ok((await updateWaitlistContact({ ...args, revision: taken.revision, action: "release" })).success);
    assert.ok((await removeFromWaitlist(adjacent.id)).success);
    actorId = owner.id;
    const released = (await queue())[0];
    assert.ok((await claim(head.id, released.revision)).success);
    booking.revision = (await queue())[0].revision;
    assert.notEqual(booking.revision, args.revision);
    assert.equal((await resolveWaitlistPhone(args)).success, false);
    assert.equal((await bookFromWaitlist({ ...booking, ...args })).success, false);
    assert.equal(await prisma.booking.count({ where: { userId: doctor.id, status: "CONFIRMED" } }), 0);
  });
  await t.test("changing a buffer after adjacent claims pauses calls and confirmation until one handler releases", async () => {
    const other = await prisma.waitlistEntry.create({ data: { organizationId: clinic.id, serviceTypeId: service.id,
      patientName: "Ali", patientPhone: "+6281200000129", startTime: addMinutes(visit.startTime, 30) } });
    actorId = desk.id;
    assert.ok((await claim(other.id)).success);
    const { revision } = (await queue()).find(row => row.id === other.id)!;
    await prisma.serviceType.update({ where: { id: service.id }, data: { bufferTime: 15 } });
    const contacts = (await queue()).filter(row => row.id === other.id || row.id === entry.id);
    assert.deepEqual(contacts.map(row => row.state), ["overlap", "overlap"]);
    assert.equal((await resolveWaitlistPhone({ entryId: other.id, revision })).success, false);
    actorId = owner.id;
    assert.equal((await bookFromWaitlist(booking)).success, false);
    actorId = desk.id;
    assert.ok((await updateWaitlistContact({ entryId: other.id, revision, action: "release" })).success);
    assert.ok((await removeFromWaitlist(other.id, (await queue()).find(row => row.id === other.id)!.revision)).success);
    await prisma.serviceType.update({ where: { id: service.id }, data: { bufferTime: 0 } });
    actorId = owner.id;
  });
  await t.test("a cancellation makes time available but does not create a booking, stale offers need consent again", async () => {
    const [head, next] = await queue();
    assert.deepEqual([head.id, head.state, next.state], [entry.id, "available", "queued"]);
    assert.equal((await bookFromWaitlist({ ...booking, entryId: next.id })).success, false);
    assert.equal((await bookFromWaitlist({ ...booking, patientAgreed: false })).success, false);
    assert.equal((await bookFromWaitlist({ ...booking, expectedPrice: 0 })).success, false);
    assert.equal((await bookFromWaitlist({ ...booking, expectedDuration: 60 })).success, false);
    await prisma.serviceType.update({ where: { id: service.id }, data: { name: "Layanan lain" } });
    assert.equal((await bookFromWaitlist(booking)).success, false);
    await prisma.serviceType.update({ where: { id: service.id }, data: { name: service.name } });
    assert.equal((await bookFromWaitlist({ ...booking, expectedProviderName: "Praktisi lain" })).success, false);
    assert.equal(await prisma.booking.count({ where: { userId: doctor.id } }), 1);
    await prisma.dateOverride.create({ data: { userId: doctor.id, date: visit.date, isBlocked: true } });
    assert.equal((await bookFromWaitlist(booking)).success, false);
    await prisma.dateOverride.deleteMany({ where: { userId: doctor.id } });
    const holder = await prisma.booking.create({ data: { ...visit, status: "CONFIRMED" } });
    assert.equal((await bookFromWaitlist(booking)).success, false);
    assert.equal((await resolveWaitlistPhone(booking)).success, false);
    assert.equal((await queue())[0].id, entry.id);
    assert.deepEqual(await prisma.booking.findUnique({ where: { id: holder.id } }), holder);
    await prisma.booking.delete({ where: { id: holder.id } });
  });
  await t.test("two confirmation attempts allocate once without touching other patients or posting money", async () => {
    const results = await Promise.all([bookFromWaitlist(booking), bookFromWaitlist(booking)]);
    assert.equal(results.filter(r => r.success).length, 1);
    assert.equal(await prisma.waitlistEvent.count({ where: { entryId: entry.id, kind: "BOOKED" } }), 1);
    assert.ok((await readWaitlist())?.history.some(e => e.label.includes("Setuju")));
    const booked = await prisma.booking.findMany({ where: { userId: doctor.id, status: "CONFIRMED" }, include: { receipts: true } });
    assert.equal(booked.length, 1);
    const [created] = booked;
    assert.equal(created.deskCreatedById, owner.id);
    assert.ok(created.deskAgreedAt);
    assert.deepEqual([created.patientName, created.startTime, created.endTime, created.totalPrice, created.paymentStatus,
      created.paymentGateway, created.receipts], [request.patientName, visit.startTime, visit.endTime, 350000, "UNPAID", null, []]);
    assert.deepEqual(await prisma.booking.findUnique({ where: { id: first.id } }), cancelled);
    const [remaining] = await queue();
    assert.deepEqual([remaining.patientName, remaining.state], [second.patientName, "waiting"]);
    assert.equal((await bookFromWaitlist({ ...booking, entryId: remaining.id })).success, false);
    assert.equal((await removeFromWaitlist(remaining.id)).success, true);
    assert.equal((await removeFromWaitlist(remaining.id)).success, false);
    assert.equal((await queue()).length, 0);
    assert.equal((await addToWaitlist(second)).success, true);
    const [again] = await queue();
    assert.notEqual(again.id, remaining.id);
    assert.equal((await removeFromWaitlist(remaining.id)).success, false);
    assert.equal((await removeFromWaitlist(again.id)).success, true);
  });
  await t.test("a late deposit and its replay stay with the expired hold after a waitlist booking takes the slot", async () => {
    const { joinPublicWaitlist } = await import("../src/actions/public-waitlist");
    const { recordMidtransPayment } = await import("../src/lib/payment/receipts");
    const { readRefundBalance, recordRefund } = await import("../src/lib/payment/refunds");
    const { closeExpiredDeposit } = await import("../src/lib/payment/overpayment");
    const startTime = setHours(day, 10);
    const original = await prisma.booking.create({ data: {
      ...visit, startTime, endTime: addMinutes(startTime, 30), totalPrice: 350000, dpAmount: 175000,
      paymentGateway: "MIDTRANS", paymentDueAt: addMinutes(new Date(), 30),
    } });
    const input = { ...request, startTime: "10:00", consent: true };
    assert.deepEqual(await joinPublicWaitlist(input), { success: true });
    await prisma.booking.update({ where: { id: original.id }, data: { paymentDueAt: addMinutes(new Date(), -2) } });
    actorId = desk.id;
    const [waiting] = await queue();
    assert.equal(waiting.state, "available");
    assert.ok((await claim(waiting.id)).success);
    assert.equal((await bookFromWaitlist({ ...booking, entryId: waiting.id, revision: (await queue())[0].revision })).success, true);
    const active = () => prisma.booking.findMany({
      where: { userId: doctor.id, startTime, status: "CONFIRMED" }, include: { receipts: true },
    });
    const replacement = await active();
    assert.equal(replacement.length, 1);
    assert.equal(replacement[0].patientName, input.patientName);
    assert.equal(replacement[0].paymentStatus, "UNPAID");
    assert.deepEqual(replacement[0].receipts, []);
    const received = new Date();
    await recordMidtransPayment(original.id, 175000, received);
    const receipt = await prisma.paymentReceipt.findFirstOrThrow({ where: { bookingId: original.id } });
    await recordRefund(owner.id, {
      requestId: randomUUID(), receiptId: receipt.id, amount: 175000, method: "BANK_TRANSFER",
      reason: "Pengembalian DP", balanceToken: (await readRefundBalance(prisma, original.id)).balanceToken,
      refundedAt: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
    });
    await closeExpiredDeposit(original.id, owner.id, "Pengembalian sesuai mutasi bank.");
    await recordMidtransPayment(original.id, 175000, received);
    const settled = await prisma.booking.findUniqueOrThrow({ where: { id: original.id }, include: {
      expiredDepositReview: true, receipts: { include: { refunds: true } },
    } });
    assert.equal(settled.status, "CANCELLED");
    assert.equal(settled.paymentStatus, "REFUNDED");
    assert.ok(settled.expiredDepositReview);
    assert.deepEqual(settled.receipts.map(r => [r.amount, r.refunds.map(f => f.amount)]), [[175000, [175000]]]);
    assert.deepEqual(await active(), replacement);
    assert.equal((await queue()).length, 0);
    actorId = owner.id;
  });
  await t.test("declining a slot promotes only the next patient, even when they are on different pages", async () => {
    const nextDay = addDays(day, 7);
    const holder = await prisma.booking.create({ data: {
      ...visit, date: toDatabaseDate(nextDay), startTime: setHours(nextDay, 9),
      endTime: addMinutes(setHours(nextDay, 9), 30), status: "CONFIRMED",
    } });
    const date = format(nextDay, "yyyy-MM-dd");
    assert.deepEqual(await waitlistTimes(service.id, date), { success: true, times: ["09:00"] });
    for (let i = 0; i < 21; i++) {
      assert.equal((await addToWaitlist({ ...request, date, patientPhone: "0812345678" + (10 + i) })).success, true);
    }
    await prisma.booking.update({ where: { id: holder.id }, data: { status: "CANCELLED" } });
    const [head, next] = await queue();
    const [last] = (await readWaitlist(2))!.entries;
    assert.equal(last.state, "queued");
    assert.equal((await bookFromWaitlist({ ...booking, entryId: last.id })).success, false);
    assert.ok((await claim(head.id)).success);
    assert.ok((await updateWaitlistContact({ entryId: head.id, revision: (await queue())[0].revision, action: "decline" })).success);
    assert.equal((await bookFromWaitlist({ ...booking, entryId: head.id })).success, false);
    const [promoted] = await queue();
    assert.deepEqual([promoted.id, promoted.state], [next.id, "available"]);
    assert.ok((await claim(next.id)).success);
    assert.equal((await bookFromWaitlist({ ...booking, entryId: next.id, revision: (await queue())[0].revision })).success, true);
    assert.ok((await queue()).every(r => r.state === "waiting"));
  });
});
