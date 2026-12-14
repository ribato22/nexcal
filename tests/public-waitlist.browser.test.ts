import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { id } from "date-fns/locale";
import { chromium } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

test("a patient joins a full slot from desktop and mobile without duplicating the queue or the appointment",
  { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { name: "Klinik Simulasi Melati", slug: randomUUID() } });
  const members = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.waitlistEntry.deleteMany({ where: members });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const desk = await prisma.user.create({ data: {
    ...members, role: "RECEPTIONIST", name: "Rani", hashedPassword: await hash(password, 4), email: randomUUID() + "@example.invalid",
  } });
  const startTime = setHours(addDays(startOfDay(new Date()), 3), 9);
  const provider = await prisma.user.create({ data: {
    ...members, role: "STAFF", name: "Dr. Intan Melati", clinicName: clinic.name,
    email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
    serviceTypes: { create: { name: "Konsultasi umum", price: 350000, duration: 30 } },
  }, include: { serviceTypes: true } });
  const serviceTypeId = provider.serviceTypes[0].id;
  const original = await prisma.booking.create({ data: {
    userId: provider.id, serviceTypeId, date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30),
    totalPrice: 350000, status: "CONFIRMED", patientName: "Pasien sebelumnya", patientPhone: "0000000000",
  } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
      MIDTRANS_SERVER_KEY: "", MIDTRANS_CLIENT_KEY: "", MIDTRANS_SIGNATURE_SECRET_KEY: "" },
  });
  t.after(async () => {
    if (!server.connected) return;
    const exited = once(server, "exit", { signal: AbortSignal.timeout(10_000) });
    server.disconnect();
    await exited;
  });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const options = { timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" } as const;
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (directory) await mkdir(directory, { recursive: true });
  const name = "Ayu Simulasi";
  const international = "+6281200000123";
  let entryId: string | undefined;
  for (const mobile of [false, true]) {
    const page = await browser.newPage({ ...options, isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 } });
    await page.goto(url);
    const practitioner = page.getByRole("button", { name: /Dr\. Intan Melati/ });
    if (await practitioner.count()) await practitioner.click();
    await page.getByRole("button", { name: /Konsultasi umum/ }).click();
    await page.getByRole("button", { name: "Pilih jadwal" }).click();
    await page.getByText("Pilih lewat kalender", { exact: true }).click();
    const dates = page.getByRole("group", { name: /Pilih tanggal/ });
    await dates.waitFor();
    const day = dates.getByRole("button", { name: format(startTime, "EEEE, d MMMM yyyy", { locale: id }), exact: true });
    if (!(await day.count())) await page.getByRole("button", { name: "Bulan berikutnya" }).click();
    await day.click();
    if (mobile) {
      await page.getByRole("region", { name: "Pilih waktu" }).getByRole("button", { name: "09:30", exact: true }).click();
    }
    const joinQueue = page.getByRole("button", { name: "Masuk daftar tunggu" });
    await joinQueue.click();
    assert.ok(await page.getByRole("button", { name: "Lanjut isi data diri" }).isDisabled());
    const times = page.getByLabel("Jam yang diinginkan");
    await times.selectOption("09:00");
    assert.equal(await times.locator('option[value="09:30"]').count(), 0, "free slots cannot enter the queue");
    assert.doesNotMatch(await page.locator("main").innerText(), /Pasien sebelumnya|Ayu Simulasi|6281200000123/);
    await page.getByLabel("Nama lengkap").fill(name);
    await page.getByLabel("Nomor telepon").fill(mobile ? international : "081200000123");
    const consent = page.getByRole("checkbox", { name: /Saya bersedia dihubungi/ });
    assert.equal(await consent.isChecked(), false);
    await consent.check();
    const submit = page.getByRole("button", { name: "Kirim permintaan" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (directory) {
      await submit.evaluate(button => {
        button.scrollIntoView({ block: "end", behavior: "instant" });
        window.scrollBy({ top: 24, behavior: "instant" });
      });
      await page.screenshot({ path: join(directory, "public-waitlist-" + (mobile ? "hp" : "desktop") + ".png"),
        animations: "disabled", style: "nextjs-portal {display:none}" });
    }
    await submit.click();
    await page.getByRole("status").filter({ hasText: /Permintaan diterima/ }).waitFor();
    assert.equal(await page.getByRole("link", { name: /Kelola reservasi/i }).count(), 0);
    const queue = await prisma.waitlistEntry.findMany({ where: members });
    assert.equal(queue.length, 1);
    const [entry] = queue;
    assert.deepEqual([entry.patientName, entry.patientPhone, entry.serviceTypeId, entry.startTime],
      [name, international, serviceTypeId, startTime]);
    if (entryId) assert.equal(entry.id, entryId);
    entryId = entry.id;
    assert.deepEqual(await prisma.booking.findMany({ where: { serviceTypeId } }), [original]);
    await page.close();
  }
  const staff = await browser.newPage(options);
  await staff.goto(url + "/login");
  await staff.getByLabel("Email", { exact: true }).fill(desk.email);
  await staff.getByLabel("Kata sandi", { exact: true }).fill(password);
  await staff.getByRole("button", { name: "Masuk", exact: true }).click();
  await staff.waitForURL(/\/admin\//);
  await staff.goto(url + "/admin/waitlist");
  await staff.getByText(name, { exact: true }).waitFor();
  await staff.getByText("Masih penuh", { exact: true }).waitFor();
  assert.equal(await staff.locator('a[href^="tel:"]').count(), 0);
  assert.equal(await staff.getByRole("button", { name: "Saya hubungi" }).count(), 0);
  assert.equal(await staff.getByRole("button", { name: "Buat reservasi" }).count(), 0);
});
