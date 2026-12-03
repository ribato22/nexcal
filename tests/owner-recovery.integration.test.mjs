import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client/index.js";
import { compare, hash } from "bcryptjs";
import { request } from "playwright-core";

const url = process.env.NEXCAL_TEST_DATABASE_URL;
const entry = fileURLToPath(new URL("../prisma/recover-owner.mjs", import.meta.url));

async function recover(email, password, args = ["--stdin"]) {
  const cli = spawn(process.execPath, [entry, ...args], { env: { ...process.env, DATABASE_URL: url } });
  let output = "";
  for (const pipe of [cli.stdout, cli.stderr]) {
    pipe.on("data", chunk => { output += chunk; });
  }
  const exit = new Promise((resolve, reject) => { cli.once("error", reject); cli.once("close", resolve); });
  cli.stdin.end(JSON.stringify({ email, password }));
  const code = await exit;
  assert.ok(!output.includes(password), "A password appeared in command output.");
  return { code, output };
}

async function clinicFixture(t) {
  assert.ok(url, "Use a migrated, disposable PostgreSQL database.");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const oldPassword = randomUUID();
  const hashedPassword = await hash(oldPassword, 4);
  const key = randomUUID();
  const org = await db.organization.create({ data: { name: "Klinik Simulasi", slug: "owner-recovery-" + key } });
  t.after(async () => {
    try {
      await db.paymentReceipt.deleteMany({ where: { booking: { user: { organizationId: org.id } } } });
      await db.booking.deleteMany({ where: { user: { organizationId: org.id } } });
      await db.user.deleteMany({ where: { organizationId: org.id } });
      await db.organization.delete({ where: { id: org.id } });
    } finally { await db.$disconnect(); }
  });
  async function account(name, role, data = {}) {
    return db.user.create({ data: { organizationId: org.id, name, email: name + "-" + key + "@example.invalid", hashedPassword, role, ...data } });
  }
  return { db, account, oldPassword };
}

test("operator recovers only the named active owner and preserves the booking and its receipts", async t => {
  const { db, account, oldPassword } = await clinicFixture(t);
  const owner = await account("Owner", "OWNER", { googleCalendarGrantId: randomUUID(), googleLinkHash: "pending-simulation" });
  const other = await account("Owner2", "OWNER");
  const staff = await account("Staff", "STAFF");
  const inactive = await account("Inactive", "OWNER", { deactivatedAt: new Date() });
  const service = await db.serviceType.create({ data: { name: "Konsultasi simulasi", duration: 30, price: 350000, userId: owner.id } });
  const now = new Date();
  const booking = await db.booking.create({ data: {
    userId: owner.id, serviceTypeId: service.id, date: now, startTime: now, endTime: new Date(+now + 1800000),
    patientName: "Pasien simulasi", patientPhone: "000000", totalPrice: 350000, dpAmount: 175000,
    paymentStatus: "PAID", status: "CONFIRMED",
    receipts: { create: [{ amount: 175000, source: "MIDTRANS", receivedAt: now },
      { amount: 175000, source: "MANUAL", cashierMethod: "BANK_TRANSFER", receivedAt: now }] },
  } });
  const snapshot = () => db.booking.findUniqueOrThrow({ where: { id: booking.id }, include: { receipts: { orderBy: { id: "asc" } } } });
  const before = await snapshot();
  const newPassword = randomUUID();
  const success = await recover(owner.email, newPassword);
  assert.equal(success.code, 0, success.output);
  const updated = await db.user.findUniqueOrThrow({ where: { id: owner.id } });
  assert.equal(await compare(newPassword, updated.hashedPassword), true);
  assert.equal(await compare(oldPassword, updated.hashedPassword), false);
  assert.equal(updated.googleCalendarGrantId, owner.googleCalendarGrantId);
  assert.equal(updated.googleLinkHash, null);
  assert.equal(updated.sessionVersion, 1);
  for (const email of [staff.email, inactive.email, owner.email.toLowerCase(), "missing@example.invalid"]) {
    assert.equal((await recover(email, randomUUID())).code, 1);
  }
  for (const password of ["too-short", "界".repeat(25)]) assert.equal((await recover(owner.email, password)).code, 1);
  assert.equal((await recover(owner.email, newPassword, [])).code, 1);
  assert.equal(await db.user.count({ where: { organizationId: owner.organizationId } }), 4);
  for (const unchanged of [updated, other, staff, inactive]) {
    assert.deepEqual(await db.user.findUniqueOrThrow({ where: { id: unchanged.id } }), unchanged);
  }
  assert.equal(before.receipts.length, 2);
  assert.equal(before.receipts.reduce((total, receipt) => total + receipt.amount, 0), 350000);
  assert.deepEqual(await snapshot(), before);
});

test("owner recovery ends all earlier sign-ins while the other account stays signed in", { timeout: 150000 }, async t => {
  const { account, oldPassword } = await clinicFixture(t);
  const owner = await account("Owner", "OWNER");
  const colleague = await account("Colleague", "OWNER");
  const server = fork(fileURLToPath(new URL("./fixtures/booking-browser-server.mjs", import.meta.url)), [], {
    execArgv: [], env: { ...process.env, NODE_ENV: "development", DATABASE_URL: url, AUTH_SECRET: randomUUID(),
      NEXT_TELEMETRY_DISABLED: "1", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const baseURL = await new Promise((resolve, reject) => {
    server.once("message", message => resolve(message.url));
    server.once("exit", code => reject(Error("Test server exited " + code)));
  });
  async function signIn(email, password) {
    const client = await request.newContext({ baseURL });
    t.after(() => client.dispose());
    const { csrfToken } = await (await client.get("/api/auth/csrf")).json();
    await client.post("/api/auth/callback/credentials", { form: { csrfToken, email, password }, maxRedirects: 0 });
    return client;
  }
  const identity = async client => (await (await client.get("/api/auth/session")).json())?.user?.id ?? null;
  const earlier = await signIn(owner.email, oldPassword);
  const second = await signIn(owner.email, oldPassword);
  const unaffected = await signIn(colleague.email, oldPassword);
  assert.deepEqual(await Promise.all([earlier, second, unaffected].map(identity)), [owner.id, owner.id, colleague.id]);
  const newPassword = randomUUID();
  const recovered = await recover(owner.email, newPassword);
  assert.equal(recovered.code, 0, recovered.output);
  const protectedExport = await second.get("/api/reports/receipts?period=2026-12-01");
  assert.ok([401, 403].includes(protectedExport.status()), "Old sign-in unexpectedly retained access to receipts.");
  assert.deepEqual(await Promise.all([earlier, second, unaffected].map(identity)), [null, null, colleague.id]);
  assert.equal(await identity(await signIn(owner.email, oldPassword)), null);
  assert.equal(await identity(await signIn(owner.email, newPassword)), owner.id);
});
