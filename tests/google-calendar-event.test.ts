import assert from "node:assert/strict";
import test from "node:test";
import { syncGoogleEvent, type GoogleEventChange } from "../src/lib/google-calendar-event";

const change: GoogleEventChange = {
  eventId: "f13ed9dcba6b4ea6b01c7df9e6a5a9d6", revision: 1, operation: "upsert", isVirtual: false,
  startTime: new Date("2035-02-12T03:00:00Z"), endTime: new Date("2035-02-12T03:30:00Z"),
};

test("an ambiguous insert, reschedule and repeated cancellation use one Google event", async t => {
  let stored: Record<string, unknown> | null = null;
  let inserts = 0;
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const method = init.method!;
    methods.push(method);
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(url.pathname, "/calendar/v3/calendars/primary/events" + (method === "POST" ? "" : "/" + change.eventId));
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture");
    if (method === "GET") return stored ? Response.json(stored) : new Response(null, { status: 404 });
    if (method === "POST") {
      inserts++;
      stored = { ...JSON.parse(String(init.body)), etag: '"version1"' };
      assert.equal(stored!.id, change.eventId);
      assert.equal(stored!.summary, "Janji terkonfirmasi");
      assert.equal(stored!.visibility, "private");
      throw new Error("Reply lost after Google saved the event");
    }
    assert.equal(new Headers(init.headers).get("If-Match"), stored?.etag);
    if (method === "DELETE") { stored = null; return new Response(null, { status: 204 }); }
    assert.equal(method, "PATCH");
    stored = { ...stored, ...JSON.parse(String(init.body)), etag: '"version2"' };
    return Response.json(stored);
  });
  await assert.rejects(syncGoogleEvent("fixture", change), /tidak dapat dihubungi/);
  assert.deepEqual(await syncGoogleEvent("fixture", change), { meetingUrl: null });
  const moved = { ...change, revision: 2, startTime: new Date(+change.startTime + 3600000), endTime: new Date(+change.endTime + 3600000) };
  await syncGoogleEvent("fixture", moved);
  await assert.rejects(syncGoogleEvent("fixture", change));
  const cancelled = { ...change, operation: "delete" as const, revision: 3 };
  await syncGoogleEvent("fixture", cancelled);
  await syncGoogleEvent("fixture", cancelled);
  assert.deepEqual(methods, ["GET", "POST", "GET", "GET", "PATCH", "GET", "GET", "DELETE", "GET"]);
  assert.equal(inserts, 1);
});

test("a conflicting create is recovered by ID and a pending Meet is polled on the same event", async t => {
  let event: Record<string, unknown> | null = null;
  let ready = false;
  const methods: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    methods.push(init.method!);
    if (init.method === "POST") {
      event = { ...JSON.parse(String(init.body)), etag: '"a"', conferenceData: { createRequest: { status: { statusCode: "pending" } } } };
      assert.equal(event!.summary, "Janji NexCal");
      return new Response(null, { status: 409 });
    }
    if (!event) return new Response(null, { status: 404 });
    return Response.json(ready ? { ...event, hangoutLink: "https://meet.google.com/abc-defg-hij" } : event);
  });
  const virtual = { ...change, isVirtual: true };
  await assert.rejects(syncGoogleEvent("fixture", virtual));
  ready = true;
  assert.deepEqual(await syncGoogleEvent("fixture", virtual), { meetingUrl: "https://meet.google.com/abc-defg-hij" });
  assert.deepEqual(methods, ["GET", "POST", "GET", "GET"]);
});

test("unowned or unavailable Google events never trigger writes", async t => {
  const read = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(init.method, "GET");
    return Response.json({ id: change.eventId, etag: '"unrelated"' });
  });
  for (const operation of ["upsert", "delete"] as const) await assert.rejects(syncGoogleEvent("fixture", { ...change, operation }));
  assert.equal(read.mock.callCount(), 2);
  read.mock.mockImplementation(async () => new Response("confidential Google reply", { status: 503 }));
  await assert.rejects(syncGoogleEvent("fixture", change), (error: Error) => !error.message.includes("confidential"));
});

test("Google's ETag blocks a stale reschedule after a newer revision overtakes it", async t => {
  let revision = 1;
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    if (init.method === "GET") return Response.json({
      id: change.eventId, etag: '"' + revision + '"',
      start: { dateTime: change.startTime.toISOString() }, end: { dateTime: change.endTime.toISOString() },
      extendedProperties: { private: { nexcalEvent: change.eventId, nexcalRevision: String(revision) } },
    });
    writes.push(init.method!);
    assert.equal(new Headers(init.headers).get("If-Match"), '"1"');
    revision = 3;
    return new Response(null, { status: 412 });
  });
  const rescheduled = { ...change, revision: 2 };
  await assert.rejects(syncGoogleEvent("fixture", rescheduled), /412/);
  await assert.rejects(syncGoogleEvent("fixture", rescheduled), /lebih baru/);
  assert.deepEqual(writes, ["PATCH"]);
});
