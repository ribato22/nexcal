import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";

test("owners can maintain organization credentials without reading stored secrets", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const original = {
    multiwaUrl: "https://messages.example.invalid", multiwaApiKey: "fixture-wa-private",
    multiwaSessionId: "clinic", gcalClientId: "public-client", gcalClientSecret: "fixture-oauth-private",
    midtransServerKey: "SB-Mid-server-fixturePrivate", midtransSignatureSecretKey: "fixture-signing-private",
  };
  const org = await prisma.organization.create({
    data: { name: "Privacy fixture", slug: randomUUID(), ...original,
      members: { create: { name: "Owner", email: randomUUID() + "@example.invalid", hashedPassword: "unused", role: "OWNER" } } },
    select: { id: true, members: { select: { id: true } } },
  });
  const user = { id: org.members[0].id, role: "OWNER", organizationId: org.id };
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const mockAuth = new Module(authPath);
  mockAuth.exports = { auth: async () => ({ user }) };
  loader.cache[authPath] = mockAuth;
  t.mock.method(nextCache, "revalidatePath", () => {});
  t.after(async () => {
    if (previous) loader.cache[authPath] = previous;
    else delete loader.cache[authPath];
    try {
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });
  const { getOrgSettings, saveGcalSettings, saveMultiwaSettings, saveMidtransSettings } = await import("../src/actions/settings");
  const state = { error: null, success: false };
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };
  const read = () => prisma.organization.findUniqueOrThrow({ where: { id: org.id } });
  const wa = { multiwaUrl: original.multiwaUrl, multiwaSessionId: "desk" };
  const google = { gcalClientId: original.gcalClientId };

  await t.test("serialized settings expose only presence flags for all four secrets", async () => {
    const view = await getOrgSettings();
    assert.ok(view);
    for (const field of ["multiwaApiKey", "gcalClientSecret", "midtransServerKey", "midtransSignatureSecretKey"] as const) {
      assert.equal(Object.hasOwn(view, field), false, field);
      assert.equal(JSON.stringify(view).includes(original[field]), false, field);
      assert.equal(Reflect.get(view, "has" + field[0].toUpperCase() + field.slice(1)), true, field);
    }
  });
  await t.test("saving unchanged settings keeps all stored keys", async () => {
    assert.equal((await saveMultiwaSettings(state, form(wa))).success, true);
    assert.equal((await saveGcalSettings(state, form({ ...google, gcalClientSecret: "" }))).success, true);
    assert.equal((await saveMidtransSettings(state, form({ midtransServerKey: "", midtransClientKey: "" }))).success, true);
    const saved = await read();
    for (const field of ["multiwaApiKey", "gcalClientSecret", "midtransServerKey", "midtransSignatureSecretKey"] as const) {
      assert.equal(saved[field], original[field]);
    }
    assert.equal(saved.multiwaSessionId, "desk");
  });
  await t.test("reminders require explicit clinic opt-in and a complete MultiWA configuration", async () => {
    assert.equal((await getOrgSettings())?.whatsappRemindersEnabled, false);
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, multiwaSessionId: "", whatsappRemindersEnabled: "true" }))).success, false);
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, whatsappRemindersEnabled: "true" }))).success, true);
    assert.equal((await saveMultiwaSettings(state, form(wa))).success, true);
    assert.equal((await getOrgSettings())?.whatsappRemindersEnabled, true);
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, whatsappRemindersEnabled: "false" }))).success, true);
    assert.equal((await getOrgSettings())?.whatsappRemindersEnabled, false);
  });
  await t.test("changing the destination, OAuth client or merchant mode cannot silently carry an old key", async () => {
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, multiwaUrl: "https://new.example.invalid" }))).success, false);
    assert.equal((await saveGcalSettings(state, form({ gcalClientId: "another-public-client" }))).success, false);
    assert.equal((await saveMidtransSettings(state, form({ midtransIsProd: "true", removeMidtransSignatureSecretKey: "true" }))).success, false);
    const saved = await read();
    assert.equal(saved.multiwaUrl, original.multiwaUrl);
    assert.equal(saved.gcalClientId, original.gcalClientId);
    assert.equal(saved.midtransIsProd, false);
    assert.equal(saved.midtransSignatureSecretKey, original.midtransSignatureSecretKey);
  });
  await t.test("replacement and explicit removal are separate operations", async () => {
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, multiwaApiKey: "fixture-replacement", removeMultiwaApiKey: "true" }))).success, false);
    assert.equal((await saveGcalSettings(state, form({ ...google, gcalClientSecret: "fixture-replacement", removeGcalClientSecret: "true" }))).success, false);
    assert.equal((await saveMidtransSettings(state, form({ midtransServerKey: original.midtransServerKey, removeMidtransServerKey: "true" }))).success, false);
    const replacement = { gcalClientId: "another-public-client", gcalClientSecret: "another-private-fixture" };
    assert.equal((await saveGcalSettings(state, form(replacement))).success, true);
    assert.equal((await read()).gcalClientSecret, replacement.gcalClientSecret);
    assert.equal((await saveGcalSettings(state, form({ gcalClientId: replacement.gcalClientId, removeGcalClientSecret: "true" }))).success, true);
    assert.equal((await saveMultiwaSettings(state, form({ ...wa, removeMultiwaApiKey: "true" }))).success, true);
    assert.equal((await saveMidtransSettings(state, form({ removeMidtransServerKey: "true" }))).success, true);
    const view = await getOrgSettings();
    assert.equal(view?.hasGcalClientSecret, false);
    assert.equal(view?.hasMultiwaApiKey, false);
    assert.equal(view?.hasMidtransServerKey, false);
    assert.equal(view?.hasMidtransSignatureSecretKey, true);
  });
  await t.test("legacy credentials in public fields stay hidden until explicitly corrected", async () => {
    const legacyUrl = "https://user:legacy-secret@messages.example.invalid/api?token=old";
    await prisma.organization.update({ where: { id: org.id }, data: {
      multiwaUrl: legacyUrl, midtransClientKey: original.midtransServerKey,
    } });
    const view = await getOrgSettings();
    assert.equal(view?.multiwaUrl, null);
    assert.equal(view?.midtransClientKey, null);
    assert.equal(view?.needsMultiwaUrlReview, true);
    assert.equal(view?.needsMidtransClientKeyReview, true);
    assert.equal(JSON.stringify(view).includes("legacy-secret"), false);
    assert.equal(JSON.stringify(view).includes(original.midtransServerKey), false);
    assert.equal((await saveMultiwaSettings(state, form({ multiwaUrl: "" }))).success, false);
    assert.equal((await saveMidtransSettings(state, form({ midtransClientKey: "" }))).success, false);
    assert.equal((await read()).multiwaUrl, legacyUrl);
    assert.equal((await read()).midtransClientKey, original.midtransServerKey);
    assert.equal((await saveMultiwaSettings(state, form({ multiwaUrl: legacyUrl }))).success, false);
    assert.equal((await saveMultiwaSettings(state, form({ ...wa }))).success, true);
    assert.equal((await saveMidtransSettings(state, form({ clearLegacyMidtransClientKey: "true" }))).success, true);
    assert.equal((await read()).midtransClientKey, null);
  });
  await t.test("a demoted owner's stale session cannot view or replace keys", async () => {
    await prisma.user.update({ where: { id: user.id }, data: { role: "STAFF" } });
    assert.equal(await getOrgSettings(), null);
    assert.equal((await saveGcalSettings(state, form({ ...google, gcalClientSecret: "fixture-invalid" }))).success, false);
    assert.equal((await read()).gcalClientSecret, null);
  });
});
