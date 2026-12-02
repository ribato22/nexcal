import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";
import { NextRequest } from "next/server";

test("staff link a Google calendar through their current NexCal login", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.GOOGLE_CLIENT_ID = "";
  process.env.GOOGLE_CLIENT_SECRET = "";
  process.env.NEXT_PUBLIC_APP_URL = "https://practice.example.invalid";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({
    data: {
      name: "Calendar linking fixture", slug: randomUUID(),
      gcalClientId: "test-client", gcalClientSecret: "test-secret",
      members: { create: ["Practitioner", "Colleague"].map(name => ({
        name, email: `${randomUUID()}@example.invalid`, hashedPassword: "unused",
      })) },
    },
    include: { members: { orderBy: { name: "desc" }, select: { id: true } } },
  });
  const [staff, colleague] = clinic.members;
  const otherClinic = await prisma.organization.create({ data: { name: "Second clinic", slug: randomUUID() } });
  t.after(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: [staff.id, colleague.id] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [clinic.id, otherClinic.id] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  const staffSession = { user: { id: staff.id, role: "STAFF", organizationId: clinic.id }, loginId: randomUUID() };
  let session: typeof staffSession | null = staffSession;
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previousAuth = loader.cache[authPath];
  const authModule = new Module(authPath);
  authModule.exports = { auth: async () => session };
  loader.cache[authPath] = authModule;
  t.after(() => {
    if (previousAuth) loader.cache[authPath] = previousAuth;
    else delete loader.cache[authPath];
  });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { GET: authorize } = await import("../src/app/api/gcal/authorize/route");
  const { GET: callback } = await import("../src/app/api/gcal/callback/route");
  const { disconnectGCal } = await import("../src/actions/gcal");

  const eventsScope = "https://www.googleapis.com/auth/calendar.events";
  const tokens = { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600, scope: eventsScope };
  const exchanges: URLSearchParams[] = [];
  let googleResponse = async () => Response.json(tokens);
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(String(url), "https://oauth2.googleapis.com/token");
    assert.equal(init.method, "POST");
    exchanges.push(new URLSearchParams(String(init.body)));
    return googleResponse();
  });
  async function start() {
    const response = await authorize();
    const location = response.headers.get("location");
    assert.ok(location, "Staff must be redirected to Google consent");
    const url = new URL(location);
    assert.equal(url.origin, "https://accounts.google.com");
    const state = url.searchParams.get("state");
    assert.ok(state);
    return { state, params: url.searchParams };
  }
  async function finish(state: string, result: Record<string, string> = { code: "fixture-code" }) {
    const url = new URL("http://localhost/api/gcal/callback");
    url.search = new URLSearchParams({ state, ...result }).toString();
    const response = await callback(new NextRequest(url));
    const location = response.headers.get("location");
    return location && new URL(location).searchParams.get("gcal");
  }
  function stored(id = staff.id) {
    return prisma.user.findUniqueOrThrow({
      where: { id }, select: { googleAccessToken: true, googleRefreshToken: true, googleTokenExpiry: true, googleCalendarGrantId: true },
    });
  }
  async function previousConnection() {
    await prisma.user.update({ where: { id: staff.id }, data: {
      googleAccessToken: "previous-access", googleRefreshToken: "previous-refresh", googleTokenExpiry: new Date(2035, 1, 1), googleCalendarGrantId: randomUUID(),
    } });
    return stored();
  }

  await t.test("start requires a login, current membership and configured Google credentials", async () => {
    const before = exchanges.length;
    try {
      session = null;
      assert.equal((await authorize()).status, 401);
      session = staffSession;
      await prisma.user.update({ where: { id: staff.id }, data: { organizationId: otherClinic.id } });
      assert.equal((await authorize()).status, 403);
      session = { ...staffSession, user: { ...staffSession.user, organizationId: otherClinic.id } };
      assert.equal((await authorize()).status, 503);
      assert.equal(exchanges.length, before);
    } finally {
      session = staffSession;
      await prisma.user.update({ where: { id: staff.id }, data: { organizationId: clinic.id } });
    }
  });

  await t.test("uses the clinic client, verifies PKCE and stores offline access for the consenting staff member", async () => {
    const { state, params } = await start();
    assert.ok(!state.includes(staff.id));
    assert.equal(params.get("client_id"), clinic.gcalClientId);
    assert.equal(params.get("scope"), eventsScope);
    assert.equal(params.get("access_type"), "offline");
    assert.equal(params.get("code_challenge_method"), "S256");
    const before = exchanges.length;
    assert.equal(await finish(state), "connected");
    assert.equal(exchanges.length, before + 1);
    const exchange = exchanges[before];
    const verifier = exchange.get("code_verifier");
    assert.ok(verifier && verifier.length >= 43);
    assert.equal(createHash("sha256").update(verifier).digest("base64url"), params.get("code_challenge"));
    assert.equal(exchange.get("redirect_uri"), params.get("redirect_uri"));
    assert.equal(exchange.get("redirect_uri"), "https://practice.example.invalid/api/gcal/callback");
    assert.equal(exchange.get("client_id"), clinic.gcalClientId);
    assert.equal(exchange.get("client_secret"), clinic.gcalClientSecret);
    const saved = await stored();
    assert.equal(saved.googleAccessToken, tokens.access_token);
    assert.equal(saved.googleRefreshToken, tokens.refresh_token);
    assert.ok(saved.googleCalendarGrantId);
    assert.ok(saved.googleTokenExpiry && saved.googleTokenExpiry.getTime() > Date.now());
    assert.equal((await stored(colleague.id)).googleRefreshToken, null);
    assert.notEqual(await finish(state), "connected");
    assert.equal(exchanges.length, before + 1);
  });

  await t.test("a missing login, different login, colleague or changed membership cannot finish the request", async () => {
    const prior = await previousConnection();
    const { state } = await start();
    const before = exchanges.length;
    try {
      for (const other of [null, { ...staffSession, loginId: randomUUID() },
        { user: { ...staffSession.user, id: colleague.id }, loginId: randomUUID() }]) {
        session = other;
        assert.notEqual(await finish(state), "connected");
      }
      session = staffSession;
      await prisma.user.update({ where: { id: staff.id }, data: { organizationId: otherClinic.id } });
      assert.notEqual(await finish(state), "connected");
    } finally {
      session = staffSession;
      await prisma.user.update({ where: { id: staff.id }, data: { organizationId: clinic.id } });
    }
    assert.equal(exchanges.length, before);
    assert.deepEqual(await stored(), prior);
  });

  await t.test("new requests supersede older ones and expire after ten minutes", async () => {
    const before = exchanges.length;
    const first = await start();
    const now = Date.now();
    const second = await start();
    assert.notEqual(first.state, second.state);
    const pending = await prisma.user.findUniqueOrThrow({ where: { id: staff.id }, select: { googleLinkExpiresAt: true } });
    assert.ok(pending.googleLinkExpiresAt && +pending.googleLinkExpiresAt >= now + 600_000 - 1000
      && +pending.googleLinkExpiresAt <= Date.now() + 600_000 + 1000);
    assert.notEqual(await finish(first.state), "connected");
    await prisma.user.update({ where: { id: staff.id }, data: { googleLinkExpiresAt: new Date(0) } });
    assert.notEqual(await finish(second.state), "connected");
    assert.equal(exchanges.length, before);
  });

  await t.test("denied consent consumes the request and failed exchanges retain an existing connection", async () => {
    const prior = await previousConnection();
    const before = exchanges.length;
    const { state } = await start();
    assert.equal(await finish(state, { error: "access_denied" }), "denied");
    assert.notEqual(await finish(state), "connected");
    assert.equal(exchanges.length, before);
    try {
      for (const reply of [
        Response.json({ access_token: "partial" }),
        Response.json({ ...tokens, scope: "openid" }),
        Response.json({}, { status: 400 }),
      ]) {
        googleResponse = async () => reply;
        const attempt = await start();
        assert.equal(await finish(attempt.state), "error");
        assert.deepEqual(await stored(), prior);
      }
    } finally {
      googleResponse = async () => Response.json(tokens);
    }
  });

  for (const nextAction of ["disconnect", "connect again"] as const) {
    await t.test(`a delayed Google reply respects a later decision to ${nextAction}`, async () => {
      const prior = await previousConnection();
      const { state } = await start();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      googleResponse = async () => {
        googleResponse = async () => Response.json(tokens);
        entered.resolve();
        await release.promise;
        return Response.json(tokens);
      };
      const pending = finish(state);
      let newer: Awaited<ReturnType<typeof start>> | undefined;
      try {
        await Promise.race([entered.promise, pending.then(() => assert.fail("Expected a pending token exchange"))]);
        const before = exchanges.length;
        assert.notEqual(await finish(state), "connected");
        assert.equal(exchanges.length, before);
        if (nextAction === "disconnect") assert.equal((await disconnectGCal()).success, true);
        else newer = await start();
      } finally {
        release.resolve();
        googleResponse = async () => Response.json(tokens);
      }
      assert.notEqual(await pending, "connected");
      if (newer) {
        assert.deepEqual(await stored(), prior);
        assert.equal(await finish(newer.state), "connected");
        const replacement = await stored();
        assert.ok(replacement.googleCalendarGrantId && replacement.googleCalendarGrantId !== prior.googleCalendarGrantId);
      } else {
        assert.deepEqual(await stored(), { googleAccessToken: null, googleRefreshToken: null, googleTokenExpiry: null, googleCalendarGrantId: null });
      }
    });
  }
});
