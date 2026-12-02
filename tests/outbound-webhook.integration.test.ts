import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";

test("organization webhooks follow committed bookings and retry the identical delivery", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { recordMidtransPayment } = await import("../src/lib/payment/receipts");
  const { dispatchNextWebhook, cleanWebhookQueue } = await import("../src/lib/outbound-webhook-queue");
  const org = await prisma.organization.create({ data: { name: "Fixture", slug: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Other clinic", slug: randomUUID() } });
  const provider = await prisma.user.create({
    data: { name: "Provider", hashedPassword: "unused", role: "OWNER", organizationId: org.id,
      email: randomUUID() + "@example.invalid", serviceTypes: { create: { name: "Test", duration: 30 } } },
    include: { serviceTypes: true },
  });
  const staff = await prisma.user.create({
    data: { name: "Staff", hashedPassword: "unused", organizationId: org.id, email: randomUUID() + "@example.invalid" },
  });
  const outsider = await prisma.user.create({
    data: { name: "Other owner", role: "OWNER", hashedPassword: "unused", organizationId: other.id,
      email: randomUUID() + "@example.invalid" },
  });
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { userId: provider.id } } });
      await prisma.user.deleteMany({ where: { organizationId: { in: [org.id, other.id] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [org.id, other.id] } } });
    } finally { await prisma.$disconnect(); }
  });
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previousAuth = loader.cache[authPath];
  const authModule = new Module(authPath);
  let userId = provider.id;
  authModule.exports = { auth: async () => ({ user: { id: userId } }) };
  loader.cache[authPath] = authModule;
  t.after(() => {
    if (previousAuth) loader.cache[authPath] = previousAuth;
    else delete loader.cache[authPath];
  });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { getOutboundWebhookSettings, manageOutboundWebhook } = await import("../src/actions/outbound-webhook");
  const configure = (intent: string, url = "https://automation.example.invalid/private-path") => {
    const data = new FormData();
    data.set("intent", intent);
    data.set("url", url);
    data.set("secret", "my-fixture-signing-value-for-unit-test-123");
    return manageOutboundWebhook({ error: null, message: null }, data);
  };
  const startTime = new Date("2032-08-13T03:00:00.000Z");
  const endTime = new Date("2032-08-13T03:30:00.000Z");
  const bookingData = { userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, date: startTime,
    startTime, endTime, patientName: "Private Name", patientPhone: "0123456789", patientNotes: "Private Notes",
    totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" };

  await t.test("only owners can enable a destination and no historical events are queued", async () => {
    const historical = await prisma.booking.create({ data: bookingData });
    await prisma.booking.delete({ where: { id: historical.id } });
    userId = staff.id;
    assert.ok((await configure("save")).error);
    userId = provider.id;
    assert.ok((await configure("save", "https://127.0.0.1/private")).error);
    assert.equal((await configure("save")).error, null);
    assert.deepEqual(await getOutboundWebhookSettings(), { host: "automation.example.invalid", latest: null });
    userId = outsider.id;
    assert.deepEqual(await getOutboundWebhookSettings(), { host: null, latest: null });
    assert.ok((await configure("test")).error);
    userId = provider.id;
  });

  const endpoint = await prisma.outboundWebhook.findUniqueOrThrow({ where: { organizationId: org.id } });
  const count = () => prisma.webhookDelivery.count({ where: { endpointId: endpoint.id } });
  const booking = await prisma.booking.create({ data: bookingData });
  await t.test("rollback, repeated notifications and unrelated changes never create extra events", async () => {
    assert.equal(await count(), 1);
    await assert.rejects(prisma.$transaction(async tx => {
      await tx.booking.update({ where: { id: booking.id }, data: { status: "CANCELLED" } });
      throw Error("rollback");
    }));
    await recordMidtransPayment(booking.id, 175000, new Date());
    await recordMidtransPayment(booking.id, 175000, new Date());
    await prisma.booking.update({ where: { id: booking.id }, data: { status: "CONFIRMED", patientNotes: "Private" } });
    await prisma.booking.update({ where: { id: booking.id }, data: {
      startTime: new Date(+startTime + 3600_000), endTime: new Date(+endTime + 3600_000),
    } });
    await prisma.booking.update({ where: { id: booking.id }, data: { status: "CANCELLED" } });
    const events = await prisma.webhookDelivery.findMany({ where: { endpointId: endpoint.id }, orderBy: { sequence: "asc" } });
    assert.deepEqual(events.map(event => event.eventType), ["booking.created","booking.confirmed","booking.rescheduled","booking.cancelled"]);
    assert.deepEqual(events[0].booking, { id: booking.id, status: "PENDING", startAt: startTime.toISOString(), endAt: endTime.toISOString() });
  });

  await t.test("parallel claims, retries, and endpoint rotation preserve scope and booking order", async () => {
    const sent: string[] = [];
    const fail = async (_: unknown, body: string) => { sent.push(body); return false; };
    const claimed = await Promise.all([dispatchNextWebhook(fail), dispatchNextWebhook(fail)]);
    assert.deepEqual(claimed.sort(), [false, true]);
    assert.equal(sent.length, 1);
    assert.equal(await dispatchNextWebhook(fail), false);
    const parsed = JSON.parse(sent[0]);
    assert.deepEqual(Object.keys(parsed).sort(), ["booking", "id", "occurredAt", "type"]);
    const failed = await prisma.webhookDelivery.findUniqueOrThrow({ where: { id: parsed.id } });
    assert.equal(failed.attempts, 1);
    assert.equal(failed.state, "pending");
    assert.ok(failed.nextAttemptAt > new Date());
    await prisma.webhookDelivery.update({ where: { id: parsed.id }, data: { nextAttemptAt: new Date(0) } });
    await dispatchNextWebhook(async (destination, body) => {
      assert.equal(destination.url, endpoint.url);
      assert.equal(body, sent[0]);
      return true;
    });
    for (const eventType of ["booking.confirmed", "booking.rescheduled", "booking.cancelled"]) {
      assert.equal(await dispatchNextWebhook(async (_, body) => JSON.parse(body).type === eventType), true);
    }
    assert.equal((await getOutboundWebhookSettings()).latest?.state, "delivered");
    assert.equal((await configure("test")).error, null);
    const latest = (await getOutboundWebhookSettings()).latest;
    assert.deepEqual(latest, { type: "webhook.test", state: "pending", attempts: 0 });
    assert.equal((await configure("save", "https://new.example.invalid/secret")).error, null);
    assert.equal(await count(), 0);
    assert.equal(await dispatchNextWebhook(fail), false);
    assert.equal((await configure("test")).error, null);
    await prisma.webhookDelivery.updateMany({ where: { endpoint: { organizationId: org.id } },
      data: { attempts: 4, nextAttemptAt: new Date(0) } });
    await dispatchNextWebhook(fail);
    assert.equal((await getOutboundWebhookSettings()).latest?.state, "failed");
    assert.equal(await dispatchNextWebhook(fail), false);
    assert.equal((await configure("test")).error, null);
    await prisma.webhookDelivery.updateMany({ where: { endpoint: { organizationId: org.id }, state: "pending" },
      data: { attempts: 5, nextAttemptAt: new Date(0) } });
    await cleanWebhookQueue();
    assert.equal((await getOutboundWebhookSettings()).latest?.state, "failed");
    assert.equal((await configure("disable")).error, null);
    assert.deepEqual(await getOutboundWebhookSettings(), { host: null, latest: null });
  });

  await t.test("a stale sender cannot overwrite a reclaimed lease and cleanup retains pending deliveries", async () => {
    assert.equal((await configure("save")).error, null);
    assert.equal((await configure("test")).error, null);
    const activeEndpoint = await prisma.outboundWebhook.findUniqueOrThrow({ where: { organizationId: org.id } });
    let claimed!: () => void;
    let release!: (response: boolean) => void;
    const hasClaim = new Promise<void>(resolve => { claimed = resolve; });
    const blockedResponse = new Promise<boolean>(resolve => { release = resolve; });
    const original = dispatchNextWebhook(async () => { claimed(); return blockedResponse; });
    try {
      await hasClaim;
      await prisma.webhookDelivery.updateMany({ where: { endpointId: activeEndpoint.id }, data: { nextAttemptAt: new Date(0) } });
      assert.equal(await dispatchNextWebhook(async () => true), true);
    } finally {
      release(false);
      await original;
    }
    assert.deepEqual((await getOutboundWebhookSettings()).latest, { type: "webhook.test", state: "delivered", attempts: 2 });
    assert.equal((await configure("test")).error, null);
    await prisma.webhookDelivery.updateMany({ where: { endpointId: activeEndpoint.id }, data: { occurredAt: new Date(0) } });
    await cleanWebhookQueue();
    const retained = await prisma.webhookDelivery.findMany({ where: { endpointId: activeEndpoint.id }, select: { state: true } });
    assert.deepEqual(retained, [{ state: "pending" }]);
    assert.equal((await configure("disable")).error, null);
  });
});
