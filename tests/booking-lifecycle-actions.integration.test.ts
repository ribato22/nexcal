import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Module, { createRequire } from "node:module";
import test from "node:test";
import { addMinutes, addWeeks, format, nextMonday } from "date-fns";
import nextCache from "next/cache";
import { duringLockedChange, duringStaffDeactivation } from "./fixtures/during-staff-deactivation";

test("patient and admin actions keep virtual bookings pending until Meet is ready", async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const day = format(nextMonday(addWeeks(new Date(), 1)), "yyyy-MM-dd");
  const provider = await prisma.user.create({
    data: {
      name: "Test", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" } },
      serviceTypes: { create: { name: "Consultation", duration: 30, isVirtual: true } },
    },
    include: { serviceTypes: true },
  });
  const loader = createRequire(__filename);
  const authPath = loader.resolve("../src/lib/auth");
  const previous = loader.cache[authPath];
  const auth = new Module(authPath);
  let user = { id: provider.id, role: provider.role, organizationId: provider.organizationId };
  auth.exports = { auth: async () => ({ user }) };
  loader.cache[authPath] = auth;
  t.after(async () => {
    if (previous) loader.cache[authPath] = previous;
    else delete loader.cache[authPath];
    try { await prisma.user.delete({ where: { id: provider.id } }); }
    finally { await prisma.$disconnect(); }
  });
  t.mock.method(nextCache, "revalidatePath", () => {});
  const outbound = t.mock.method(globalThis, "fetch", async () => { throw Error("Unexpected outbound request"); });
  const { createBookingAction } = await import("../src/actions/booking");
  const { updateBookingStatus, retryDeliveryAction, getBookings } = await import("../src/actions/admin-bookings");
  const { getBookingByToken, cancelBookingByPatient, rescheduleBookingByPatient } = await import("../src/actions/booking-manage");

  const form = new FormData();
  Object.entries({
    date: day, startTime: "09:00", serviceTypeId: provider.serviceTypes[0].id,
    patientName: "Test Patient",
  }).forEach(([key, value]) => form.set(key, value));
  for (const phone of ["81 90-1234-5678", "819012345678", "447700900123", "081++2345678", "+08-123456789", "0000000000"]) {
    form.set("patientPhone", phone);
    const refused = await createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
    assert.match(refused.error ?? "", /nomor.*internasional.*\+/i);
    assert.equal(refused.summary, null);
    assert.equal(await prisma.booking.count({ where: { userId: provider.id } }), 0);
  }
  form.set("patientPhone", "+44 7700 900123");
  const created = await createBookingAction({ success: false, error: null, bookingId: null, summary: null }, form);
  assert.ok(created.bookingId, created.error ?? undefined);
  const bookingId = created.bookingId;
  const read = () => prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { lifecycleJobs: true } });
  const fresh = await read();
  assert.equal(fresh.patientPhone, "+44 7700 900123");
  assert.ok(fresh.lifecycleJobs.some(job => job.kind === "received"));

  const command = new FormData();
  command.set("bookingId", bookingId);
  command.set("status", "CONFIRMED");
  command.set("scheduleRevision", String(fresh.rescheduleCount));
  user.id = "unrelated-staff";
  assert.equal((await updateBookingStatus(command)).success, false);
  user.id = provider.id;
  await prisma.booking.update({ where: { id: bookingId }, data: { totalPrice: 350000, paymentStatus: "UNPAID" } });
  assert.equal((await updateBookingStatus(command)).success, false);
  assert.equal((await read()).confirmationRequested, false);
  await prisma.booking.update({ where: { id: bookingId }, data: { totalPrice: 0, paymentStatus: "PAID" } });
  assert.equal((await updateBookingStatus(command)).success, true);
  const accepted = await read();
  assert.equal(accepted.status, "PENDING");
  assert.equal(accepted.confirmationRequested, true);
  assert.equal(accepted.meetingUrl, null);
  assert.equal((await updateBookingStatus(command)).success, true);
  assert.deepEqual((await read()).lifecycleJobs, accepted.lifecycleJobs);
  const token = accepted.managementToken;
  // A tab opened before revisions existed sends no final argument, even for a brand-new booking.
  // @ts-expect-error Exercise the old cancellation request.
  assert.equal((await cancelBookingByPatient(token)).scheduleChanged, true);
  // @ts-expect-error Exercise the old reschedule request.
  assert.equal((await rescheduleBookingByPatient(token, day, "10:30")).scheduleChanged, true);
  assert.equal((await cancelBookingByPatient(token, NaN)).scheduleChanged, true);
  assert.equal((await rescheduleBookingByPatient(token, day, "10:30", -1)).scheduleChanged, true);
  const moved = await rescheduleBookingByPatient(token, day, "10:30", accepted.rescheduleCount);
  assert.ok(moved.success, moved.error);
  const afterMove = await read();
  assert.equal(afterMove.confirmationRequested, true);
  assert.equal(format(afterMove.startTime, "HH:mm"), "10:30");
  assert.equal(afterMove.status, "PENDING");
  assert.equal((await updateBookingStatus(command)).scheduleChanged, true);
  command.set("scheduleRevision", String(afterMove.rescheduleCount));

  // Older rows can contain a leftover Meet URL even while pending or cancelled.
  await prisma.booking.update({ where: { id: bookingId }, data: { meetingUrl: "https://meet.google.com/abc-defg-hij" } });
  assert.equal((await getBookingByToken(token))?.meetingUrl, null);
  assert.equal((await cancelBookingByPatient(token, afterMove.rescheduleCount)).success, true);
  const cancelled = await read();
  assert.equal(cancelled.status, "CANCELLED");
  assert.equal(cancelled.confirmationRequested, false);
  assert.equal(cancelled.meetingUrl, null);
  assert.equal((await updateBookingStatus(command)).success, false);
  const startTime = new Date(accepted.startTime.getTime() + 7200000);
  const other = await prisma.booking.create({ data: {
    userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, date: accepted.date,
    startTime, endTime: new Date(+startTime + 1800000), patientName: "Test Patient", patientPhone: "0000000000",
  } });
  command.set("bookingId", other.id);
  command.set("scheduleRevision", String(other.rescheduleCount));
  assert.ok((await updateBookingStatus(command)).success);
  const meet = "https://meet.google.com/abc-defg-hij";
  await prisma.booking.update({ where: { id: other.id }, data: { status: "CONFIRMED", meetingUrl: meet, confirmationRequested: false } });
  await prisma.serviceType.update({ where: { id: other.serviceTypeId }, data: { isVirtual: false } });
  const linked = await getBookingByToken(other.managementToken);
  assert.equal(linked?.serviceType.isVirtual, true);
  assert.equal(linked.meetingUrl, meet);
  assert.ok(!Object.hasOwn(linked, "googleEventId"));
  await t.test("a practitioner can complete a visit at the scheduled start", async st => {
    st.mock.timers.enable({ apis: ["Date"], now: startTime });
    command.set("status", "COMPLETED");
    assert.ok((await updateBookingStatus(command)).success);
  });
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: other.id } })).meetingUrl, meet);
  assert.equal((await getBookingByToken(other.managementToken))?.meetingUrl, null);

  const legacy = await prisma.booking.create({ data: {
    userId: provider.id, serviceTypeId: other.serviceTypeId, date: other.date, startTime, endTime: other.endTime,
    status: "CONFIRMED", meetingUrl: meet, patientName: "Legacy patient", patientPhone: "0000000000",
  } });
  assert.equal((await getBookingByToken(legacy.managementToken))?.meetingUrl, null);
  command.set("bookingId", legacy.id);
  command.set("status", "CANCELLED");
  await t.test("older and malformed status forms must be reviewed, including for revision zero", async () => {
    command.delete("scheduleRevision");
    for (const revision of [null, "", "-1", "0.5", "0e0", "2147483648"]) {
      if (revision !== null) command.set("scheduleRevision", revision);
      const result = await updateBookingStatus(command);
      assert.equal(result.success, false);
      assert.equal(result.scheduleChanged, true);
    }
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: legacy.id } })).status, "CONFIRMED");
  });
  command.set("scheduleRevision", String(legacy.rescheduleCount));
  await t.test("an in-flight status change checks the revision after the receptionist's updates commit", async () => {
    const where = { id: legacy.id };
    const deskMove = { rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 } };
    const result = await duringLockedChange(prisma, async tx => {
      await tx.booking.update({ where, data: { ...deskMove, startTime: new Date(+legacy.startTime + 3600000), endTime: new Date(+legacy.endTime + 3600000) } });
      await tx.booking.update({ where, data: { ...deskMove, startTime: legacy.startTime, endTime: legacy.endTime } });
    }, () => updateBookingStatus(command));
    assert.equal(result.success, false);
    assert.equal(result.scheduleChanged, true);
    const latest = await prisma.booking.findUniqueOrThrow({ where });
    assert.deepEqual([latest.status, latest.startTime, latest.rescheduleCount], ["CONFIRMED", legacy.startTime, 2]);
    command.set("scheduleRevision", String(latest.rescheduleCount));
  });
  const raced = await duringStaffDeactivation(prisma, provider.id, () => updateBookingStatus(command));
  assert.equal(raced.success, false);
  assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: legacy.id } })).status, "CONFIRMED");
  await prisma.user.update({ where: { id: provider.id }, data: { deactivatedAt: null } });
  const job = { bookingId_channel: { bookingId, channel: "whatsapp" } };
  await prisma.bookingLifecycleJob.update({ where: job, data: { state: "failed" } });
  const issue = (await getBookings()).rows.find(row => row.id === bookingId)!.lifecycleJobs.find(j => j.channel === "whatsapp")!;
  assert.ok(issue.followUpId && issue.followUpRevision);
  assert.equal(await duringStaffDeactivation(prisma, provider.id, () =>
    retryDeliveryAction(bookingId, "whatsapp", issue.followUpId, issue.followUpRevision)), false);
  assert.equal((await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: job })).state, "failed");

  await t.test("at 09:05 neither practitioner nor owner can finish a paid visit moved from 09:00 to 11:00", async st => {
    const { readProviderSlots } = await import("../src/lib/provider-slots");
    const { toDatabaseDate } = await import("../src/lib/booking-date");
    const clinic = await prisma.organization.create({ data: {
      name: "Klinik Simulasi", slug: randomUUID(), whatsappRemindersEnabled: true,
      multiwaUrl: "http://127.0.0.1:1", multiwaApiKey: "test", multiwaSessionId: "test",
    } });
    const members = { organizationId: clinic.id };
    st.after(async () => {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    });
    const owner = await prisma.user.create({ data: {
      ...members, name: "Owner", role: "OWNER", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    } });
    const doctor = await prisma.user.create({ data: {
      ...members, name: "Dr. Sari", role: "STAFF", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "12:00" } },
      serviceTypes: { create: { name: "Konsultasi", duration: 30 } },
    }, include: { serviceTypes: true } });
    const service = doctor.serviceTypes[0];
    const nine = new Date(day + "T09:00:00");
    const eleven = addMinutes(nine, 120);
    const { id } = await prisma.booking.create({ data: {
      userId: doctor.id, serviceTypeId: service.id, date: toDatabaseDate(nine), startTime: nine, endTime: addMinutes(nine, 30),
      status: "CONFIRMED", patientName: "Test", patientPhone: "0000000000", whatsappReminderOptIn: true,
      paymentStatus: "PAID", totalPrice: 350000, dpAmount: 175000, receipts: { create: [
        { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
        { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
      ] },
    } });
    const snapshot = () => prisma.booking.findUniqueOrThrow({ where: { id }, include: {
      receipts: { orderBy: { id: "asc" } }, whatsappReminder: true, lifecycleJobs: { orderBy: { channel: "asc" } },
    } });
    await prisma.booking.update({ where: { id }, data: {
      startTime: eleven, endTime: addMinutes(eleven, 30), rescheduleCount: 1, deskRescheduleCount: 1,
    } });
    const movedVisit = await snapshot();
    assert.equal(movedVisit.whatsappReminder?.status, "SCHEDULED");
    assert.deepEqual(movedVisit.receipts.map(r => r.amount), [175000, 175000]);
    st.mock.timers.enable({ apis: ["Date"], now: addMinutes(nine, 5) });
    const submit = (status: string, revision: number) => {
      const data = new FormData();
      data.set("bookingId", id);
      data.set("status", status);
      data.set("scheduleRevision", String(revision));
      return updateBookingStatus(data);
    };
    for (user of [doctor, owner]) {
      for (const status of ["COMPLETED", "NO_SHOW"]) {
        assert.equal((await submit(status, 0)).scheduleChanged, true);
        const result = await submit(status, 1);
        assert.equal(result.success, false);
        assert.match(result.error ?? "", /belum dimulai/i);
        assert.deepEqual(await snapshot(), movedVisit);
      }
    }
    const slots = await readProviderSlots(eleven, service, [], prisma);
    assert.equal(slots.find(slot => slot.startTime === "11:00")?.available, false);
    st.mock.timers.setTime(+eleven - 1);
    assert.equal((await submit("NO_SHOW", 1)).success, false);
    st.mock.timers.setTime(+eleven);
    assert.equal((await submit("NO_SHOW", 1)).success, true);
    const final = await snapshot();
    assert.equal(final.status, "NO_SHOW");
    assert.deepEqual(final.receipts, movedVisit.receipts);
  });
  assert.equal(outbound.mock.callCount(), 0);
});
