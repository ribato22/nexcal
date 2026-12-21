import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { BookingStatus } from "@prisma/client";

test("clinic reminder queue follows consent, appointment changes and the outcome returned by MultiWA", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  // Exercise the same 24-hour deadline when a self-hosted server starts
  // sessions in the clinic's time zone instead of the Docker default (UTC).
  const db = new URL(process.env.NEXCAL_TEST_DATABASE_URL);
  db.searchParams.set("options", "-c timezone=Asia/Jakarta -c application_name=reminder-test");
  process.env.DATABASE_URL = db.toString();
  const { prisma } = await import("../src/lib/prisma");
  const { dispatchNextBookingReminder: dispatch } = await import("../src/lib/booking-reminders");
  const { isWhatsAppReminderEnabled } = await import("../src/lib/whatsapp");
  const fixture = randomUUID();
  const day = 24 * 60 * 60_000;
  const org = await prisma.organization.create({ data: { name: "Klinik Uji", slug: fixture,
    multiwaUrl: "https://example.invalid", multiwaApiKey: "fixture-token", multiwaSessionId: "clinic-test",
    members: { create: { name: "Staff", hashedPassword: "unused", email: fixture + "@example.invalid",
      serviceTypes: { create: { name: "Private service", duration: 30 } } } },
  }, include: { members: { include: { serviceTypes: true } } } });
  const user = org.members[0];
  const other = await prisma.organization.create({ data: { name: "Other clinic", slug: randomUUID(), whatsappRemindersEnabled: true,
    multiwaUrl: "https://other.invalid", multiwaApiKey: "other-fixture", multiwaSessionId: "other-session" } });
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.organization.deleteMany({ where: { id: { in: [org.id, other.id] } } });
    } finally { await prisma.$disconnect(); }
  });
  let clock = Date.now() + day * 2;
  async function booking(optIn = true, status: BookingStatus = "CONFIRMED", when?: Date, db: Pick<typeof prisma, "booking"> = prisma) {
    const startTime = when ?? new Date(clock += day);
    return db.booking.create({ data: { userId: user.id, serviceTypeId: user.serviceTypes[0].id,
      patientName: "Private patient", patientPhone: "080000000000", date: startTime, status,
      startTime, endTime: new Date(+startTime + 30 * 60_000), whatsappReminderOptIn: optIn,
    } });
  }
  const row = (bookingId: string) => prisma.bookingReminder.findUniqueOrThrow({ where: { bookingId } });
  const nowDue = (bookingId: string, ageMinutes = 1) => {
    const due = new Date(Date.now() - ageMinutes * 60_000);
    return prisma.bookingReminder.update({ where: { bookingId }, data: { scheduledFor: due, nextAttemptAt: due } });
  };
  const gateway = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://example.invalid/api/sessions/clinic-test/messages/send");
    const body = JSON.parse(String(init.body));
    assert.equal(body.to, "6280000000000");
    assert.match(body.text, /Pengingat janji Anda di Klinik Uji/);
    assert.doesNotMatch(body.text, /Private service|Private patient|booking\/manage/);
    return new Response(null, { status: 200 });
  });
  await t.test("an existing clinic starts disabled and an opted-out or pending booking cannot send", async () => {
    assert.equal(await isWhatsAppReminderEnabled(org.id), false);
    assert.equal(await isWhatsAppReminderEnabled(null), false);
    const disabled = await booking(true);
    assert.equal(disabled.whatsappReminderOptIn, false);
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: true } });
    assert.equal(await isWhatsAppReminderEnabled(org.id), true);
    const declined = await booking(false);
    const pending = await booking(true, "PENDING");
    for (const id of [disabled.id, declined.id, pending.id]) assert.equal(await dispatch(id), false);
    await prisma.booking.update({ where: { id: pending.id }, data: { status: "CONFIRMED" } });
    const job = await row(pending.id);
    assert.equal(+job.scheduledFor, +pending.startTime - day);
    const [session] = await prisma.$queryRaw<{ app: string }[]>`SELECT current_setting('application_name') AS app`;
    assert.equal(session.app, "reminder-test");
    assert.equal(job.status, "SCHEDULED");
    assert.equal(await dispatch(pending.id), false);
    assert.equal(gateway.mock.callCount(), 0);
  });
  await t.test("invalid reminders open one review without sending and international numbers keep their country code", async () => {
    const requests = gateway.mock.callCount();
    for (const patientPhone of ["447700900123", "81 90-1234-5678"]) {
      const first = await booking();
      await prisma.booking.update({ where: { id: first.id }, data: { patientPhone } });
      await nowDue(first.id);
      await Promise.all([dispatch(first.id), dispatch(first.id)]);
      assert.equal(await dispatch(first.id), false);
      const invalid = await row(first.id);
      assert.deepEqual([invalid.status, invalid.failureReason, invalid.attempts], ["FAILED", "invalid_phone", 1]);
      assert.equal(await prisma.whatsAppFollowUp.count({ where: { bookingId: first.id, reviewedAt: null, reason: "invalid_phone" } }), 1);
      assert.equal(gateway.mock.callCount(), requests);
    }
    const second = await booking();
    await prisma.booking.update({ where: { id: second.id }, data: { patientPhone: "+81 90-1234-5678" } });
    await nowDue(second.id);
    gateway.mock.mockImplementationOnce(async (_url: string, init: RequestInit) => {
      assert.equal(JSON.parse(String(init.body)).to, "819012345678");
      return new Response(null, { status: 200 });
    });
    await dispatch(second.id);
    assert.equal((await row(second.id)).status, "SENT");
    assert.equal(gateway.mock.callCount(), requests + 1);
  });

  await t.test("moving the appointment replaces the old due time and cancellation or withdrawal prevents delivery", async () => {
    const moved = await booking();
    const startTime = new Date(+moved.startTime + 2 * 60 * 60_000);
    await nowDue(moved.id);
    await prisma.booking.update({ where: { id: moved.id }, data: { startTime, endTime: new Date(+startTime + 30 * 60_000) } });
    assert.equal(+(await row(moved.id)).scheduledFor, +startTime - day);
    assert.equal(await dispatch(moved.id), false);
    await nowDue(moved.id);
    await prisma.booking.update({ where: { id: moved.id }, data: { status: "CANCELLED" } });
    assert.equal((await row(moved.id)).status, "CANCELLED");
    assert.equal(await dispatch(moved.id), false);
    const optedOut = await booking();
    await nowDue(optedOut.id);
    await prisma.booking.update({ where: { id: optedOut.id }, data: { whatsappReminderOptIn: false } });
    assert.equal((await row(optedOut.id)).status, "CANCELLED");
    assert.equal(await dispatch(optedOut.id), false);
  });
  await t.test("simultaneous workers dispatch once and a crash with an unacknowledged send is never retried", async () => {
    const once = await booking();
    await nowDue(once.id);
    const requests = gateway.mock.callCount();
    await Promise.all([dispatch(once.id), dispatch(once.id)]);
    const sent = await row(once.id);
    assert.equal(sent.status, "SENT");
    assert.ok(sent.sentAt);
    assert.equal(await dispatch(once.id), false);
    assert.equal(gateway.mock.callCount(), requests + 1);
    await prisma.booking.update({ where: { id: once.id }, data: { status: "CANCELLED" } });
    assert.equal((await row(once.id)).status, "SENT");
    const interrupted = await booking();
    await prisma.bookingReminder.update({ where: { bookingId: interrupted.id }, data: {
      status: "SENDING", claimId: randomUUID(), claimedAt: new Date(Date.now() - 3 * 60_000),
    } });
    assert.equal(await dispatch(interrupted.id), true);
    assert.equal((await row(interrupted.id)).failureReason, "delivery_unknown");
    assert.equal(await dispatch(interrupted.id), false);
    assert.equal(gateway.mock.callCount(), requests + 1);
  });
  await t.test("cancellation and withdrawal preserve an interrupted handoff before claim recovery", async () => {
    const requests = gateway.mock.callCount();
    for (const change of [{ status: "CANCELLED" as const }, { whatsappReminderOptIn: false }]) {
      const interrupted = await booking();
      await prisma.bookingReminder.update({ where: { bookingId: interrupted.id }, data: {
        status: "SENDING", attempts: 1, claimId: randomUUID(), claimedAt: new Date(),
      } });
      await prisma.booking.update({ where: { id: interrupted.id }, data: change });
      const job = await row(interrupted.id);
      assert.equal(job.status, "FAILED");
      assert.equal(job.failureReason, "delivery_unknown");
      assert.equal(job.claimId, null);
      assert.equal(job.claimedAt, null);
      assert.equal(await dispatch(interrupted.id), false);
    }
    assert.equal(gateway.mock.callCount(), requests);
  });
  await t.test("only a definitive rate limit permits a bounded retry", async () => {
    const limited = await booking();
    await nowDue(limited.id);
    gateway.mock.mockImplementationOnce(async () => new Response(null, { status: 429 }));
    await dispatch(limited.id);
    const retry = await row(limited.id);
    assert.equal(retry.status, "SCHEDULED");
    assert.ok(+retry.nextAttemptAt > Date.now());
    assert.equal(await dispatch(limited.id), false);
    await nowDue(limited.id);
    await dispatch(limited.id);
    assert.equal((await row(limited.id)).status, "SENT");
    assert.equal((await row(limited.id)).attempts, 2);
    for (const [http, reason] of [[503, "delivery_unknown"], [401, "provider_rejected"]] as const) {
      const failed = await booking();
      await nowDue(failed.id);
      gateway.mock.mockImplementationOnce(async () => new Response(null, { status: http }));
      await dispatch(failed.id);
      assert.equal((await row(failed.id)).status, "FAILED");
      assert.equal((await row(failed.id)).failureReason, reason);
      assert.equal(await dispatch(failed.id), false);
    }
    const exhausted = await booking();
    for (let attempt = 1; attempt <= 3; attempt++) {
      await nowDue(exhausted.id);
      gateway.mock.mockImplementationOnce(async () => new Response(null, { status: 429 }));
      await dispatch(exhausted.id);
      assert.equal((await row(exhausted.id)).status, attempt === 3 ? "FAILED" : "SCHEDULED");
    }
    assert.equal(await dispatch(exhausted.id), false);
  });
  await t.test("a new appointment keeps the last accepted reminder and returning to its original time never sends twice", async () => {
    const sent = await booking();
    await nowDue(sent.id);
    await dispatch(sent.id);
    const acknowledged = await row(sent.id);
    const startTime = new Date(Date.now() + day / 2);
    await prisma.booking.update({ where: { id: sent.id }, data: { startTime, endTime: new Date(+startTime + 30 * 60_000) } });
    const short = await row(sent.id);
    assert.equal(short.status, "SKIPPED");
    assert.deepEqual(short.lastSentFor, sent.startTime);
    assert.deepEqual(short.lastSentAt, acknowledged.sentAt);
    assert.equal(short.sentAt, null);
    await prisma.booking.update({ where: { id: sent.id }, data: { startTime: sent.startTime, endTime: sent.endTime } });
    assert.equal((await row(sent.id)).status, "SENT");
    assert.deepEqual((await row(sent.id)).sentAt, acknowledged.sentAt);
    assert.equal(await dispatch(sent.id), false);
    const later = new Date(+sent.startTime + day * 30);
    await prisma.booking.update({ where: { id: sent.id }, data: { startTime: later, endTime: new Date(+later + 30 * 60_000) } });
    assert.equal((await row(sent.id)).status, "SCHEDULED");
    assert.deepEqual((await row(sent.id)).lastSentFor, sent.startTime);

    // Recreate a reminder that was scheduled yesterday and whose due time has just passed.
    const original = await booking(true, "CONFIRMED", new Date(Date.now() + day - 60_000));
    await prisma.bookingReminder.update({ where: { bookingId: original.id }, data: { status: "SCHEDULED", failureReason: null } });
    gateway.mock.mockImplementationOnce(async () => { throw new Error("lost acknowledgement"); });
    await dispatch(original.id);
    assert.equal((await row(original.id)).failureReason, "delivery_unknown");
    const changed = new Date(+original.startTime + day * 50);
    await prisma.booking.update({ where: { id: original.id }, data: { startTime: changed, endTime: new Date(+changed + 30 * 60_000) } });
    await prisma.booking.update({ where: { id: original.id }, data: { startTime: original.startTime, endTime: original.endTime } });
    assert.equal(await dispatch(original.id), false);
  });
  await t.test("a reminder handoff cannot overtake a concurrent change to the locked appointment", async () => {
    const inFlight = await booking();
    await nowDue(inFlight.id);
    let started!: () => void;
    let release!: () => void;
    const didStart = new Promise<void>(resolve => { started = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    gateway.mock.mockImplementationOnce(async () => { started(); await gate; return new Response(null, { status: 200 }); });
    const sending = dispatch(inFlight.id);
    try {
      await Promise.race([didStart, sending.then(() => { throw Error("No gateway handoff"); })]);
      await assert.rejects(prisma.$queryRaw`SELECT id FROM bookings WHERE id = ${inFlight.id} FOR UPDATE NOWAIT`,
        error => error instanceof Error && /55P03|could not obtain lock/i.test(error.message));
    } finally { release(); await sending; }
    await prisma.booking.update({ where: { id: inFlight.id }, data: { status: "CANCELLED" } });
    assert.equal((await row(inFlight.id)).status, "SENT");
    assert.equal(await dispatch(inFlight.id), false);
  });
  await t.test("short-notice bookings and a missed send window are visibly skipped", async () => {
    const short = await booking(true, "CONFIRMED", new Date(Date.now() + 3 * 60 * 60_000));
    assert.equal((await row(short.id)).failureReason, "too_late");
    assert.equal(await dispatch(short.id), false);
    const missed = await booking();
    await nowDue(missed.id, 65);
    const n = gateway.mock.callCount();
    await dispatch(missed.id);
    assert.equal((await row(missed.id)).status, "SKIPPED");
    assert.equal((await row(missed.id)).failureReason, "window_passed");
    assert.equal(gateway.mock.callCount(), n);
  });
  await t.test("restore mode cannot claim a due reminder", async () => {
    const due = await booking();
    await nowDue(due.id);
    const n = gateway.mock.callCount();
    for (const setting of ["NEXCAL_LIFECYCLE_DELIVERY_DISABLED", "NEXCAL_REMINDER_DELIVERY_DISABLED"]) {
      const old = process.env[setting];
      try {
        process.env[setting] = "true";
        assert.equal(await dispatch(due.id), false);
        assert.equal((await row(due.id)).attempts, 0);
      } finally {
        if (old === undefined) delete process.env[setting]; else process.env[setting] = old;
      }
    }
    assert.equal(gateway.mock.callCount(), n);
  });
  await t.test("consent cannot follow staff to another clinic and disabling a pilot clears existing opt-ins", async () => {
    const moved = await booking();
    await nowDue(moved.id);
    const n = gateway.mock.callCount();
    await prisma.user.update({ where: { id: user.id }, data: { organizationId: other.id } });
    await dispatch(moved.id);
    assert.equal((await row(moved.id)).status, "CANCELLED");
    assert.equal(gateway.mock.callCount(), n);
    await prisma.user.update({ where: { id: user.id }, data: { organizationId: org.id } });
    const off = await booking();
    await nowDue(off.id);
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: false } });
    assert.equal((await row(off.id)).status, "CANCELLED");
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: off.id } })).whatsappReminderOptIn, false);
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: true } });
    assert.equal(await dispatch(off.id), false);
  });
  await t.test("consent and pilot shutdown serialize regardless of which transaction starts first", async () => {
    await prisma.$transaction(async tx => {
      await tx.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: false } });
      // The committed flag is still true for this second connection. It may
      // not bind consent to that stale state while the owner holds the row.
      await assert.rejects(prisma.$transaction(async patient => {
        await patient.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
        await booking(true, "PENDING", undefined, patient);
      }), error => error instanceof Error && /55P03|lock timeout/i.test(error.message));
    });
    assert.equal((await booking(true, "PENDING")).whatsappReminderOptIn, false);
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: true } });
    const inserted = await prisma.$transaction(async patient => {
      const result = await booking(true, "CONFIRMED", undefined, patient);
      assert.equal(result.whatsappReminderOrganizationId, org.id);
      await assert.rejects(prisma.$transaction(async owner => {
        await owner.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
        await owner.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: false } });
      }), error => error instanceof Error && /55P03|lock timeout/i.test(error.message));
      return result;
    });
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: false } });
    await prisma.organization.update({ where: { id: org.id }, data: { whatsappRemindersEnabled: true } });
    assert.equal((await row(inserted.id)).status, "CANCELLED");
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: inserted.id } })).whatsappReminderOptIn, false);
  });
});
