import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addDays, startOfDay } from "date-fns";

test("desk visits verify the clinic, price and slot under lock and use the normal confirmation flow", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), name: "Simulasi" } });
  const members = { organizationId: clinic.id };
  const user = (role: "OWNER" | "STAFF" | "RECEPTIONIST") => prisma.user.create({ data: {
    ...members, name: role, role, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
  } });
  const [owner, desk, practitioner] = await Promise.all([user("OWNER"), user("RECEPTIONIST"), user("STAFF")]);
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const day = startOfDay(addDays(new Date(), 4));
  const service = await prisma.serviceType.create({ data: {
    userId: practitioner.id, name: "Fisioterapi", duration: 30, bufferTime: 10, price: 350000, dpPercentage: 50,
  } });
  await prisma.schedule.create({ data: { userId: practitioner.id, dayOfWeek: day.getDay(), startTime: "09:00", endTime: "11:00" } });
  const deskVisit = await import("../src/lib/desk-visit").catch(() => null);
  assert.ok(deskVisit, "The desk needs a shared atomic booking flow");
  const { loadDeskService, prepareDeskSlots, lockDeskService, createDeskVisit, DeskVisitError } = deskVisit;
  await assert.rejects(loadDeskService(practitioner.id, service.id), DeskVisitError);
  const current = await loadDeskService(desk.id, service.id);
  const [preview] = await prepareDeskSlots(current, [day], true);
  const patient = { patientName: "Simulasi", patientPhone: "0000000000" };
  const book = (clock: string) => prisma.$transaction(async tx => {
    await lockDeskService(tx, desk.id, current);
    return createDeskVisit(tx, current, preview, clock, patient);
  });
  const race = await Promise.allSettled([book("09:00"), book("09:00")]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  await assert.rejects(book("09:30"), DeskVisitError);
  const [visit] = await prisma.booking.findMany({ where: { serviceTypeId: service.id }, include: { receipts: true, lifecycleJobs: true } });
  assert.deepEqual([visit.status, visit.totalPrice, visit.paymentStatus, visit.receipts, visit.paymentGateway, visit.paymentDueAt],
    ["CONFIRMED", 350000, "UNPAID", [], null, null]);
  assert.equal(visit.deskCreatedById, desk.id);
  assert.ok(visit.deskAgreedAt);
  assert.equal(visit.whatsappReminderOptIn, false);
  assert.deepEqual(visit.lifecycleJobs.map(j => [j.channel, j.kind]).sort(), [["calendar", "confirmed"], ["whatsapp", "confirmed"]]);
  await prisma.serviceType.update({ where: { id: service.id }, data: { price: 0 } });
  await assert.rejects(book("10:00"), DeskVisitError);
  const free = await loadDeskService(owner.id, service.id);
  await prisma.$transaction(async tx => {
    await lockDeskService(tx, owner.id, free);
    await createDeskVisit(tx, free, preview, "10:00", patient);
  });
  assert.equal(await prisma.booking.count({ where: { serviceTypeId: service.id, paymentStatus: "PAID", totalPrice: 0 } }), 1);
  await prisma.user.update({ where: { id: owner.id }, data: { deactivatedAt: new Date() } });
  await assert.rejects(prisma.$transaction(tx => lockDeskService(tx, owner.id, free)), DeskVisitError);
});
