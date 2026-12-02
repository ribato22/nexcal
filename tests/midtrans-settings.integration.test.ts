import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";

test("Midtrans settings validate the complete submission before updating the owner's organization", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const sandboxServer = "SB-Mid-server-fixtureA_123";
  const sandboxClient = "SB-Mid-client-fixtureB-456";
  const productionServer = "Mid-server-fixtureC_789";
  const productionClient = "Mid-client-fixtureD-123";
  const ownerFixture = () => ({ name: "Owner", email: randomUUID() + "@example.invalid", hashedPassword: "unused", role: "OWNER" as const });

  // Reproduce a mixed configuration already saved by an older installation.
  const organization = await prisma.organization.create({
    data: {
      name: "Settings fixture", slug: randomUUID(),
      midtransIsProd: false, midtransServerKey: sandboxServer, midtransClientKey: productionClient,
      members: { create: ownerFixture() },
    },
    include: { members: { select: { id: true } } },
  });
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: organization.members[0].id } });
      await prisma.organization.delete({ where: { id: organization.id } });
    } finally {
      await prisma.$disconnect();
    }
  });
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previousAuth = loader.cache[authPath];
  const authModule = new Module(authPath);
  let role = "OWNER";
  let organizationId = organization.id;
  let userId = organization.members[0].id;
  authModule.exports = { auth: async () => ({ user: { id: userId, role, organizationId } }) };
  loader.cache[authPath] = authModule;
  t.after(() => {
    if (previousAuth) loader.cache[authPath] = previousAuth;
    else delete loader.cache[authPath];
  });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { getOrgSettings, saveMidtransSettings } = await import("../src/actions/settings");

  function readSettings() {
    return prisma.organization.findUniqueOrThrow({
      where: { id: organization.id },
      select: { midtransIsProd: true, midtransServerKey: true, midtransClientKey: true },
    });
  }
  function submit(server: string, client: string, production: boolean, signingKey?: string, removeSigningKey = false, removeServerKey = false) {
    const form = new FormData();
    form.set("midtransServerKey", server);
    form.set("midtransClientKey", client);
    if (production) form.set("midtransIsProd", "true");
    if (signingKey !== undefined) form.set("midtransSignatureSecretKey", signingKey);
    if (removeSigningKey) form.set("removeMidtransSignatureSecretKey", "true");
    if (removeServerKey) form.set("removeMidtransServerKey", "true");
    return saveMidtransSettings({ error: null, success: false }, form);
  }
  async function storedSigningKey() {
    const row = await prisma.organization.findUniqueOrThrow({
      where: { id: organization.id }, select: { midtransSignatureSecretKey: true },
    });
    return row.midtransSignatureSecretKey;
  }
  await t.test("legacy mixed settings block checkout and verification even with valid environment credentials", async (t) => {
    const { MidtransProvider } = await import("../src/lib/payment/midtrans");
    const { isPaymentEnabled } = await import("../src/lib/payment/core");
    const fallback = {
      MIDTRANS_SERVER_KEY: sandboxServer, MIDTRANS_CLIENT_KEY: sandboxClient,
      MIDTRANS_SIGNATURE_SECRET_KEY: "", MIDTRANS_IS_PRODUCTION: "false",
    };
    for (const [name, value] of Object.entries(fallback)) {
      const previous = process.env[name];
      process.env[name] = value;
      t.after(() => {
        if (previous === undefined) delete process.env[name];
        else process.env[name] = previous;
      });
    }
    assert.equal(await isPaymentEnabled(), true);
    const fetch = t.mock.method(globalThis, "fetch", async () => Response.error());
    const provider = new MidtransProvider(organization.id);
    for (const server of [sandboxServer, productionServer, "  "]) {
      await prisma.organization.update({ where: { id: organization.id }, data: { midtransServerKey: server } });
      assert.equal(await isPaymentEnabled(organization.id), false);
      const checkout = await provider.createTransaction({
        bookingId: "booking1", amount: 75000, customerName: "Fixture",
        customerPhone: "0000000000", serviceName: "Session",
      });
      assert.equal(checkout.success, false);
      const result = await provider.verifyNotification({
        order_id: "NEXCAL-booking1", status_code: "200", gross_amount: "75000.00", signature_key: "0".repeat(128),
      }, "booking1", 75000);
      assert.equal(result.status, "UNAVAILABLE");
    }
    assert.equal(fetch.mock.callCount(), 0);
    await prisma.organization.update({ where: { id: organization.id }, data: { midtransServerKey: sandboxServer } });
  });
  for (const [description, server, client, production] of [
    ["mixed keys in sandbox", sandboxServer, productionClient, false],
    ["mixed keys in production", productionServer, sandboxClient, true],
    ["production pair in sandbox", productionServer, productionClient, false],
    ["switching to production with sandbox keys", sandboxServer, sandboxClient, true],
    ["a production Server Key alone in sandbox", productionServer, "", false],
    ["a sandbox Client Key alone in production", "", sandboxClient, true],
    ["client key in the server field", sandboxClient, "", false],
    ["server key in the client field", sandboxServer, sandboxServer, false],
    ["server key with no suffix", "SB-Mid-server-", sandboxClient, false],
    ["unrecognized client prefix", productionServer, "unknown-fixture", true],
    ["whitespace within a key", "SB-Mid-server-fi xture", sandboxClient, false],
  ] as const) {
    await t.test(`rejects ${description} without changing any saved value`, async () => {
      const before = await readSettings();
      const result = await submit(server, client, production);
      assert.equal(result.success, false);
      assert.ok(result.error);
      for (const value of [server, client]) {
        if (value && !value.endsWith("-")) assert.ok(!result.error.includes(value), "Do not expose key values in errors");
      }
      assert.deepEqual(await readSettings(), before);
    });
  }

  for (const [description, server, client, production, storedServer, storedClient] of [
    ["repairs an existing mixed pair", sandboxServer, sandboxClient, false, sandboxServer, sandboxClient],
    ["switches to production with matching credentials", productionServer, productionClient, true, productionServer, productionClient],
    ["trims pasted keys", ` \t${sandboxServer}\n`, `\n${sandboxClient} `, false, sandboxServer, sandboxClient],
    ["accepts redirect checkout without a Client Key", productionServer, "", true, productionServer, null],
    ["accepts a matching Client Key entered before the Server Key", "", sandboxClient, false, null, sandboxClient],
    ["clears the configuration", "", "  ", false, null, null],
  ] as const) {
    await t.test(description, async () => {
      const result = await submit(server, client, production, undefined, false, storedServer === null);
      assert.deepEqual(result, { error: null, success: true });
      assert.deepEqual(await readSettings(), {
        midtransIsProd: production, midtransServerKey: storedServer, midtransClientKey: storedClient,
      });
    });
  }
  const sandboxSigningKey = "fixture-signature_A/7+2";
  const productionSigningKey = "fixture-signature_B:8";
  await t.test("saves a separate opaque signing key and returns only its configured status", async () => {
    assert.equal((await submit(sandboxServer, "", false, ` ${sandboxSigningKey}\n`)).success, true);
    assert.equal(await storedSigningKey(), sandboxSigningKey);
    const settings = await getOrgSettings();
    assert.equal(settings?.hasMidtransSignatureSecretKey, true);
    assert.equal(JSON.stringify(settings).includes(sandboxSigningKey), false);
  });
  await t.test("omitting the secret or leaving it blank preserves it within the same mode", async () => {
    for (const field of [undefined, ""]) {
      assert.equal((await submit(sandboxServer, sandboxClient, false, field)).success, true);
      assert.equal(await storedSigningKey(), sandboxSigningKey);
    }
  });
  await t.test("another owner manages only their own organization's signing key", async () => {
    const other = await prisma.organization.create({
      data: { name: "Second merchant", slug: randomUUID(), members: { create: ownerFixture() } },
      include: { members: { select: { id: true } } },
    });
    try {
      organizationId = other.id;
      userId = other.members[0].id;
      assert.equal((await getOrgSettings())?.hasMidtransSignatureSecretKey, false);
      assert.equal((await submit(productionServer, "", true, productionSigningKey)).success, true);
      assert.equal((await getOrgSettings())?.hasMidtransSignatureSecretKey, true);
      assert.equal(await storedSigningKey(), sandboxSigningKey);
    } finally {
      organizationId = organization.id;
      userId = organization.members[0].id;
      await prisma.user.delete({ where: { id: other.members[0].id } });
      await prisma.organization.delete({ where: { id: other.id } });
    }
  });
  await t.test("cannot switch modes with the stored signing key implicitly or by reentering it", async () => {
    const before = await readSettings();
    for (const field of [undefined, "", sandboxSigningKey]) {
      assert.equal((await submit(productionServer, productionClient, true, field)).success, false);
      assert.deepEqual(await readSettings(), before);
      assert.equal(await storedSigningKey(), sandboxSigningKey);
    }
  });
  await t.test("rejects a malformed secret or conflicting replacement and removal without partial writes", async () => {
    const before = await readSettings();
    for (const [value, remove] of [["bad secret", false], [productionSigningKey, true]] as const) {
      const result = await submit(productionServer, productionClient, true, value, remove);
      assert.equal(result.success, false);
      assert.ok(result.error && !result.error.includes(value));
      assert.deepEqual(await readSettings(), before);
      assert.equal(await storedSigningKey(), sandboxSigningKey);
    }
  });
  await t.test("changes mode with a new signing key, and explicitly clears it when returning to legacy mode", async () => {
    assert.equal((await submit(productionServer, productionClient, true, productionSigningKey)).success, true);
    assert.equal(await storedSigningKey(), productionSigningKey);
    assert.equal((await submit(sandboxServer, sandboxClient, false, "", true)).success, true);
    assert.equal(await storedSigningKey(), null);
    assert.equal((await getOrgSettings())?.hasMidtransSignatureSecretKey, false);
  });
  await t.test("a concurrent save from the old mode cannot carry the newly replaced secret back with it", async () => {
    assert.equal((await submit(sandboxServer, "", false, sandboxSigningKey)).success, true);
    const [changeMode] = await Promise.all([
      submit(productionServer, "", true, productionSigningKey),
      submit(sandboxServer, sandboxClient, false),
    ]);
    assert.equal(changeMode.success, true);
    assert.deepEqual(await readSettings(), { midtransIsProd: true, midtransServerKey: productionServer, midtransClientKey: null });
    assert.equal(await storedSigningKey(), productionSigningKey);
  });
  await t.test("staff cannot save otherwise valid credentials or read their configured status", async () => {
    role = "STAFF";
    const before = await readSettings();
    assert.equal((await submit(productionServer, productionClient, true, "", true)).success, false);
    assert.equal(await getOrgSettings(), null);
    assert.equal(await storedSigningKey(), productionSigningKey);
    assert.deepEqual(await readSettings(), before);
  });
});
