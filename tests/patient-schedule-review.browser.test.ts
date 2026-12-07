import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay, subHours } from "date-fns";
import { id as indonesian } from "date-fns/locale";
import { chromium } from "playwright-core";

test("patients review the receptionist's latest schedule before cancelling or rescheduling", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const { readProviderSlots } = await import("../src/lib/provider-slots");
  const { toDatabaseDate } = await import("../src/lib/booking-date");
  const clinic = await prisma.organization.create({ data: {
    name: "Klinik Simulasi Jadwal", slug: randomUUID(), whatsappRemindersEnabled: true,
    multiwaUrl: "http://127.0.0.1:1", multiwaApiKey: "test", multiwaSessionId: "test",
  } });
  t.after(async () => {
    try {
      const where = { user: { organizationId: clinic.id } };
      await prisma.paymentReceipt.deleteMany({ where: { booking: where } });
      await prisma.booking.deleteMany({ where });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const days = [addDays(startOfDay(new Date()), 3), addDays(startOfDay(new Date()), 4)];
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const deskAccount = await prisma.user.create({ data: {
    name: "Rani Simulasi", email: randomUUID() + "@example.invalid", hashedPassword, role: "RECEPTIONIST", organizationId: clinic.id,
  } });
  const provider = await prisma.user.create({ data: {
    name: "Dr. Intan Simulasi", email: randomUUID() + "@example.invalid", hashedPassword, role: "STAFF", organizationId: clinic.id,
    dateOverrides: { create: days.map(day => ({ date: toDatabaseDate(day), isBlocked: false, startTime: "09:00", endTime: "15:00" })) },
    serviceTypes: { create: { name: "Konsultasi jadwal", duration: 30, bufferTime: 0, price: 350000 } },
  }, include: { serviceTypes: true } });
  const service = provider.serviceTypes[0];

  // The dev server logs request paths, including the private patient link.
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Next.js did not start")), 90_000);
    server.once("message", message => { clearTimeout(timer); resolve((message as { url: string }).url); });
    server.once("exit", code => { clearTimeout(timer); reject(Error("Next.js exited: " + code)); });
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const desk = await browser.newPage({ locale: "id-ID" });
  desk.setDefaultTimeout(30_000);
  await desk.goto(origin + "/login");
  await desk.getByLabel("Email", { exact: true }).fill(deskAccount.email);
  await desk.getByLabel("Kata sandi", { exact: true }).fill(password);
  await desk.getByRole("button", { name: "Masuk", exact: true }).click();
  await desk.waitForURL("**/admin/bookings");
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  for (const [index, action] of (["cancel", "reschedule"] as const).entries()) {
    await t.test(action, async () => {
      const day = days[index];
      const date = toDatabaseDate(day);
      const dateKey = format(day, "yyyy-MM-dd");
      const start = setHours(day, 9);
      const visit = await prisma.booking.create({ data: {
        userId: provider.id, serviceTypeId: service.id, patientName: index === 0 ? "Ayu Simulasi" : "Bima Simulasi",
        patientPhone: "000000", status: "CONFIRMED", date, startTime: start, endTime: addMinutes(start, 30), whatsappReminderOptIn: true,
        paymentStatus: "PAID", totalPrice: 350000, dpAmount: 175000,
        receipts: { create: [
          { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
          { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
        ] },
      }, select: { id: true, patientName: true, managementToken: true } });
      const state = () => prisma.booking.findUniqueOrThrow({ where: { id: visit.id }, select: {
        id: true, status: true, date: true, startTime: true, endTime: true, userId: true, serviceTypeId: true,
        rescheduleCount: true, deskRescheduleCount: true, paymentStatus: true, totalPrice: true, dpAmount: true,
        cancelReason: true, whatsappReminderOptIn: true, whatsappReminder: true, receipts: { orderBy: { id: "asc" } },
      } });
      async function checkSlots(occupied: string | null) {
        const slots = await readProviderSlots(day, service, [], prisma);
        for (const time of ["09:00", "11:00", "13:00"]) {
          assert.equal(slots.find(slot => slot.startTime === time)?.available, time !== occupied, "availability at " + time);
        }
        const active = await prisma.booking.findMany({ where: {
          date, userId: provider.id, status: { in: ["PENDING", "CONFIRMED"] },
        }, select: { id: true, startTime: true } });
        assert.deepEqual(active.map(row => [row.id, format(row.startTime, "HH:mm")]), occupied ? [[visit.id, occupied]] : []);
      }
      const before = await state();
      assert.deepEqual([before.rescheduleCount, before.deskRescheduleCount], [0, 0]);
      assert.deepEqual(before.receipts.map(r => [r.source, r.amount]).sort(), [["MANUAL", 175000], ["MIDTRANS", 175000]]);
      assert.equal(before.whatsappReminder?.status, "SCHEDULED");
      assert.deepEqual(before.whatsappReminder.scheduledFor, subHours(start, 24));
      await checkSlots("09:00");
      const patient = await browser.newPage({
        viewport: action === "cancel" ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce",
      });
      patient.setDefaultTimeout(30_000);
      try {
        await patient.goto(origin + "/booking/manage/" + visit.managementToken);
        const details = patient.getByRole("region", { name: "Detail reservasi" });
        const originalTime = details.getByText("09:00 – 09:30 Asia/Jakarta", { exact: true });
        await originalTime.waitFor();
        const trigger = details.getByRole("button", { name: action === "cancel" ? "Batalkan reservasi" : "Jadwalkan ulang", exact: true });
        const confirm = details.getByRole("button", { name: action === "cancel" ? "Ya, batalkan reservasi" : "Simpan jadwal baru", exact: true });
        async function chooseAction() {
          await trigger.click();
          if (action === "reschedule") {
            const newDate = details.getByLabel("Tanggal baru");
            assert.equal(await newDate.inputValue(), "");
            assert.equal(await confirm.isDisabled(), true);
            await newDate.fill(dateKey);
            await details.getByRole("button", { name: "13:00", exact: true }).click();
          }
          assert.equal(await confirm.isEnabled(), true);
        }
        await chooseAction();
        await desk.goto(origin + "/admin/bookings?search=" + encodeURIComponent(visit.patientName));
        await desk.getByRole("button", { name: "Detail reservasi " + visit.patientName, exact: true }).click();
        const dialog = desk.getByRole("dialog", { name: "Detail reservasi" });
        await dialog.getByLabel("Tanggal baru").fill(dateKey);
        const deskTimes = dialog.getByLabel("Jam baru");
        await deskTimes.getByRole("option", { name: /11[:.]00/ }).waitFor({ state: "attached" });
        await deskTimes.selectOption("11:00");
        await dialog.getByRole("button", { name: "Simpan jadwal" }).click();
        await dialog.waitFor({ state: "hidden" });
        const moved = await state();
        assert.deepEqual([moved.status, moved.rescheduleCount, moved.deskRescheduleCount], ["CONFIRMED", 1, 1]);
        assert.deepEqual(moved.receipts, before.receipts);
        assert.equal(moved.whatsappReminder?.status, "SCHEDULED");
        assert.deepEqual(moved.whatsappReminder.scheduledFor, subHours(setHours(day, 11), 24));
        await checkSlots("11:00");

        await originalTime.waitFor();
        await confirm.click();
        const notice = patient.getByRole("alert").filter({ hasText: /Periksa jadwal ini sebelum memilih tindakan baru/i });
        await notice.waitFor();
        const review = await notice.innerText();
        assert.ok(review.includes(format(day, "EEEE, d MMMM yyyy", { locale: indonesian })));
        assert.match(review, /11:00 – 11:30/);
        await details.getByText("11:00 – 11:30 Asia/Jakarta", { exact: true }).waitFor();
        assert.equal(await confirm.count(), 0);
        assert.equal(await trigger.isEnabled(), true);
        assert.deepEqual(await state(), moved);
        await checkSlots("11:00");
        if (evidence) {
          await notice.scrollIntoViewIfNeeded();
          await patient.screenshot({ path: join(evidence, "patient-schedule-review-" + action + ".png"), animations: "disabled", style: "nextjs-portal { display:none }" });
        }

        await chooseAction();
        await confirm.click();
        const success = action === "cancel" ? "Reservasi berhasil dibatalkan." : "Jadwal berhasil diubah.";
        await patient.getByRole("status").filter({ hasText: success }).waitFor();
        const final = await state();
        const cancelled = action === "cancel";
        assert.deepEqual([final.id, final.userId, final.serviceTypeId, final.date], [visit.id, provider.id, service.id, date]);
        assert.deepEqual([final.status, final.rescheduleCount, final.deskRescheduleCount], cancelled ? ["CANCELLED", 1, 1] : ["CONFIRMED", 2, 1]);
        assert.deepEqual(final.receipts, before.receipts);
        assert.equal(final.whatsappReminder?.status, cancelled ? "CANCELLED" : "SCHEDULED");
        if (!cancelled) {
          assert.deepEqual(final.whatsappReminder.scheduledFor, subHours(setHours(day, 13), 24));
          await details.getByText("13:00 – 13:30 Asia/Jakarta", { exact: true }).waitFor();
        }
        await checkSlots(cancelled ? null : "13:00");
      } catch (error) {
        // Playwright navigation errors can include the private URL in their call log.
        throw new Error((error instanceof Error ? error.message : String(error)).replaceAll(visit.managementToken, "[private]"));
      } finally { await patient.close(); }
    });
  }
});
