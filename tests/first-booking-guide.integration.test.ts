import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { addDays, format, startOfDay } from "date-fns";
import type { DataScope } from "../src/lib/rbac";
import { toDatabaseDate } from "../src/lib/booking-date";

test("the first-booking guide follows the clinic's actual patient availability until its first reservation", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { readFirstBookingGuide } = await import("../src/lib/first-booking-guide");
  const clinic = await prisma.organization.create({ data: { name: "Onboarding fixture", slug: randomUUID() } });
  const member = (name: string) => ({ name, email: randomUUID() + "@example.invalid", hashedPassword: "unused" });
  const owner = await prisma.user.create({ data: { ...member("Owner"), role: "OWNER", organizationId: clinic.id } });
  const staff = await prisma.user.create({ data: { ...member("Staff"), role: "STAFF", organizationId: clinic.id } });
  const other = await prisma.user.create({ data: { ...member("Other account"), role: "OWNER" } });
  const ids = [owner.id, staff.id, other.id];
  t.after(async () => {
    try {
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });

  const scope: DataScope = {
    role: "OWNER", currentUserId: owner.id, organizationId: clinic.id, userFilter: { userId: { in: [owner.id, staff.id] } },
  };
  const when = addDays(startOfDay(new Date()), 2);
  const date = toDatabaseDate(when);
  const window = { date, isBlocked: false, startTime: "09:00", endTime: "09:30" };
  const foreign = await prisma.serviceType.create({ data: { userId: other.id, name: "Foreign", duration: 30 } });
  const visit = { date, startTime: when, endTime: new Date(+when + 30 * 60000), patientName: "Test", patientPhone: "0000000000" };
  await prisma.booking.create({ data: { ...visit, userId: other.id, serviceTypeId: foreign.id } });
  await prisma.dateOverride.create({ data: { userId: owner.id, ...window } });
  await prisma.serviceType.create({ data: { userId: owner.id, isActive: false, name: "Archived", duration: 15 } });
  assert.deepEqual(await readFirstBookingGuide(scope), { step: "service" });
  assert.equal(await readFirstBookingGuide({ ...scope, role: "STAFF", currentUserId: staff.id, userFilter: { userId: staff.id } }), null);

  // A service from one practitioner and a bookable window from another cannot be combined.
  const service = await prisma.serviceType.create({ data: { userId: staff.id, name: "Consultation", duration: 60 } });
  const staffHours = { step: "schedule", providerName: staff.name, ownSchedule: false };
  assert.deepEqual(await readFirstBookingGuide(scope), staffHours);
  const hours = await prisma.dateOverride.create({ data: { userId: staff.id, ...window } });
  assert.deepEqual(await readFirstBookingGuide(scope), staffHours);
  await prisma.dateOverride.update({ where: { id: hours.id }, data: { endTime: "10:00", isBlocked: true } });
  assert.deepEqual(await readFirstBookingGuide(scope), staffHours);
  await prisma.dateOverride.update({ where: { id: hours.id }, data: { isBlocked: false } });
  const preview = { step: "preview", providerName: staff.name, serviceName: service.name, date: format(when, "yyyy-MM-dd"), startTime: "09:00" };
  assert.deepEqual(await readFirstBookingGuide(scope), preview);

  // An unavailable calendar blocks that practitioner, while other practitioners can still accept bookings.
  const ownService = await prisma.serviceType.create({ data: { userId: owner.id, name: "Short visit", duration: 30 } });
  await prisma.user.update({ where: { id: owner.id }, data: { calendarFeedUrl: "invalid-feed" } });
  assert.deepEqual(await readFirstBookingGuide(scope), preview);
  await prisma.serviceType.update({ where: { id: service.id }, data: { isActive: false } });
  assert.deepEqual(await readFirstBookingGuide(scope), { step: "calendar", providerName: owner.name, ownSchedule: true });
  await prisma.booking.create({ data: { ...visit, userId: owner.id, serviceTypeId: ownService.id, status: "CANCELLED" } });
  assert.equal(await readFirstBookingGuide(scope), null);
});
