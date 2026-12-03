import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, set, startOfDay } from "date-fns";
import { chromium } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

test("the front desk and owner transfer a deposited visit with patient agreement", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "A disposable, migrated PostgreSQL database is required");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), name: "Klinik Simulasi Melati" } });
  const members = { organizationId: clinic.id };
  t.after(async () => {
    try {
      const bookings = { booking: { user: members } };
      await prisma.bookingTransfer.deleteMany({ where: bookings });
      await prisma.paymentReceipt.deleteMany({ where: bookings });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const service = { name: "Konsultasi umum", duration: 30, price: 350000, dpPercentage: 50 };
  const provider = (name: string, inactive: boolean) => prisma.user.create({ data: { ...members, name, hashedPassword,
    email: randomUUID() + "@example.invalid", deactivatedAt: inactive ? new Date() : null,
    serviceTypes: { create: service } }, include: { serviceTypes: true } });
  const [original, replacement] = await Promise.all([provider("Dr. Intan", true), provider("Dr. Budi", false)]);
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(60_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  for (const role of ["RECEPTIONIST", "OWNER"] as const) {
    await t.test(role, async () => {
      const phone = role === "RECEPTIONIST";
      const actor = await prisma.user.create({ data: { ...members, role, name: phone ? "Rani Resepsionis" : "Dewi Pemilik",
        email: randomUUID() + "@example.invalid", hashedPassword } });
      const day = addDays(startOfDay(new Date()), phone ? 3 : 4);
      const start = set(day, { hours: 9 });
      const patient = phone ? "Ayu Simulasi" : "Bima Simulasi";
      const visit = await prisma.booking.create({ data: { userId: original.id, serviceTypeId: original.serviceTypes[0].id,
        patientName: patient, patientPhone: "0000000000", date: toDatabaseDate(day), startTime: start, endTime: addMinutes(start, 30),
        status: "CONFIRMED", paymentStatus: "PARTIAL", totalPrice: 350000, dpAmount: 175000,
        receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt: new Date() } } } });
      const receiptSnapshot = () => prisma.paymentReceipt.findMany({ where: { bookingId: visit.id },
        select: { id: true, bookingId: true, amount: true, receivedAt: true, source: true } });
      const originalReceipt = await receiptSnapshot();
      await prisma.dateOverride.create({ data: { userId: replacement.id, date: toDatabaseDate(day), isBlocked: false, startTime: "09:00", endTime: "12:00" } });
      const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        await page.goto(url + "/login");
        await page.getByLabel("Email", { exact: true }).fill(actor.email);
        await page.getByLabel("Kata sandi", { exact: true }).fill(password);
        await page.getByRole("button", { name: "Masuk", exact: true }).click();
        await page.waitForURL(/\/admin\//);
        await page.goto(url + "/admin/bookings");
        await page.getByRole("link", { name: "Kunjungan praktisi nonaktif" }).click();
        await page.getByRole("button", { name: "Alihkan kunjungan " + patient }).click();
        const dialog = page.getByRole("dialog", { name: "Alihkan kunjungan" });
        await dialog.getByLabel("Praktisi pengganti", { exact: true }).selectOption({ label: replacement.name });
        const time = dialog.getByLabel("Jam kunjungan", { exact: true });
        await time.selectOption("10:30");
        const confirm = dialog.getByRole("button", { name: "Simpan pengalihan" });
        assert.equal(await confirm.isDisabled(), true);
        const agreement = dialog.getByRole("checkbox", { name: /pasien menyetujui/i });
        await agreement.check();
        if (phone) {
          // Another patient takes the displayed slot before this receptionist presses Save.
          const occupied = set(day, { hours: 10, minutes: 30 });
          await prisma.booking.create({ data: { userId: replacement.id, serviceTypeId: replacement.serviceTypes[0].id,
            patientName: "Pasien simulasi lain", patientPhone: "000000", status: "CONFIRMED", date: toDatabaseDate(day),
            startTime: occupied, endTime: addMinutes(occupied, 30) } });
          await confirm.click();
          await dialog.getByRole("alert").waitFor();
          const untouched = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
          assert.deepEqual([untouched.userId, +untouched.startTime], [original.id, +visit.startTime]);
          assert.deepEqual(await receiptSnapshot(), originalReceipt);
          await time.selectOption("11:00");
          assert.equal(await agreement.isChecked(), false);
          await agreement.check();
        }
        if (evidence) await page.screenshot({ path: join(evidence, "alih-kunjungan-" + (phone ? "hp" : "desktop") + ".png"),
          animations: "disabled", style: "nextjs-portal {display:none}" });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await confirm.click();
        await page.getByRole("status").filter({ hasText: /dialihkan ke Dr. Budi/i }).waitFor();
        await page.goto(url + "/admin/bookings?search=" + encodeURIComponent(patient));
        await page.getByRole("button", { name: "Detail reservasi " + patient }).click();
        const detail = page.getByRole("dialog", { name: "Detail reservasi" });
        await detail.getByRole("heading", { name: "Riwayat pengalihan" }).waitFor();
        await detail.getByText(actor.name, { exact: false }).waitFor();
        const stored = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
        assert.deepEqual([stored.userId, stored.paymentStatus, stored.totalPrice, stored.dpAmount, format(stored.startTime, "HH:mm")],
          [replacement.id, "PARTIAL", 350000, 175000, phone ? "11:00" : "10:30"]);
        assert.deepEqual(await receiptSnapshot(), originalReceipt);
        assert.equal(await prisma.bookingTransfer.count({ where: { bookingId: visit.id } }), 1);
      } finally { await context.close(); }
    });
  }
});
