import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDays, addMinutes, setHours, startOfDay } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("today shows available queue heads without expiring deposits or duplicating a contact", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { readDeskOpenings } = await import("../src/lib/desk-openings");
  const { saveEvent } = await import("../src/lib/waitlist-contact");
  const clinic = await prisma.organization.create({ data: { name: "Melati", slug: randomUUID() } });
  const organizationId = clinic.id;
  t.after(async () => {
    try {
      await prisma.waitlistEntry.deleteMany({ where: { organizationId } });
      await prisma.booking.deleteMany({ where: { user: { organizationId } } });
      await prisma.user.deleteMany({ where: { organizationId } });
      await prisma.organization.delete({ where: { id: organizationId } });
    } finally { await prisma.$disconnect(); }
  });

  const member = (role: "RECEPTIONIST" | "STAFF") => prisma.user.create({ data: {
    name: role, role, organizationId, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
  } });
  const [desk, doctor] = await Promise.all([member("RECEPTIONIST"), member("STAFF")]);
  const now = setHours(addDays(startOfDay(new Date()), 2), 8);
  const nine = setHours(now, 9);
  const ten = setHours(now, 10);
  const userId = doctor.id;
  const service = await prisma.serviceType.create({ data: { userId, name: "Kontrol", duration: 30 } });
  await prisma.schedule.create({ data: { userId, dayOfWeek: now.getDay(), startTime: "09:00", endTime: "11:00" } });
  const patient = { serviceTypeId: service.id, patientName: "Simulasi", patientPhone: "0800000000" };
  const hold = await prisma.booking.create({ data: {
    ...patient, userId, date: toDatabaseDate(nine), startTime: nine, endTime: addMinutes(nine, 30),
    paymentDueAt: addMinutes(new Date(), -5), paymentGateway: "MIDTRANS", totalPrice: 350000, dpAmount: 175000,
  } });
  const request = { ...patient, organizationId, startTime: ten };
  await prisma.waitlistEntry.createMany({ data: [
    ...Array.from({ length: 20 }, (_, i) => ({ ...request, patientPhone: "08000000" + (10 + i), startTime: nine })),
    request, { ...request, patientPhone: "0800000001" },
    { ...request, startTime: now }, { ...request, startTime: addDays(ten, 1) },
  ] });
  const first = await prisma.waitlistEntry.findFirstOrThrow({
    where: { organizationId, startTime: ten }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const read = (time = now) => readDeskOpenings(desk.id, organizationId, time);
  assert.deepEqual(await read(), { availabilityUnknown: false, openings: [{
    start: +ten, entryId: first.id, service: service.name, practitioner: doctor.name,
    practitionerId: userId, waiting: 2, page: 2,
  }] });
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: hold.id } }), hold);
  assert.deepEqual((await readDeskOpenings(doctor.id, organizationId, now)).openings, []);

  // The other service uses the same practitioner. A live claim covers both queues.
  const other = await prisma.serviceType.create({ data: { userId, name: "Konsultasi", duration: 60 } });
  const head = await prisma.waitlistEntry.create({ data: { ...request, serviceTypeId: other.id }, include: { serviceType: true } });
  await prisma.$transaction(tx => saveEvent(tx, desk.id, head, "CLAIMED", now));
  assert.deepEqual(await read(), { openings: [], availabilityUnknown: false });
  assert.equal((await read(addMinutes(now, 16))).openings.length, 2);

  await prisma.user.update({ where: { id: userId }, data: { calendarFeedUrl: "invalid calendar" } });
  assert.deepEqual(await read(addMinutes(now, 16)), { openings: [], availabilityUnknown: true });
});
