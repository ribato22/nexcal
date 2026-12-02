import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

test("a pending Google refresh honors the provider's current calendar connection", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { reconcileBookingCalendar } = await import("../src/lib/gcal");
  const { prisma } = await import("../src/lib/prisma");
  const slug = randomUUID();
  const clinic = await prisma.organization.create({
    data: {
      name: "Calendar refresh fixture", slug, gcalClientId: "fixture", gcalClientSecret: "fixture",
      members: { create: { name: "Provider", email: `${slug}@example.invalid`, hashedPassword: "unused" } },
    },
    select: { id: true, members: { select: { id: true } } },
  });
  const userId = clinic.members[0].id;
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: userId } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });

  const expiry = new Date(Date.now() + 3600_000);
  const grantId = randomUUID();
  const change = {
    operation: "delete" as const, isVirtual: false, revision: 1, eventId: randomUUID().replaceAll("-", ""),
    organizationId: clinic.id, userId, grantId,
    startTime: new Date("2035-01-15T09:00:00Z"), endTime: new Date("2035-01-15T09:30:00Z"),
  };
  const original = { googleAccessToken: "expired", googleRefreshToken: "original", googleTokenExpiry: new Date(0) };
  const cases = [
    { name: "disconnect", connection: { googleAccessToken: null, googleRefreshToken: null, googleTokenExpiry: null } },
    { name: "reconnect", connection: { googleAccessToken: "other-access", googleRefreshToken: "other-grant", googleTokenExpiry: expiry } },
    { name: "concurrent refresh of the same grant", connection: { googleAccessToken: "fresh", googleRefreshToken: "original", googleTokenExpiry: expiry } },
  ];
  for (const { name, connection } of cases) {
    await t.test(name, async (t) => {
      await prisma.user.update({ where: { id: userId }, data: { ...original, googleCalendarGrantId: grantId } });
      const calendarCalls: (string | null)[] = [];
      t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        if (url === "https://oauth2.googleapis.com/token") {
          const epoch = name === "disconnect" ? null : name === "reconnect" ? randomUUID() : grantId;
          await prisma.user.update({ where: { id: userId }, data: { ...connection, googleCalendarGrantId: epoch } });
          return Response.json({ access_token: "stale", refresh_token: "stale-grant", expires_in: 3600 });
        }
        assert.equal(new URL(url).pathname, "/calendar/v3/calendars/primary/events/" + change.eventId);
        calendarCalls.push(new Headers(init.headers).get("Authorization"));
        return new Response(null, { status: 404 });
      });
      const push = reconcileBookingCalendar(change);
      if (connection.googleRefreshToken === original.googleRefreshToken) {
        await push;
        assert.deepEqual(calendarCalls, ["Bearer fresh"]);
      } else {
        await assert.rejects(push, /Sambungan Google Calendar/);
        assert.deepEqual(calendarCalls, []);
      }
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: userId }, select: { googleAccessToken: true, googleRefreshToken: true, googleTokenExpiry: true },
      });
      assert.deepEqual(stored, connection);
    });
  }
  await t.test("an early 401 renews the same grant once", async (t) => {
    await prisma.user.update({ where: { id: userId }, data: { ...original, googleTokenExpiry: expiry, googleCalendarGrantId: grantId } });
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url === "https://oauth2.googleapis.com/token") {
        calls.push("refresh");
        return Response.json({ access_token: "renewed", expires_in: 3600 });
      }
      calls.push(new Headers(init.headers).get("Authorization")!);
      return new Response(null, { status: calls.length === 1 ? 401 : 404 });
    });
    assert.deepEqual(await reconcileBookingCalendar(change), { meetingUrl: null });
    assert.deepEqual(calls, ["Bearer expired", "refresh", "Bearer renewed"]);
  });
});
