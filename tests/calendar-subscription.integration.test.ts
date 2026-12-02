import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import nextCache from "next/cache";

test("private subscriptions follow only their practitioner's confirmed appointments", async (t) => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.NEXT_PUBLIC_APP_URL = "https://calendar.example.invalid";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: {
    name: "Subscription fixture", slug: randomUUID(),
    members: { create: ["Staff", "Other"].map(name => ({
      name, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      serviceTypes: { create: { name: "Private consultation", duration: 30 } },
    })) },
  }, include: { members: { include: { serviceTypes: true } } } });
  const [staff, other] = clinic.members;
  const ids = clinic.members.map(member => member.id);
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const login = { user: { id: staff.id, organizationId: clinic.id, role: "STAFF" } };
  let session: typeof login | null = null;
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const before = loader.cache[authPath];
  const fixture = new Module(authPath);
  fixture.exports = { auth: async () => session };
  loader.cache[authPath] = fixture;
  t.after(() => { if (before) loader.cache[authPath] = before; else delete loader.cache[authPath]; });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const { changeCalendarSubscription: change } = await import("../src/actions/calendar-subscription");
  const { saveCalendarFeed } = await import("../src/actions/settings");
  const { GET } = await import("../src/app/api/calendar/subscriptions/[feed]/route");
  async function feed(url: string) {
    const filename = new URL(url).pathname.split("/").pop()!;
    return GET(new Request(url), { params: Promise.resolve({ feed: filename }) });
  }

  assert.ok("error" in await change(null, "issue"));
  session = { user: { ...login.user, organizationId: randomUUID() } };
  assert.ok("error" in await change(null, "issue"));
  session = login;
  const issued = await change(null, "issue");
  assert.ok("path" in issued && issued.path && issued.hash);
  assert.match(issued.path, /^https:\/\/calendar\.example\.invalid\/api\/calendar\/subscriptions\/[\w-]{43}\.ics$/);
  assert.equal((await feed("https://calendar.example.invalid/no-token")).status, 404);
  assert.equal((await feed("https://calendar.example.invalid/" + issued.hash + ".ics")).status, 404);
  assert.ok(!(await (await feed(issued.path)).text()).includes("BEGIN:VEVENT"));

  const ownFeed = new FormData();
  ownFeed.set("calendarFeedUrl", issued.path);
  assert.match((await saveCalendarFeed({ success: false, error: null }, ownFeed)).error ?? "", /sendiri/);
  const start = new Date("2035-03-06T03:00:00Z");
  const end = new Date("2035-03-06T03:30:00Z");
  const bookingData = {
    date: start, startTime: start, endTime: end, patientName: "Private patient",
    patientPhone: "000009", patientNotes: "Private notes",
    userId: staff.id, serviceTypeId: staff.serviceTypes[0].id,
  };
  const booking = await prisma.booking.create({ data: { ...bookingData, status: "CONFIRMED" } });
  await prisma.booking.create({ data: { ...bookingData, startTime: end, endTime: new Date("2035-03-06T04:00:00Z") } });
  await prisma.booking.create({ data: {
    ...bookingData, status: "CONFIRMED", userId: other.id, serviceTypeId: other.serviceTypes[0].id,
  } });
  const response = await feed(issued.path);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/calendar/);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const text = await response.text();
  assert.equal(text.match(/BEGIN:VEVENT/g)?.length, 1);
  assert.ok(text.includes("SUMMARY:Janji terkonfirmasi"));
  assert.ok(text.includes("UID:" + booking.calendarUid + "@nexcal"));
  assert.ok(text.includes("DTSTART:20350306T030000Z"));
  for (const privateValue of [booking.id, booking.managementToken, booking.patientName, booking.patientPhone,
    booking.patientNotes!, staff.serviceTypes[0].name, staff.email]) assert.ok(!text.includes(privateValue));

  await prisma.booking.update({ where: { id: booking.id }, data: {
    startTime: new Date("2035-03-06T05:15:00Z"), endTime: new Date("2035-03-06T05:45:00Z"),
    rescheduleCount: { increment: 1 },
  } });
  const moved = await (await feed(issued.path)).text();
  assert.equal(moved.match(/BEGIN:VEVENT/g)?.length, 1);
  assert.ok(moved.includes("UID:" + booking.calendarUid + "@nexcal"));
  assert.ok(moved.includes("DTSTART:20350306T051500Z"));
  assert.ok(moved.includes("SEQUENCE:1"));
  assert.ok(!moved.includes("DTSTART:20350306T030000Z"));

  session = { user: { ...login.user, id: other.id } };
  assert.ok("error" in await change(issued.hash, "revoke"));
  session = login;
  const rotated = await change(issued.hash, "issue");
  assert.ok("path" in rotated && rotated.path && rotated.hash && rotated.hash !== issued.hash);
  assert.equal((await feed(issued.path)).status, 404);
  assert.ok("error" in await change(issued.hash, "revoke"));
  assert.equal(await (await feed(rotated.path)).text(), moved);
  await prisma.booking.update({ where: { id: booking.id }, data: { status: "CANCELLED" } });
  assert.ok(!(await (await feed(rotated.path)).text()).includes("BEGIN:VEVENT"));
  assert.deepEqual(await change(rotated.hash, "revoke"), { path: null, hash: null });
  assert.equal((await feed(rotated.path)).status, 404);
});
