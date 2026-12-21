import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { freshDatabase, migrate } from "./fixtures/backup-postgres";

test("upgrading a live 2.27.0 database preserves queued deliveries and lists existing WhatsApp issues once", t => {
  const db = freshDatabase(t, "upgrade");
  const sql = (input: string) => execFileSync("docker", ["exec", "-i", db.name, "psql", "-XqAt",
    "-v", "ON_ERROR_STOP=1", "-U", db.role, "-d", db.role], { input, encoding: "utf8" }).trim();
  const migration = (name: string) => readFileSync(join("prisma/migrations", name, "migration.sql"), "utf8");
  const guard = "20261215170000_whatsapp_restore_guard";
  sql(readdirSync("prisma/migrations").sort().filter(dir => dir < guard).map(migration).join("\n"));
  sql(`
    INSERT INTO users (id, email, hashed_password, name, updated_at)
    VALUES ('doctor','doctor@example.invalid','unused','Simulasi',now());
    INSERT INTO service_types (id,name,duration,user_id) VALUES ('visit','Konsultasi',30,'doctor');
    INSERT INTO bookings (id,status,date,start_time,end_time,patient_name,patient_phone,management_token,updated_at,user_id,service_type_id)
    SELECT 'b'||n,'CONFIRMED',current_date+n,current_date+n+time '09:00',current_date+n+time '09:30',
      'Simulasi','080000000000',gen_random_uuid()::text,now(),'doctor','visit' FROM generate_series(2,3) n;
    INSERT INTO booking_reminders (booking_id,status,scheduled_for,next_attempt_at)
    VALUES ('b2','SCHEDULED',now(),now()), ('b3','FAILED',now(),now());
    INSERT INTO booking_lifecycle_jobs (booking_id,channel,kind,state) VALUES
      ('b2','whatsapp','confirmed','pending'), ('b3','whatsapp','confirmed','attention'), ('b3','calendar','confirmed','failed');
  `);
  sql(migration(guard));
  sql(migration("20261215173000_whatsapp_follow_ups"));
  const open = sql("SELECT id FROM whatsapp_follow_ups ORDER BY kind");
  sql(migration("20261215210000_whatsapp_handling"));
  assert.equal(sql("SELECT id FROM whatsapp_follow_ups ORDER BY kind"), open);
  assert.equal(sql("SELECT count(*) FROM whatsapp_handling_events"), "0");
  assert.equal(sql("SELECT id FROM whatsapp_delivery_guard"), "1");
  assert.equal(sql("SELECT status FROM booking_reminders WHERE booking_id='b2'"), "SCHEDULED");
  assert.equal(sql("SELECT state FROM booking_lifecycle_jobs WHERE booking_id='b2' AND channel='whatsapp'"), "pending");
  assert.deepEqual(sql("SELECT booking_id,kind FROM whatsapp_follow_ups ORDER BY kind").split(/\r?\n/),
    ["b3|confirmed", "b3|reminder"]);
});

