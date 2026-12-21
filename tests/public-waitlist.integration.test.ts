import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { toDatabaseDate } from "../src/lib/booking-date";

test("patients can request a full slot once, without revealing the queue or creating a booking", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { joinPublicWaitlist } = await import("../src/actions/public-waitlist");
  const { getAvailableSlotsAction } = await import("../src/actions/slots");
  const clinic = await prisma.organization.create({ data: { name: "Klinik", slug: randomUUID() } });
  const startTime = setHours(startOfDay(addDays(new Date(), 3)), 9);
  const provider = await prisma.user.create({ data: {
    organizationId: clinic.id, name: "Praktisi", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
  } });
  const userId = provider.id;
  t.after(async () => {
    try {
      await prisma.waitlistEntry.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.booking.deleteMany({ where: { userId } });
      await prisma.user.delete({ where: { id: userId } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const { id: serviceTypeId } = await prisma.serviceType.create({ data: { userId, name: "Terapi", duration: 30 } });
  const old = await prisma.booking.create({ data: {
    date: toDatabaseDate(startTime), userId, serviceTypeId, startTime, endTime: addMinutes(startTime, 30),
    patientName: "Pasien lain", patientPhone: "000000000", status: "CONFIRMED",
  } });
  const request = { serviceTypeId, date: format(startTime, "yyyy-MM-dd"), startTime: "09:00",
    patientName: "Pasien", patientPhone: "0812-0000-0000", consent: true };
  const slots = await getAvailableSlotsAction(request.date, serviceTypeId);
  assert.deepEqual(slots.slots.filter(s => s.waitlistEligible).map(s => s.startTime), ["09:00"]);
  for (const invalid of [{ consent: false }, { startTime: "09:30" }, { patientPhone: "123" }, { patientPhone: "81 90-1234-5678" }, { date: "2020-02-31" }]) {
    assert.equal((await joinPublicWaitlist({ ...request, ...invalid })).success, false);
  }
  const res = await Promise.all([joinPublicWaitlist(request),
    joinPublicWaitlist({ ...request, patientPhone: "+6281200000000" })]);
  assert.deepEqual(res, [{ success: true }, { success: true }]);
  assert.equal(await prisma.waitlistEntry.count({ where: { serviceTypeId } }), 1);
  assert.equal(await prisma.booking.count({ where: { userId } }), 1);
  await prisma.booking.update({ where: { id: old.id }, data: { status: "CANCELLED" } });
  assert.equal((await joinPublicWaitlist(request)).success, false);
  await prisma.serviceType.update({ where: { id: serviceTypeId }, data: { isVirtual: true } });
  assert.equal((await joinPublicWaitlist(request)).success, false);
  assert.equal(await prisma.waitlistEntry.count({ where: { serviceTypeId } }), 1);
});
