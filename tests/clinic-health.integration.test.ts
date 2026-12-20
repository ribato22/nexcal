import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addMinutes, subHours } from "date-fns";

test("only active owners can read clinic health, without credentials or other clinics' activity", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED = "true";
  const { prisma } = await import("../src/lib/prisma");
  const { readClinicHealth } = await import("../src/lib/clinic-health");
  const secret = "confidential-" + randomUUID();
  const clinics = await Promise.all(["A", "B"].map(name => prisma.organization.create({
    data: { name, slug: randomUUID(), midtransServerKey: "SB-Mid-server-" + secret,
      whatsappRemindersEnabled: true, multiwaApiKey: secret,
      outboundWebhook: { create: { url: "https://example.invalid/" + secret, secret } },
    },
  })));
  const scope = { organizationId: { in: clinics.map(c => c.id) } };
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: scope } });
      await prisma.user.deleteMany({ where: scope });
      await prisma.organization.deleteMany({ where: { id: scope.organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  for (const { id: organizationId } of clinics) {
    const user = (role: "OWNER" | "RECEPTIONIST") => prisma.user.create({ data: {
      role, organizationId, name: secret, hashedPassword: "unused", email: randomUUID() + "@example.invalid",
      googleRefreshToken: secret, googleCalendarGrantId: randomUUID(),
    } });
    const owner = await user("OWNER");
    const desk = await user("RECEPTIONIST");
    const service = await prisma.serviceType.create({ data: { userId: owner.id, name: secret, duration: 30 } });
    const date = new Date();
    await prisma.booking.create({ data: {
      date, startTime: date, endTime: addMinutes(date, 30), userId: owner.id, serviceTypeId: service.id,
      patientName: secret, patientPhone: secret, paymentStatus: "REVIEW", midtransNextCheckAt: subHours(date, 2),
      lifecycleJobs: { create: { channel: "calendar", kind: "confirmed", state: "failed" } },
      whatsappReminder: { create: { status: "FAILED", scheduledFor: date, nextAttemptAt: date } },
    } });
    const missed = await prisma.booking.create({ data: {
      date, startTime: date, endTime: addMinutes(date, 30), userId: owner.id, serviceTypeId: service.id,
      patientName: secret, patientPhone: secret, paymentStatus: "FAILED", status: "CANCELLED",
      paymentGateway: "MIDTRANS", paymentDueAt: subHours(date, 30), paymentRefId: secret,
      midtransRecoveryChecks: { create: { attempt: 1, scheduledFor: subHours(date, 30), startedAt: date,
        finishedAt: date, outcome: "REFUND_NOTICE", needsReview: true } },
    } });
    await prisma.webhookDelivery.create({ data: {
      endpoint: { connect: { organizationId } }, eventType: "booking.confirmed", state: "failed",
    } });
    assert.equal(await readClinicHealth(desk.id), null);
    const result = await readClinicHealth(owner.id);
    assert.ok(result);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.deepEqual(result.midtrans, { mode: "sandbox", paused: true, overdue: 1, review: 2 });
    await prisma.booking.update({ where: { id: missed.id }, data: { paymentStatus: "REVIEW" } });
    assert.equal((await readClinicHealth(owner.id))?.midtrans.review, 2, "count each reservation once");
    await prisma.booking.update({ where: { id: missed.id }, data: {
      paymentStatus: "FAILED", midtransRecoveryChecks: { updateMany: { where: {}, data: { needsReview: false } } },
    } });
    assert.equal((await readClinicHealth(owner.id))?.midtrans.review, 1, "resolved checks are history only");
    assert.deepEqual(result.calendar, { linked: 1, total: 1, failed: 1, paused: true });
    assert.deepEqual(result.whatsapp, { mode: "incomplete", paused: true, failed: 1 });
    assert.equal(result.webhook.failed, 1);
    assert.equal(result.webhook.configured, true);
    await prisma.user.update({ where: { id: owner.id }, data: { deactivatedAt: date } });
    assert.equal(await readClinicHealth(owner.id), null);
  }
});