test("restoring a pre-send snapshot holds both WhatsApp queues even after a restart", async t => {
  const source = freshDatabase(t, "clinic");
  migrate(source.url, "deploy");
  const root = mkdtempSync(join(tmpdir(), "nexcal-wa-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.DATABASE_URL = source.url;
  delete process.env.NEXCAL_REMINDER_DELIVERY_DISABLED;
  delete process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED;
  const { prisma } = await import("../src/lib/prisma");
  const { prepareWhatsAppDelivery } = await import("../src/lib/whatsapp-recovery");
  const { dispatchNextBookingReminder: send } = await import("../src/lib/booking-reminders");
  const { dispatchNextBookingLifecycle: notify } = await import("../src/lib/booking-lifecycle-queue");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  // Exercise the actual MultiWA payload builder while keeping all traffic in process.
  const deliveries: { to: string; text: string }[] = [];
  const gateway = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    deliveries.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 200 });
  });
  const messages = t.mock.fn(async () => {});
  const transport = { whatsapp: messages, calendar: async (): Promise<never> => { throw Error("Unexpected calendar job"); } };
  const user = await prisma.user.create({ data: {
    name: "Simulasi", role: "OWNER", hashedPassword: "unused", email: "desk@example.invalid",
    organization: { create: { name: "Klinik Simulasi", slug: "simulasi", whatsappRemindersEnabled: true,
      multiwaUrl: "https://example.invalid", multiwaApiKey: "mock", multiwaSessionId: "mock" } },
    serviceTypes: { create: { name: "Konsultasi", duration: 30 } },
  }, include: { serviceTypes: true } });
  const due = new Date(Date.now() - 60000);
  async function schedule(id: string, days: number, patientPhone = "080000000000") {
    const startTime = new Date(+due + days * 86400000);
    await prisma.booking.create({ data: { id, userId: user.id, serviceTypeId: user.serviceTypes[0].id,
      patientName: "Simulasi", patientPhone, date: startTime, startTime,
      endTime: new Date(+startTime + 1800000), status: "CONFIRMED", whatsappReminderOptIn: true } });
    await prisma.bookingReminder.update({ where: { bookingId: id }, data: { scheduledFor: due, nextAttemptAt: due } });
  }
  try {
    await schedule("paid", 2);
    await schedule("withdrawn", 3);
    await schedule("inflight", 4);
    await schedule("reviewed", 8);
    await prisma.bookingReminder.update({ where: { bookingId: "reviewed" },
      data: { status: "FAILED", failureReason: "provider_rejected" } });
    const resolved = await prisma.whatsAppFollowUp.findFirstOrThrow({ where: { bookingId: "reviewed" } });
    const assignment = await prisma.whatsAppHandlingEvent.create({ data: {
      followUpId: resolved.id, bookingId: resolved.bookingId, kind: "reminder", actorId: user.id, actorName: user.name,
      action: "claim", at: due, expiresAt: new Date(+due + 600000),
    } });
    await prisma.whatsAppFollowUp.update({ where: { id: resolved.id },
      data: { reviewedAt: new Date(), actorId: user.id, actorName: user.name, outcome: "manual",
        reviewedVisitAt: new Date(+due + 8 * 86400000), reviewedPractitioner: user.name } });
    const pending = new Date(+due + 6 * 86400000);
    await prisma.booking.create({ data: { id: "expired", userId: user.id, serviceTypeId: user.serviceTypes[0].id,
      date: pending, startTime: pending, endTime: new Date(+pending + 1800000), status: "PENDING",
      patientName: "Simulasi", patientPhone: "080000000000", paymentGateway: "MIDTRANS",
      paymentDueAt: due, paymentStatus: "UNPAID", whatsappReminderOptIn: true } });
    const later = new Date(+pending + 86400000);
    await prisma.booking.create({ data: { id: "waiting", userId: user.id, serviceTypeId: user.serviceTypes[0].id,
      date: later, startTime: later, endTime: new Date(+later + 1800000), status: "PENDING",
      patientName: "Simulasi", patientPhone: "81 90-1234-5678", whatsappReminderOptIn: true } });
    await prisma.bookingReminder.update({ where: { bookingId: "inflight" },
      data: { status: "SENDING", claimedAt: new Date(), claimId: "1206f319-f0b9-472b-a39b-e0986939d8e7" } });
    await prisma.bookingLifecycleJob.create({ data: { bookingId: "paid", channel: "whatsapp", kind: "confirmed" } });
    assert.equal(await prepareWhatsAppDelivery(), false, "An upgrade is not a restore");
    execFileSync("sh", ["scripts/backup.sh", root.replaceAll("\\", "/"), ...source.options], { env: source.env });
    const dump = readFileSync(join(root, readdirSync(root)[0], "clinic.dump"));
    await send("paid");
    await notify(transport, "paid");
    await prisma.booking.update({ where: { id: "withdrawn" }, data: { whatsappReminderOptIn: false } });
    assert.equal((await expireDepositHolds(prisma, {})).count, 1);
    await notify(transport, "expired");
    assert.deepEqual([gateway.mock.callCount(), messages.mock.callCount()], [1, 2]);

    // Restore into an empty DB at the original connection URL in this disposable container.
    await prisma.$disconnect();
    const exec = (...args: string[]) => execFileSync("docker", ["exec", source.name, ...args]);
    exec("psql", "-U", source.role, "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-c", "ALTER DATABASE clinic RENAME TO previous");
    exec("createdb", "-U", source.role, "clinic");
    execFileSync("docker", ["exec", "-i", source.name, "pg_restore", "--exit-on-error", "--single-transaction",
      "-U", source.role, "-d", "clinic"], { input: dump });

    const starts = await Promise.all([prepareWhatsAppDelivery(), prepareWhatsAppDelivery()]);
    assert.deepEqual(starts.sort(), [false, true]);
    await Promise.all([send("paid"), send("withdrawn"), notify(transport, "paid")]);
    assert.equal((await expireDepositHolds(prisma, {})).count, 1);
    await notify(transport, "expired");
    assert.deepEqual([gateway.mock.callCount(), messages.mock.callCount()], [1, 2], "Recovery cannot prove the old cancellation was never sent");
    assert.equal(await prisma.bookingReminder.count({ where: { status: "FAILED", failureReason: "restore_review", claimId: null } }), 3);
    const confirmed = await prisma.booking.update({ where: { id: "waiting" }, data: { status: "CONFIRMED" },
      include: { whatsappReminder: true, lifecycleJobs: true } });
    assert.equal(confirmed.whatsappReminderOptIn, false);
    assert.equal(confirmed.whatsappReminder, null);
    assert.equal(confirmed.lifecycleJobs.find(job => job.channel === "whatsapp")?.reason, "restore_review");
    assert.equal(await prisma.whatsAppFollowUp.count({ where: { bookingId: "reviewed" } }), 1);
    assert.equal((await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: resolved.id } })).outcome, "manual");
    assert.deepEqual(await prisma.whatsAppHandlingEvent.findMany(), [assignment], "Recovery preserves handling history once");
    assert.equal(await prisma.whatsAppFollowUp.count({ where: { reason: "restore_review", reviewedAt: null } }), 6);
    const waiting = { bookingId: "waiting", channel: "whatsapp" };
    const held = await prisma.whatsAppFollowUp.findFirstOrThrow({ where: {
      bookingId: waiting.bookingId, kind: "confirmed", reason: "restore_review", reviewedAt: null,
    } });
    await notify(undefined, "waiting");
    assert.equal(gateway.mock.callCount(), 1);
    assert.equal((await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: held.id } })).reviewedAt, null);

    // A later schedule change creates a fresh notification outside the restore guard.
    const moved = new Date(+later + 3600000);
    await prisma.booking.update({ where: { id: waiting.bookingId },
      data: { startTime: moved, endTime: new Date(+moved + 1800000) } });
    await Promise.all([notify(undefined, "waiting"), notify(undefined, "waiting")]);
    const job = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: waiting } });
    assert.deepEqual([job.kind, job.state, job.reason, job.sendingRevision], ["rescheduled", "attention", "invalid_phone", null]);
    assert.equal(gateway.mock.callCount(), 1);
    const issues = () => prisma.whatsAppFollowUp.findMany({
      where: { bookingId: waiting.bookingId, reviewedAt: null }, select: { id: true, reason: true },
    });
    const open = await issues();
    assert.deepEqual(open.map(row => row.reason), ["invalid_phone"]);

    await schedule("new", 5);
    assert.equal(await prepareWhatsAppDelivery(), false, "Normal restart must preserve new consent");
    await Promise.all([send("new"), send("new"), notify(undefined, "waiting")]);
    assert.equal(gateway.mock.callCount(), 2);
    assert.deepEqual(await issues(), open);
    for (const [id, days, phone, expected] of [
      ["japan", 9, "+81 90-1234-5678", "819012345678"],
      ["local", 10, "0812-3456-7890", "6281234567890"],
    ] as const) {
      await schedule(id, days, phone);
      const visit = await prisma.booking.findUniqueOrThrow({ where: { id } });
      await prisma.bookingLifecycleJob.create({ data: { bookingId: id, channel: "whatsapp", kind: "confirmed" } });
      const before = deliveries.length;
      await notify(undefined, id);
      await send(id);
      assert.deepEqual(deliveries.slice(before).map(d => d.to), [expected, expected]);
      assert.ok(deliveries[before].text.includes("/booking/manage/" + visit.managementToken));
      assert.ok(!deliveries[before + 1].text.includes("/booking/manage/"));
    }
  } finally {
    await prisma.$disconnect();
  }
});
