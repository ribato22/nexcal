import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { reconcileBookingCalendar } from "../src/lib/gcal";
import type { sendLifecycleWhatsApp } from "../src/lib/whatsapp";

test("durable booking lifecycle coalesces changes, recovers leases and separates delivery channels", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { dispatchNextBookingLifecycle: dispatch, queueBookingReceived, retryBookingLifecycle: retry } =
    await import("../src/lib/booking-lifecycle-queue");
  const { recordMidtransPayment, applyMidtransStatus } = await import("../src/lib/payment/receipts");
  const { WhatsAppDeliveryUncertainError } = await import("../src/lib/whatsapp");
  const oldDisabled = process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED;
  delete process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED;
  const grantId = randomUUID();
  const user = await prisma.user.create({ data: {
    email: randomUUID() + "@example.invalid", name: "Test", hashedPassword: "unused", googleCalendarGrantId: grantId,
    serviceTypes: { create: [{ name: "Online", duration: 30, isVirtual: true }, { name: "Onsite", duration: 30 }] },
  }, include: { serviceTypes: true } });
  const scope = { userId: user.id };
  t.after(async () => {
    if (oldDisabled === undefined) delete process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED;
    else process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED = oldDisabled;
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: scope } });
      await prisma.user.delete({ where: { id: user.id } });
    } finally { await prisma.$disconnect(); }
  });
  let slot = 0;
  function create(virtual = true, paid = false, status: "PENDING" | "CONFIRMED" = "PENDING") {
    const startTime = new Date(Date.UTC(2031, 0, ++slot, 10));
    return prisma.booking.create({ data: {
      ...scope, serviceTypeId: user.serviceTypes.find(s => s.isVirtual === virtual)!.id, status,
      date: startTime, startTime, endTime: new Date(+startTime + 1800000), patientName: "Test", patientPhone: "080000000000",
      totalPrice: paid ? 350000 : 0, dpAmount: paid ? 175000 : 0, paymentGateway: paid ? "MIDTRANS" : null,
    } });
  }
  const meet = "https://meet.google.com/abc-defg-hij";
  function recorder() {
    const events: Parameters<typeof reconcileBookingCalendar>[0][] = [];
    const messages: Parameters<typeof sendLifecycleWhatsApp>[] = [];
    const delivery = {
      calendar: async (input: Parameters<typeof reconcileBookingCalendar>[0]) => {
        events.push(input);
        return { meetingUrl: input.isVirtual && input.operation === "upsert" ? meet : null };
      },
      whatsapp: async (...args: Parameters<typeof sendLifecycleWhatsApp>) => { messages.push(args); },
    };
    return { delivery, events, messages };
  }
  function job(bookingId: string, channel: string) {
    return prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: { bookingId, channel } } });
  }
  function read(id: string) {
    return prisma.booking.findUniqueOrThrow({ where: { id }, include: { receipts: true } });
  }
  function move(id: string, to: Date) {
    return prisma.booking.update({ where: { id }, data: { startTime: to, endTime: new Date(+to + 1800000) } });
  }
  async function drain(delivery: ReturnType<typeof recorder>["delivery"], bookingId: string) {
    for (let i = 0; i < 10; i++) if (!await dispatch(delivery, bookingId)) return;
    assert.fail("queue did not drain");
  }

  await t.test("paid virtual confirmation reuses one Google identity across retries, moves and cancellation", async () => {
    const b = await create(true, true);
    const { delivery, events, messages } = recorder();
    await Promise.all([1, 2].map(() => recordMidtransPayment(b.id, 175000, new Date())));
    assert.equal((await read(b.id)).status, "PENDING");
    await dispatch({ ...delivery, calendar: async () => ({ meetingUrl: null }) }, b.id);
    assert.equal((await read(b.id)).meetingUrl, null);
    assert.equal((await job(b.id, "calendar")).state, "pending");
    assert.equal(messages.length, 0);
    const scheduled = new Date(+b.startTime + 3600000);
    await move(b.id, scheduled);
    await drain(delivery, b.id);
    const confirmed = await read(b.id);
    assert.equal(confirmed.receipts.length, 1);
    assert.equal(confirmed.paymentStatus, "PARTIAL");
    assert.equal(confirmed.status, "CONFIRMED");
    assert.equal(confirmed.confirmationRequested, false);
    assert.equal(confirmed.meetingUrl, meet);
    assert.deepEqual(messages.map(([kind]) => kind), ["confirmed"]);
    assert.equal(+messages[0][1].date, +scheduled);
    assert.equal(messages[0][1].isVirtual, true);
    const later = new Date(+scheduled + 3600000);
    await move(b.id, later);
    await drain(delivery, b.id);
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    await drain(delivery, b.id);
    assert.deepEqual(events.map(e => [e.operation, e.eventId, e.grantId]), [
      ["upsert", confirmed.googleEventId, grantId], ["upsert", confirmed.googleEventId, grantId], ["delete", confirmed.googleEventId, grantId],
    ]);
    assert.deepEqual(messages.map(([kind]) => kind), ["confirmed", "rescheduled", "cancelled"]);
    assert.equal((await read(b.id)).meetingUrl, null);
  });

  await t.test("latest intent supersedes a virtual call already in flight", async () => {
    for (const change of ["reschedule", "cancel", "review"] as const) {
      const b = await create(true, true);
      const { delivery, events, messages } = recorder();
      await recordMidtransPayment(b.id, 175000, new Date());
      const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const running = dispatch({ ...delivery, calendar: async args => {
        started.resolve(); await release.promise; return delivery.calendar(args);
      } }, b.id);
      await started.promise;
      const later = new Date(+b.startTime + 3600000);
      try {
        if (change === "reschedule") await move(b.id, later);
        if (change === "cancel") await prisma.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
        if (change === "review") await applyMidtransStatus(b.id, "REVIEW");
        assert.equal((await job(b.id, "calendar")).attempts, 0);
      } finally { release.resolve(); await running; }
      const before = await read(b.id);
      assert.equal(before.meetingUrl, null);
      assert.notEqual(before.status, "CONFIRMED");
      await drain(delivery, b.id);
      const after = await read(b.id);
      assert.equal(events.length, 2);
      assert.equal(events[0].eventId, events[1].eventId);
      if (change === "reschedule") {
        assert.equal(+events[1].startTime, +later);
        assert.equal(after.status, "CONFIRMED");
      } else {
        assert.equal(events[1].operation, "delete");
        assert.equal(after.meetingUrl, null);
        assert.ok(messages.every(([kind]) => kind !== "confirmed"));
      }
    }
  });

  await t.test("Google outages do not block onsite WhatsApp and scope restricts operator retry", async () => {
    const b = await create(false);
    const { delivery, messages } = recorder();
    await prisma.$transaction(tx => queueBookingReceived(tx, b.id));
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CONFIRMED" } });
    const unavailable = { ...delivery, calendar: async () => { throw new Error("private detail"); } };
    await drain(unavailable, b.id);
    assert.deepEqual(messages.map(([kind]) => kind), ["confirmed"]);
    for (let i = 0; i < 4; i++) {
      await prisma.bookingLifecycleJob.updateMany({ where: { bookingId: b.id, channel: "calendar" }, data: { nextAttemptAt: new Date(0) } });
      await dispatch(unavailable, b.id);
    }
    const failed = await job(b.id, "calendar");
    assert.equal(failed.state, "failed");
    assert.equal(failed.reason, "calendar_unavailable");
    assert.equal(await retry(b.id, "calendar", "unrelated"), false);
    assert.equal(await retry(b.id, "calendar", user.id), true);
    await drain(delivery, b.id);
    assert.equal((await job(b.id, "calendar")).state, "done");
    assert.equal(messages.length, 1);
  });

  await t.test("a reclaimed lease fences the old worker, including when the OAuth grant changes mid-call", async () => {
    const { delivery, messages } = recorder();
    for (const reconnect of [false, true]) {
      const b = await create();
      await prisma.booking.update({ where: { id: b.id }, data: { confirmationRequested: true } });
      const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
      const old = dispatch({ ...delivery, calendar: async () => {
        started.resolve(); await release.promise; return { meetingUrl: meet + "-stale" };
      } }, b.id);
      await started.promise;
      try {
        if (reconnect) await prisma.user.update({ where: { id: user.id }, data: { googleCalendarGrantId: randomUUID() } });
        await prisma.bookingLifecycleJob.updateMany({ where: { bookingId: b.id, channel: "calendar" }, data: { leaseUntil: new Date(0) } });
        await drain(delivery, b.id);
      } finally { release.resolve(); await old; }
      const completed = await read(b.id);
      assert.equal(completed.meetingUrl, reconnect ? null : meet);
      assert.equal(completed.status, reconnect ? "PENDING" : "CONFIRMED");
      await prisma.user.update({ where: { id: user.id }, data: { googleCalendarGrantId: grantId } });
    }
    assert.deepEqual(messages.map(([kind]) => kind), ["confirmed"]);
  });

  await t.test("two workers hold ambiguous destinations for one manual review before preparing a private link", async () => {
    const { delivery, messages } = recorder();
    for (const kind of ["received", "confirmed", "rescheduled", "cancelled"]) {
      const visit = await create(false);
      await prisma.booking.update({ where: { id: visit.id }, data: {
        patientPhone: kind === "confirmed" ? "81 90-1234-5678" : kind === "received" ? "081++2345678" : "447700900123",
        status: kind === "received" ? "PENDING" : kind === "cancelled" ? "CANCELLED" : "CONFIRMED",
      } });
      const key = { bookingId: visit.id, channel: "whatsapp" };
      await prisma.bookingLifecycleJob.upsert({
        where: { bookingId_channel: key }, create: { ...key, kind }, update: { kind, state: "pending" },
      });
      await Promise.all([dispatch(delivery, visit.id), dispatch(delivery, visit.id)]);
      await drain(delivery, visit.id);
      assert.equal(messages.length, 0);
      const held = await job(visit.id, "whatsapp");
      assert.deepEqual([held.state, held.reason, held.attempts, held.sendingRevision, held.leaseId],
        ["attention", "invalid_phone", 1, null, null]);
      const issues = await prisma.whatsAppFollowUp.findMany({ where: { bookingId: visit.id, reviewedAt: null } });
      assert.deepEqual(issues.map(i => [i.kind, i.reason]), [[kind, "invalid_phone"]]);
      assert.equal(await dispatch(delivery, visit.id), false);
      assert.deepEqual(await job(visit.id, "whatsapp"), held);
    }
  });

  await t.test("only one worker sends, an ambiguous result or abandoned send enters manual review", async () => {
    const { delivery, messages } = recorder();
    for (const mode of ["sent", "unknown", "crash", "superseded"] as const) {
      const b = await create(false);
      await prisma.$transaction(tx => queueBookingReceived(tx, b.id));
      if (mode === "crash" || mode === "superseded") {
        await prisma.bookingLifecycleJob.updateMany({ where: { bookingId: b.id }, data: {
          leaseId: randomUUID(), leaseUntil: new Date(0), sendingRevision: 1, attempts: 1,
        } });
        if (mode === "superseded") await prisma.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
      }
      const sender = mode === "unknown" ? { ...delivery, whatsapp: async () => { throw new WhatsAppDeliveryUncertainError(); } } : delivery;
      const workers = await Promise.all(Array.from({ length: 4 }, () => dispatch(sender, b.id)));
      assert.equal(workers.filter(Boolean).length, 1);
      const msg = await job(b.id, "whatsapp");
      if (mode === "crash" || mode === "unknown") {
        assert.equal(msg.state, "attention");
        assert.equal(msg.reason, "delivery_unknown");
        assert.equal(await retry(b.id, "whatsapp", user.id), false);
      } else assert.equal(msg.state, "done");
      assert.equal(await dispatch(sender, b.id), false);
    }
    assert.deepEqual(messages.map(([kind]) => kind), ["received", "cancelled"]);
  });

  await t.test("legacy events and a different OAuth connection are never guessed", async () => {
    const { delivery, events } = recorder();
    const legacy = await create(true, false, "CONFIRMED");
    await move(legacy.id, new Date(+legacy.startTime + 3600000));
    await drain(delivery, legacy.id);
    assert.equal((await job(legacy.id, "calendar")).reason, "legacy_calendar");
    const b = await create();
    await prisma.booking.update({ where: { id: b.id }, data: { confirmationRequested: true } });
    await prisma.user.update({ where: { id: user.id }, data: { googleCalendarGrantId: randomUUID() } });
    await drain(delivery, b.id);
    assert.equal((await job(b.id, "calendar")).reason, "calendar_relinked");
    assert.equal((await read(b.id)).status, "PENDING");
    assert.equal(events.length, 0);
    await prisma.user.update({ where: { id: user.id }, data: { googleCalendarGrantId: null } });
    const disconnected = await create(true, false, "CONFIRMED");
    await prisma.booking.update({ where: { id: disconnected.id }, data: { meetingUrl: meet } });
    await prisma.booking.update({ where: { id: disconnected.id }, data: { status: "CANCELLED" } });
    await drain(delivery, disconnected.id);
    assert.equal((await read(disconnected.id)).meetingUrl, null);
    assert.equal((await job(disconnected.id, "calendar")).reason, "legacy_calendar");
    const neverLinked = await create(false, false, "CONFIRMED");
    await prisma.booking.update({ where: { id: neverLinked.id }, data: { status: "CANCELLED" } });
    await drain(delivery, neverLinked.id);
    assert.equal(await prisma.bookingLifecycleJob.count({ where: { bookingId: neverLinked.id, channel: "calendar" } }), 0);
    const unlinked = await create();
    await prisma.booking.update({ where: { id: unlinked.id }, data: { confirmationRequested: true } });
    await drain(delivery, unlinked.id);
    assert.equal((await job(unlinked.id, "calendar")).reason, "calendar_unlinked");
    await prisma.user.update({ where: { id: user.id }, data: { googleCalendarGrantId: grantId } });
    assert.equal(await retry(unlinked.id, "calendar", user.id), true);
    await drain(delivery, unlinked.id);
    assert.equal((await read(unlinked.id)).status, "CONFIRMED");
  });

  await t.test("completion preserves a queued calendar move but suppresses an outdated patient message", async () => {
    const b = await create(false);
    const { delivery, messages, events } = recorder();
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CONFIRMED" } });
    await drain(delivery, b.id);
    const later = new Date(+b.startTime + 3600000);
    await move(b.id, later);
    await prisma.booking.update({ where: { id: b.id }, data: { status: "COMPLETED" } });
    await drain(delivery, b.id);
    assert.deepEqual(events.map(e => +e.startTime), [+b.startTime, +later]);
    assert.deepEqual(messages.map(([kind]) => kind), ["confirmed"]);
  });

  await t.test("a rolled-back mutation and restore mode perform no delivery", async () => {
    const b = await create();
    const { delivery } = recorder();
    await assert.rejects(prisma.$transaction(async tx => {
      await tx.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
      throw new Error("rollback");
    }), /rollback/);
    assert.equal(await dispatch(delivery, b.id), false);
    await prisma.$transaction(tx => queueBookingReceived(tx, b.id));
    process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED = "true";
    try {
      assert.equal(await dispatch(delivery, b.id), false);
      assert.equal((await job(b.id, "whatsapp")).attempts, 0);
    } finally { delete process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED; }
  });
});
