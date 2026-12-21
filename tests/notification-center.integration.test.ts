import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("WhatsApp reviews respect clinic boundaries and only resolve the current incident once", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const session = new AsyncLocalStorage<string>();
  let actor: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const mock = new Module(path);
  mock.exports = { auth: async () => {
    const id = session.getStore() ?? actor;
    return id ? { user: { id } } : null;
  } };
  loader.cache[path] = mock;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { readNotifications, reviewNotification, handleNotification } = await import("../src/actions/notifications");
  const { getBookings } = await import("../src/actions/admin-bookings");
  const { readClinicHealth } = await import("../src/lib/clinic-health");
  const { retryBookingLifecycle } = await import("../src/lib/booking-lifecycle-queue");

  const clinic = await prisma.organization.create({ data: { name: "Klinik Seri", slug: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Klinik luar", slug: randomUUID() } });
  t.after(async () => {
    const organizationId = { in: [clinic.id, other.id] };
    const bookings = { user: { organizationId } };
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
      await prisma.booking.deleteMany({ where: bookings });
      await prisma.user.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const user = (role: "OWNER" | "RECEPTIONIST" | "STAFF", organizationId = clinic.id) =>
    prisma.user.create({ data: { role, organizationId, name: role, email: randomUUID() + "@example.invalid", hashedPassword: "unused" } });
  const [owner, desk, doctor, outsider, colleague] = await Promise.all([
    user("OWNER"), user("RECEPTIONIST"), user("STAFF"), user("OWNER", other.id), user("RECEPTIONIST"),
  ]);
  const service = await prisma.serviceType.create({ data: { userId: doctor.id, name: "Terapi", duration: 30, price: 350000 } });

  const startTime = new Date("2031-01-12T10:00:00Z");
  const visit = await prisma.booking.create({ data: { userId: doctor.id, serviceTypeId: service.id,
    date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30), status: "CONFIRMED",
    patientName: "Pasien Uji", patientPhone: "080000000000", patientNotes: "Rahasia",
    whatsappReminder: { create: { scheduledFor: startTime, nextAttemptAt: startTime, status: "FAILED", failureReason: "delivery_unknown" } },
    lifecycleJobs: { create: [
      { channel: "whatsapp", state: "failed", kind: "confirmed", reason: "whatsapp_unavailable" },
      { channel: "calendar", state: "attention", kind: "confirmed" },
    ] },
  } });
  const bookingId = visit.id;
  assert.equal(await readNotifications(), null);
  actor = doctor.id;
  assert.equal(await readNotifications(), null);
  actor = desk.id;
  const initial = await readNotifications();
  assert.ok(initial);
  assert.equal(initial.total, 2);
  assert.equal((await readClinicHealth(owner.id))?.whatsapp.failed, 2);
  for (const secret of [visit.patientPhone, visit.managementToken, visit.patientNotes!]) {
    assert.ok(!JSON.stringify(initial).includes(secret));
  }
  const current = initial.rows.find(r => r.kind === "reminder")!;
  let request = { id: current.id, revision: current.revision, outcome: "manual" };
  assert.equal(await reviewNotification(request), false, "A desk must claim the case before marking a manual contact");
  const row = async (userId: string, id: string) =>
    (await session.run(userId, () => readNotifications()))!.rows.find(r => r.id === id)!;
  const act = (userId: string, item: { id: string; revision: string }, action: string) =>
    session.run(userId, () => handleNotification({ id: item.id, revision: item.revision, action }));
  actor = outsider.id;
  assert.equal((await readNotifications())?.total, 0);
  assert.equal(await reviewNotification(request), false);
  assert.equal(await act(actor, current, "claim"), false);
  assert.equal(await act(doctor.id, current, "claim"), false);
  assert.equal(await act(desk.id, current, "takeover"), false);
  assert.equal(await act(desk.id, current, "release"), false);
  assert.equal(await act(desk.id, current, "send"), false);
  assert.equal(await act(owner.id, current, "claim"), false, "Switching accounts invalidates an old tab");

  await t.test("two receptionists cannot claim together or reuse a tab after a release and reclaim", async () => {
    const second = await row(colleague.id, current.id);
    const won = await Promise.all([act(desk.id, current, "claim"), act(colleague.id, second, "claim")]);
    assert.equal(won.filter(Boolean).length, 1);
    const [winner, other] = won[0] ? [desk, colleague] : [colleague, desk];
    const mine = await row(winner.id, current.id);
    assert.equal(mine.handler?.mine, true);
    assert.equal(mine.handler!.expiresAt.getTime() - mine.events[0].at.getTime(), 600_000);
    const theirs = await row(other.id, current.id);
    assert.equal(theirs.handler?.mine, false, "Names can match, actor IDs must decide ownership");
    assert.equal(await act(other.id, theirs, "release"), false);
    assert.equal(await act(other.id, theirs, "takeover"), false);
    assert.equal(await session.run(other.id, () => reviewNotification({ ...theirs, outcome: "skip" })), false);
    assert.equal(await act(winner.id, mine, "release"), true);
    assert.equal(await act(desk.id, current, "claim"), false, "A released case has a new revision");
    const open = await row(winner.id, current.id);
    assert.equal(open.handler, null);
    assert.equal(await act(winner.id, open, "claim"), true);
    assert.equal(await session.run(winner.id, () => reviewNotification({ ...mine, outcome: "skip" })), false);
    const active = await row(winner.id, current.id);
    await prisma.whatsAppHandlingEvent.updateMany({
      where: { followUpId: current.id, expiresAt: { not: null } }, data: { expiresAt: new Date(Date.now() - 1) },
    });
    assert.equal(await session.run(winner.id, () => reviewNotification({ ...active, outcome: "skip" })), false);
    const expired = await row(other.id, current.id);
    assert.equal(expired.handler?.expired, true);
    assert.equal(await act(other.id, expired, "claim"), false);
    const contenders = await Promise.all([act(other.id, expired, "takeover"), act(other.id, expired, "takeover")]);
    assert.deepEqual(contenders.sort(), [false, true]);
    assert.equal(await act(winner.id, active, "release"), false);
    assert.equal(await act(other.id, await row(other.id, current.id), "release"), true);
  });
  actor = desk.id;
  assert.equal(await act(actor, await row(actor, current.id), "claim"), true);
  request = { ...request, revision: (await row(actor, current.id)).revision };
  await prisma.user.update({ where: { id: actor }, data: { deactivatedAt: new Date() } });
  assert.equal(await reviewNotification(request), false);
  assert.equal(await act(actor, request, "release"), false);
  actor = owner.id;
  assert.equal(await reviewNotification(request), false, "A new account must open its own review");
  assert.equal(await act(actor, await row(actor, current.id), "takeover"), true, "Disabled handler cannot block the shift");
  const mine = await readNotifications();
  request = { ...request, revision: mine!.rows.find(r => r.id === current.id)!.revision };
  assert.equal(await reviewNotification({ ...request, outcome: "retry" }), false);
  assert.equal(await reviewNotification({ ...request, revision: "stale" }), false);
  const results = await Promise.all([reviewNotification(request), reviewNotification({ ...request, outcome: "verified" })]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await readNotifications())?.total, 1);
  assert.equal((await readClinicHealth(owner.id))?.whatsapp.failed, 1);
  assert.equal((await readNotifications({ history: true }))?.total, 1);
  const closed = (await readNotifications({ history: true }))!.rows[0];
  assert.equal(closed.handler, null);
  assert.deepEqual(closed.events.map(event => event.action), ["claim", "release", "claim", "takeover", "release", "claim", "takeover"]);
  assert.equal(closed.events.at(-1)?.actor, owner.name);
  assert.equal(await act(actor, closed, "release"), false);
  assert.equal((await getBookings({ reminderAttention: true })).total, 0);
  assert.equal((await prisma.bookingReminder.findUniqueOrThrow({ where: { bookingId } })).status, "FAILED");
  await prisma.bookingReminder.update({ where: { bookingId }, data: { status: "SCHEDULED" } });
  await prisma.bookingReminder.update({ where: { bookingId }, data: { status: "FAILED" } });
  const fresh = await readNotifications({ filter: "reminder" });
  assert.equal(fresh?.total, 1);
  assert.notEqual(fresh?.rows[0].id, current.id);
  assert.equal(await reviewNotification(request), false);
  assert.equal((await readNotifications({ history: true }))?.total, 1);
  await prisma.bookingLifecycleJob.updateMany({ where: { bookingId, channel: "whatsapp" }, data: { state: "pending" } });
  assert.equal((await readNotifications({ filter: "message" }))?.total, 0);
  const old = initial.rows.find(r => r.kind !== "reminder")!;
  await prisma.bookingLifecycleJob.updateMany({ where: { bookingId, channel: "whatsapp" },
    data: { state: "failed", revision: { increment: 1 } } });
  const next = (await readNotifications({ filter: "message" }))!.rows[0];
  assert.notEqual(next.id, old.id);
  const reservation = (await getBookings({})).rows.find(b => b.id === bookingId);
  const job = reservation!.lifecycleJobs.find(j => j.channel === "whatsapp")!;
  assert.equal(job.followUpId, next.id);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, old.id), false);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id), false);
  assert.equal(await act(colleague.id, await row(colleague.id, next.id), "claim"), true);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id, job.followUpRevision), false);
  const blocked = (await getBookings({})).rows.find(b => b.id === bookingId)!.lifecycleJobs.find(j => j.channel === "whatsapp")!;
  assert.equal(blocked.handledBy, colleague.name);
  const ownedElsewhere = await row(actor, next.id);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id, ownedElsewhere.revision), false);
  assert.equal(await act(colleague.id, await row(colleague.id, next.id), "release"), true);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id, job.followUpRevision), false, "A returned case cannot revive an old retry");
  const returned = (await getBookings({})).rows.find(b => b.id === bookingId)!.lifecycleJobs.find(j => j.channel === "whatsapp")!;
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id, returned.followUpRevision), true);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id, returned.followUpRevision), false);
  assert.equal(await prisma.whatsAppHandlingEvent.count({ where: { bookingId, kind: "confirmed" } }), 2);
  // Retiring the incident by retry must not hide the handoff from the front desk.
  const archived = (userId: string) => session.run(userId, async () =>
    (await getBookings({})).rows.find(b => b.id === bookingId)?.whatsappHandlingEvents);
  for (const id of [owner.id, colleague.id]) {
    const events = await archived(id);
    assert.deepEqual(events?.map(e => [e.kind, e.action, e.actorName]), [
      ["confirmed", "claim", colleague.name], ["confirmed", "release", colleague.name],
    ]);
  }
  assert.equal(await archived(doctor.id), undefined);
  assert.equal(await archived(outsider.id), undefined);
  assert.equal(await act(actor, fresh!.rows[0], "claim"), true);
  const beforeMove = await row(actor, fresh!.rows[0].id);
  const moved = addMinutes(startTime, 60);
  await prisma.booking.update({ where: { id: bookingId }, data: { startTime: moved, endTime: addMinutes(moved, 30) } });
  assert.equal(await reviewNotification({ ...beforeMove, outcome: "skip" }), false);
  assert.equal(await act(actor, beforeMove, "release"), false);
  const history = await readNotifications({ history: true });
  assert.deepEqual(history?.rows[0].startTime, startTime, "A later move must not rewrite the time the operator reviewed");

  const destinations = [
    ["invalid_phone stays blocked", "invalid_phone", "447700900123", false],
    ["a held message stays blocked after a number correction", "invalid_phone", "+44 7700 900123", false],
    ["a restored ambiguous number needs manual review", "restore_review", "819012345678", false],
    ["a restored +81 number allows verification", "restore_review", "+81 90-1234-5678", true],
    ["a restored Indonesian mobile allows verification", "restore_review", "0812-3456-7890", true],
  ] as const;
  for (const [index, [title, reason, patientPhone, canVerify]] of destinations.entries()) {
    await t.test(title, async () => {
      const at = addMinutes(startTime, 120 + 30 * index);
      const booking = await prisma.booking.create({ data: {
        userId: doctor.id, serviceTypeId: service.id, status: "CONFIRMED",
        date: toDatabaseDate(at), startTime: at, endTime: addMinutes(at, 30),
        patientName: "Pasien Simulasi", patientPhone,
        lifecycleJobs: { create: { channel: "whatsapp", kind: "confirmed", state: "attention", reason } },
        whatsappReminder: { create: { scheduledFor: at, nextAttemptAt: at, status: "FAILED", failureReason: reason } },
      } });
      const cases = await prisma.whatsAppFollowUp.findMany({ where: { bookingId: booking.id } });
      assert.equal(cases.length, 2);
      for (const [kind, reviewer, fallback] of [["confirmed", owner.id, "manual"], ["reminder", colleague.id, "skip"]] as const) {
        const issue = cases.find(c => c.kind === kind)!;
        const opened = await row(reviewer, issue.id);
        assert.equal(opened.reason, reason);
        assert.equal(opened.canVerify, canVerify);
        assert.ok(!JSON.stringify(opened).includes(patientPhone));
        assert.equal(await act(reviewer, opened, "claim"), true);
        const claimed = await row(reviewer, issue.id);
        const review = (choice: string) => session.run(reviewer, () =>
          reviewNotification({ ...claimed, reason: "delivery_unknown", canVerify: true, outcome: choice }));
        assert.equal(await review("verified"), canVerify, "A forged reason or permission cannot override the stored destination");
        if (!canVerify) {
          assert.deepEqual(await row(reviewer, issue.id), claimed);
          assert.equal(await review(fallback), true);
        }
        const saved = await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: issue.id } });
        assert.deepEqual([saved.reason, saved.actorId, saved.outcome], [reason, reviewer, canVerify ? "verified" : fallback]);
      }
    });
  }

  await t.test("handoff links follow the exact open incident across page changes within one clinic", async () => {
    const at = addMinutes(startTime, -1440);
    const bookings = Array.from({ length: 26 }, () => randomUUID());
    await prisma.booking.createMany({ data: bookings.map(id => ({
      id, userId: doctor.id, serviceTypeId: service.id, date: toDatabaseDate(at),
      startTime: at, endTime: addMinutes(at, 30), status: "CANCELLED" as const,
      patientName: "Jadwal kemarin", patientPhone: "080000000000",
    })) });
    // Tied visit and opening times must use the same UUID ordering as the queue.
    const ids = bookings.map(() => randomUUID()).sort();
    await prisma.whatsAppFollowUp.createMany({ data: bookings.map((id, i) => ({
      id: ids[i], bookingId: id, kind: "cancelled", openedAt: at,
    })) });
    const caseId = ids[25];
    actor = colleague.id;
    const second = await readNotifications({ caseId, page: 1 });
    assert.equal(second?.page, 2);
    assert.equal(second.rows[0].id, caseId);
    assert.equal(second.caseMissing, false);
    await prisma.whatsAppFollowUp.delete({ where: { id: ids[0] } });
    const first = await readNotifications({ caseId, page: 2 });
    assert.equal(first?.page, 1);
    assert.equal(first.pageCount, 2);
    assert.equal(first.rows[24].id, caseId);
    assert.equal((await readNotifications({ page: 2 }))?.page, 2);
    assert.equal((await readNotifications({ caseId, filter: "reminder" }))?.caseMissing, true);
    assert.equal((await readNotifications({ caseId: closed.id }))?.caseMissing, true);
    assert.equal((await readNotifications({ caseId, history: true }))?.caseMissing, false);
    assert.equal((await readNotifications({ caseId: "invalid" }))?.caseMissing, true);
    actor = outsider.id;
    const unavailable = await readNotifications({ caseId });
    assert.equal(unavailable?.caseMissing, true);
    assert.equal(unavailable.total, 0);
    assert.ok(!JSON.stringify(unavailable).includes(caseId));
  });
});
