import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import nextCache from "next/cache";

test("a practitioner transfer is scoped, auditable and preserves the existing booking and deposit", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const key = randomUUID();
  const clinics = await Promise.all(["main", "foreign"].map(label =>
    prisma.organization.create({ data: { name: label, slug: key + label } })));
  const [clinic, foreign] = clinics;
  const members = { organizationId: { in: clinics.map(c => c.id) } };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.deleteMany({ where: { id: members.organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const day = addDays(startOfDay(new Date()), 5);
  const date = format(day, "yyyy-MM-dd");
  const staff = (name: string, role: "STAFF" | "OWNER" | "RECEPTIONIST", organizationId = clinic.id) =>
    prisma.user.create({ data: { name, role, organizationId, email: key + name + "@example.invalid", hashedPassword: "unused",
      serviceTypes: { create: { name: "Konsultasi", duration: 30, price: 350000, dpPercentage: 50 } },
      dateOverrides: { create: { date: new Date(date), isBlocked: false, startTime: "09:00", endTime: "15:00" } },
    }, include: { serviceTypes: true } });
  const [source, target, owner, desk, outsider] = await Promise.all([
    staff("Intan", "STAFF"), staff("Budi", "STAFF"), staff("Owner", "OWNER"),
    staff("Desk", "RECEPTIONIST"), staff("External", "OWNER", foreign.id),
  ]);
  const replacement = target.serviceTypes[0];
  const visit = async (hour: number, practitioner = source, serviceId = practitioner.serviceTypes[0].id) => {
    const startTime = setHours(day, hour);
    return prisma.booking.create({ data: { userId: practitioner.id, serviceTypeId: serviceId, patientName: "Pasien Simulasi",
      patientPhone: "080000000000", date: new Date(date), startTime, endTime: addMinutes(startTime, 30),
      status: "CONFIRMED", paymentStatus: "PARTIAL", dpAmount: 175000, totalPrice: 350000 } });
  };
  const original = await visit(9);
  await visit(10, target);
  await prisma.paymentReceipt.create({ data: { bookingId: original.id, amount: 175000, source: "MIDTRANS", receivedAt: new Date() } });
  await prisma.user.update({ where: { id: source.id }, data: { deactivatedAt: new Date() } });
  const before = await prisma.paymentReceipt.findMany({ where: { bookingId: original.id } });
  let actor = desk;
  const requireFromTest = createRequire(__filename);
  const authPath = requireFromTest.resolve("../src/lib/auth");
  const previous = requireFromTest.cache[authPath];
  const auth = new Module(authPath);
  auth.exports = { auth: async () => ({ user: { id: actor.id, role: actor.role, organizationId: actor.organizationId } }) };
  requireFromTest.cache[authPath] = auth;
  t.after(() => { if (previous) requireFromTest.cache[authPath] = previous; else delete requireFromTest.cache[authPath]; });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { getTransferOptions, getTransferTimes, transferBooking } = await import("../src/actions/booking-transfer");
  const request = { bookingId: original.id, displayedStart: original.startTime.toISOString(), displayedProviderId: source.id,
    serviceId: replacement.id, date, time: "11:00", patientAgreed: true, requestId: randomUUID() };

  const options = await getTransferOptions(original.id, request.displayedStart);
  assert.equal(options.error, null);
  assert.deepEqual(options.options.map(p => p.providerName).sort(), [owner.name, target.name].sort());
  const slots = await getTransferTimes(original.id, request.displayedStart, replacement.id, date);
  assert.equal(slots.error, null);
  assert.ok(slots.times.includes("09:00") && slots.times.includes("11:00") && !slots.times.includes("10:00"));
  for (const invalid of [
    { ...request, time: "10:00" }, { ...request, patientAgreed: false },
    { ...request, serviceId: outsider.serviceTypes[0].id }, { ...request, displayedProviderId: outsider.id },
  ]) assert.equal((await transferBooking(invalid)).success, false);
  for (const unauthorized of [outsider, target]) {
    actor = unauthorized;
    assert.equal((await getTransferOptions(original.id, request.displayedStart)).options.length, 0);
    assert.equal((await transferBooking(request)).success, false);
  }
  actor = desk;
  await prisma.serviceType.update({ where: { id: replacement.id }, data: { price: 400000 } });
  assert.equal((await transferBooking(request)).success, false);
  await prisma.serviceType.update({ where: { id: replacement.id }, data: { price: 350000 } });
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: original.id } }), original);
  assert.equal(await prisma.bookingTransfer.count({ where: { bookingId: original.id } }), 0);

  const results = await Promise.all([transferBooking(request), transferBooking(request)]);
  assert.ok(results.every(r => r.success), JSON.stringify(results));
  assert.equal((await transferBooking({ ...request, time: "11:30" })).success, false);
  const moved = await prisma.booking.findUniqueOrThrow({ where: { id: original.id }, include: { transfers: true } });
  assert.deepEqual([moved.userId, moved.serviceTypeId, moved.managementToken, moved.paymentStatus, moved.totalPrice, moved.dpAmount],
    [target.id, replacement.id, original.managementToken, "PARTIAL", 350000, 175000]);
  assert.deepEqual(await prisma.paymentReceipt.findMany({ where: { bookingId: original.id } }), before);
  assert.equal(moved.calendarUid, original.calendarUid);
  assert.equal(moved.rescheduleCount, original.rescheduleCount + 1);
  assert.equal(moved.rescheduleCount - moved.deskRescheduleCount, 0);
  assert.equal(moved.transfers.length, 1);
  assert.equal(moved.transfers[0].previousCalendarNeedsReview, true);
  assert.deepEqual([moved.transfers[0].fromProviderName, moved.transfers[0].toProviderName, moved.transfers[0].recordedById,
    moved.transfers[0].patientAgreed, moved.transfers[0].oldStart, moved.transfers[0].newStart],
    [source.name, target.name, desk.id, true, original.startTime, setHours(day, 11)]);

  actor = owner;
  const simultaneous = await Promise.all([visit(12), visit(13)]);
  const contenders = await Promise.all(simultaneous.map(v => transferBooking({ ...request, bookingId: v.id,
    displayedStart: v.startTime.toISOString(), time: "12:30", requestId: randomUUID() })));
  assert.equal(contenders.filter(r => r.success).length, 1);
  assert.equal(await prisma.bookingTransfer.count({ where: { bookingId: { in: simultaneous.map(v => v.id) } } }), 1);

  await t.test("a same-time virtual transfer replaces the private meeting and reschedules one reminder", async () => {
    const { dispatchNextBookingLifecycle } = await import("../src/lib/booking-lifecycle-queue");
    await prisma.organization.update({ where: { id: clinic.id }, data: { whatsappRemindersEnabled: true,
      multiwaUrl: "https://gateway.example.invalid", multiwaApiKey: "test-only", multiwaSessionId: "simulation" } });
    const [sourceVirtual, targetVirtual] = await Promise.all([source, target].map(practitioner =>
      prisma.serviceType.create({ data: { userId: practitioner.id, name: "Kontrol daring", duration: 30,
        price: 350000, dpPercentage: 50, isVirtual: true } })));
    const virtual = await visit(14, source, sourceVirtual.id);
    const oldEvent = randomUUID().replaceAll("-", "");
    const newGrant = randomUUID();
    await prisma.booking.update({ where: { id: virtual.id }, data: { meetingUrl: "https://meet.google.com/old-meeting",
      googleEventId: oldEvent, googleEventGrantId: randomUUID(), whatsappReminderOptIn: true } });
    await prisma.paymentReceipt.create({ data: { bookingId: virtual.id, amount: 175000, source: "MIDTRANS", receivedAt: new Date() } });
    const sameTime = { ...request, bookingId: virtual.id, displayedStart: virtual.startTime.toISOString(),
      serviceId: targetVirtual.id, requestId: randomUUID(), time: "14:00" };
    assert.deepEqual((await getTransferOptions(virtual.id, sameTime.displayedStart)).options, []);
    assert.equal((await transferBooking(sameTime)).success, false);
    await prisma.user.update({ where: { id: target.id }, data: { googleCalendarGrantId: newGrant } });
    await prisma.booking.update({ where: { id: virtual.id }, data: { paymentStatus: "REVIEW" } });
    assert.match((await getTransferOptions(virtual.id, sameTime.displayedStart)).error ?? "", /pembayaran/);
    assert.match((await transferBooking(sameTime)).error ?? "", /pembayaran/);
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: virtual.id } })).meetingUrl,
      "https://meet.google.com/old-meeting");
    await prisma.booking.update({ where: { id: virtual.id }, data: { paymentStatus: "PARTIAL" } });
    assert.deepEqual(await transferBooking(sameTime), { success: true, error: null });
    const pending = await prisma.booking.findUniqueOrThrow({ where: { id: virtual.id },
      include: { transfers: true, whatsappReminder: true } });
    assert.equal(pending.status, "PENDING");
    assert.equal(pending.confirmationRequested, true);
    assert.equal(pending.googleEventGrantId, newGrant);
    assert.notEqual(pending.googleEventId, oldEvent);
    assert.equal(pending.meetingUrl, null);
    assert.equal(pending.whatsappReminder?.status, "CANCELLED");
    assert.equal(pending.transfers[0].previousCalendarNeedsReview, true);
    assert.equal(pending.calendarUid, virtual.calendarUid);
    assert.equal(pending.rescheduleCount, virtual.rescheduleCount + 1);
    const newMeeting = "https://meet.google.com/new-meeting";
    const events: string[] = [];
    const recipients: string[] = [];
    for (let i = 0; i < 5; i++) {
      if (!await dispatchNextBookingLifecycle({
        calendar: async input => {
          events.push([input.operation, input.userId, input.grantId, input.eventId].join("/"));
          return { meetingUrl: newMeeting };
        },
        whatsapp: async (kind, info) => { recipients.push([kind, info.providerName].join("/")); },
      }, virtual.id)) break;
    }
    assert.deepEqual(events, [["upsert", target.id, newGrant, pending.googleEventId].join("/")]);
    assert.deepEqual(recipients, ["confirmed/" + target.name]);
    const confirmed = await prisma.booking.findUniqueOrThrow({ where: { id: virtual.id },
      include: { receipts: true, whatsappReminder: true, transfers: true } });
    assert.equal(confirmed.meetingUrl, newMeeting);
    assert.equal(confirmed.status, "CONFIRMED");
    assert.equal(confirmed.whatsappReminder?.status, "SCHEDULED");
    assert.equal(confirmed.whatsappReminderOrganizationId, clinic.id);
    assert.deepEqual(confirmed.receipts.map(receipt => receipt.amount), [175000]);
    assert.equal(confirmed.transfers.length, 1);
  });
});
