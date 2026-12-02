import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

if (process.env.NEXCAL_TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;

async function download(token: string) {
  const { GET } = await import("../src/app/booking/manage/[token]/janji.ics/route");
  return GET(new Request(`http://localhost/booking/manage/${token}/janji.ics`), {
    params: Promise.resolve({ token }),
  });
}

test("a malformed private link cannot download a calendar", async () => {
  const response = await download("short");
  assert.equal(response.status, 404);
  assert.match(response.headers.get("cache-control") || "", /no-store/);
  assert.equal(await response.text(), "");
});

test("patient calendar download follows confirmation, rescheduling and cancellation", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  const { prisma } = await import("../src/lib/prisma");
  const user = await prisma.user.create({
    data: {
      name: "Private practitioner", email: `${randomUUID()}@example.invalid`, hashedPassword: "unused",
      serviceTypes: { create: { name: "Private service", duration: 30 } },
    },
    include: { serviceTypes: true },
  });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
    finally { await prisma.$disconnect(); }
  });
  const startTime = new Date("2031-05-06T03:00:00Z");
  const booking = await prisma.booking.create({ data: {
    userId: user.id, serviceTypeId: user.serviceTypes[0].id, date: startTime, startTime,
    endTime: new Date("2031-05-06T03:30:00Z"), patientName: "Private patient", patientPhone: "08012345678",
    patientNotes: "Private note", meetingUrl: "https://example.invalid/private-meeting",
  } });
  assert.equal((await download(booking.managementToken)).status, 404);
  assert.equal((await download(randomUUID())).status, 404);
  assert.equal((await download(booking.id)).status, 404);

  await prisma.booking.update({ where: { id: booking.id }, data: { status: "CONFIRMED" } });
  const confirmed = await download(booking.managementToken);
  assert.equal(confirmed.status, 200);
  assert.match(confirmed.headers.get("content-type") || "", /^text\/calendar/i);
  assert.match(confirmed.headers.get("content-disposition") || "", /attachment; filename="[\w-]+\.ics"/);
  assert.match(confirmed.headers.get("cache-control") || "", /private, no-store/);
  const event = await confirmed.text();
  assert.equal(event.match(/BEGIN:VEVENT/g)?.length, 1);
  assert.match(event, /\r\nDTSTART:20310506T030000Z\r\n/);
  assert.match(event, /\r\nDTEND:20310506T033000Z\r\n/);
  assert.match(event, /\r\nSTATUS:CONFIRMED\r\n/);
  const uid = event.match(/\r\nUID:([^\r\n]+)/)?.[1];
  assert.ok(uid);
  for (const privateValue of [booking.id, booking.managementToken, booking.patientName, booking.patientPhone, booking.patientNotes!, booking.meetingUrl!, user.name, user.serviceTypes[0].name]) {
    assert.ok(!event.includes(privateValue));
  }

  await prisma.booking.update({ where: { id: booking.id }, data: {
    startTime: new Date("2031-05-06T04:00:00Z"), endTime: new Date("2031-05-06T04:30:00Z"), rescheduleCount: 1,
  } });
  const rescheduled = await (await download(booking.managementToken)).text();
  assert.ok(rescheduled.includes(`\r\nUID:${uid}\r\n`));
  assert.match(rescheduled, /\r\nDTSTART:20310506T040000Z\r\n/);
  assert.match(rescheduled, /\r\nSEQUENCE:1\r\n/);
  for (const status of ["CANCELLED", "COMPLETED", "NO_SHOW"] as const) {
    await prisma.booking.update({ where: { id: booking.id }, data: { status } });
    assert.equal((await download(booking.managementToken)).status, 404);
  }
});
