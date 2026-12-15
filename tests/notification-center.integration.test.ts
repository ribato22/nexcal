import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("WhatsApp reviews respect clinic boundaries and only resolve the current incident once", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  let actor: string | null = null;
  const loader = createRequire(__filename);
  const path = loader.resolve("../src/lib/auth");
  const previous = loader.cache[path];
  const mock = new Module(path);
  mock.exports = { auth: async () => actor ? { user: { id: actor } } : null };
  loader.cache[path] = mock;
  t.after(() => { if (previous) loader.cache[path] = previous; else delete loader.cache[path]; });
  const { readNotifications, reviewNotification } = await import("../src/actions/notifications");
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
  const [owner, desk, doctor, outsider] = await Promise.all([
    user("OWNER"), user("RECEPTIONIST"), user("STAFF"), user("OWNER", other.id),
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
  actor = outsider.id;
  assert.equal((await readNotifications())?.total, 0);
  assert.equal(await reviewNotification(request), false);
  actor = desk.id;
  await prisma.user.update({ where: { id: actor }, data: { deactivatedAt: new Date() } });
  assert.equal(await reviewNotification(request), false);
  actor = owner.id;
  assert.equal(await reviewNotification(request), false, "A new account must open its own review");
  const mine = await readNotifications();
  request = { ...request, revision: mine!.rows.find(r => r.id === current.id)!.revision };
  assert.equal(await reviewNotification({ ...request, outcome: "retry" }), false);
  assert.equal(await reviewNotification({ ...request, revision: "stale" }), false);
  const results = await Promise.all([reviewNotification(request), reviewNotification({ ...request, outcome: "verified" })]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await readNotifications())?.total, 1);
  assert.equal((await readClinicHealth(owner.id))?.whatsapp.failed, 1);
  assert.equal((await readNotifications({ history: true }))?.total, 1);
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
  assert.equal(reservation?.lifecycleJobs.find(j => j.channel === "whatsapp")?.followUpId, next.id);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, old.id), false);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id), true);
  assert.equal(await retryBookingLifecycle(bookingId, "whatsapp", actor, next.id), false);
  const moved = addMinutes(startTime, 60);
  await prisma.booking.update({ where: { id: bookingId }, data: { startTime: moved, endTime: addMinutes(moved, 30) } });
  assert.equal(await reviewNotification({ ...fresh!.rows[0], outcome: "skip" }), false);
  const history = await readNotifications({ history: true });
  assert.deepEqual(history?.rows[0].startTime, startTime, "A later move must not rewrite the time the operator reviewed");
});
