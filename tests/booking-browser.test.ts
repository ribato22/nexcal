import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium } from "playwright-core";

test("patients can choose a real opening and see the exact deposit before confirming", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const firstDay = addDays(startOfDay(new Date()), 1);
  const secondDay = addDays(firstDay, 1);
  const databaseDate = (day: Date) => new Date(format(day, "yyyy-MM-dd"));
  const org = await prisma.organization.create({ data: {
    name: "Praktik Melati", slug: randomUUID(), midtransServerKey: "SB-Mid-server-fixture-only",
    members: { create: {
      name: "Rani Pratama", email: randomUUID() + "@example.invalid", clinicName: "Praktik Melati", hashedPassword: "unused",
      serviceTypes: { create: { name: "Konsultasi awal", duration: 30, bufferTime: 10, price: 350000, dpPercentage: 50 } },
      dateOverrides: { create: [
        { date: databaseDate(firstDay), isBlocked: false, startTime: "09:00", endTime: "11:00" },
        { date: databaseDate(secondDay), isBlocked: false, startTime: "08:00", endTime: "09:00" },
      ] },
    } },
  }, include: { members: { include: { serviceTypes: true } } } });
  const practitioner = org.members[0];
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: practitioner.id } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });
  const booked = setHours(firstDay, 9);
  await prisma.booking.create({ data: {
    userId: practitioner.id, serviceTypeId: practitioner.serviceTypes[0].id, date: databaseDate(firstDay),
    startTime: booked, endTime: addMinutes(booked, 30), patientName: "Fixture", patientPhone: "0000000000",
  } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: {
      ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
    },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const { url } = await new Promise<{ url: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Next.js did not start")), 90_000);
    server.once("message", message => { clearTimeout(timeout); resolve(message as { url: string }); });
    server.once("exit", code => { clearTimeout(timeout); reject(Error(`Next.js exited with code ${code}`)); });
    server.once("error", reject);
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE }
    : { channel: "chrome" });
  t.after(() => browser.close());
  const screenshotDir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  for (const viewport of [{ name: "desktop", width: 1440, height: 960 }, { name: "phone", width: 390, height: 844 }]) {
    await t.test(viewport.name, async () => {
      const mobile = viewport.name === "phone";
      const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, locale: "id-ID" });
      try {
        await page.goto(url);
        const provider = page.getByRole("button", { name: /Rani Pratama/ });
        if (await provider.count()) await provider.click();
        await page.getByRole("button", { name: /Konsultasi awal/ }).click();
        await page.getByRole("button", { name: "Pilih jadwal" }).click();
        const suggestions = page.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button");
        await suggestions.nth(2).waitFor();
        assert.deepEqual(await suggestions.locator("strong").allTextContents(), ["10:00", "10:30", "08:00"]);
        if (mobile && screenshotDir) {
          await page.screenshot({ path: join(screenshotDir, "booking-slots-phone.png"),
            style: "nextjs-portal { display: none }", fullPage: true });
        }
        await suggestions.nth(2).click();
        await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
        await page.getByLabel("Nama lengkap").fill("Pasien Uji");
        await page.getByLabel("Nomor WhatsApp").fill("080000000000");
        assert.equal(await page.locator('input[name="startTime"]').inputValue(), "08:00");
        assert.equal(await page.locator('input[name="date"]').inputValue(), format(secondDay, "yyyy-MM-dd"));
        const costs = page.locator('dl[aria-label="Rincian biaya sebelum konfirmasi"]');
        assert.deepEqual(await costs.locator("dt").allTextContents(), ["Total", "Bayar sekarang", "Sisa di kasir"]);
        assert.deepEqual((await costs.locator("dd").allTextContents()).map(text => text.replace(/\s/g, "")),
          ["Rp350.000", "Rp175.000", "Rp175.000"]);
        const submit = page.getByRole("button", { name: "Konfirmasi reservasi" });
        assert.ok(await submit.isEnabled());
        const amountBox = await costs.boundingBox(), buttonBox = await submit.boundingBox();
        assert.ok(amountBox && buttonBox && amountBox.y + amountBox.height <= buttonBox.y);
        if (mobile) {
          const appointment = page.getByRole("region", { name: "Janji yang dipilih" });
          assert.match(await appointment.innerText(), /Konsultasi awal/);
          assert.match(await appointment.innerText(), /08:00/);
          const slotBox = await appointment.boundingBox();
          assert.ok(slotBox && slotBox.y + slotBox.height <= amountBox.y);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (screenshotDir) {
          await page.getByLabel("Nomor WhatsApp").blur();
          await page.screenshot({ path: join(screenshotDir, `booking-costs-${viewport.name}.png`),
            style: "nextjs-portal { display: none }", fullPage: true });
        }
      } finally { await page.close(); }
    });
  }
  // The test ends at the final confirmation and never requests a Snap transaction.
  assert.equal(await prisma.booking.count({ where: { userId: practitioner.id } }), 1);
});
