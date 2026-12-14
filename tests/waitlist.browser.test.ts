import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium, type Page } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

async function capture(page: Page, filename: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, filename), fullPage: true, animations: "disabled", style: "nextjs-portal {display:none}" });
}

test("the front desk checks a cancellation, contacts the first patient and books once after consent",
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
    ...members, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
    serviceTypes: { create: { name: "Konsultasi", price: 350000, dpPercentage: 50, duration: 30 } },
  }, include: { serviceTypes: true } });
  const serviceTypeId = provider.serviceTypes[0].id;
  const appointment = {
    userId: provider.id, serviceTypeId, date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30),
    totalPrice: 350000, status: "CONFIRMED" as const,
  };
  const original = await prisma.booking.create({ data: { ...appointment, patientName: "Pasien awal", patientPhone: "0000000000" } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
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
  const page = await browser.newPage({ timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce",
    viewport: { width: 1440, height: 960 } });
  await page.goto(url + "/login");
  await page.getByLabel("Email", { exact: true }).fill(desk.email);
  await page.getByLabel("Kata sandi", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.waitForURL(/\/admin\//);
  await page.goto(url + "/admin/waitlist");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  async function add(name: string, phone: string) {
    await button("Tambah pasien").click();
    await dialog.getByLabel("Nama pasien").fill(name);
    await dialog.getByLabel("Nomor telepon").fill(phone);
    await dialog.getByLabel("Praktisi dan layanan").selectOption(serviceTypeId);
    await dialog.getByLabel("Tanggal").fill(format(startTime, "yyyy-MM-dd"));
    await dialog.getByLabel("Jam yang penuh").selectOption("09:00");
    await button("Masukkan ke daftar").click();
    await page.getByText(name, { exact: true }).waitFor();
  }
  await add("Ayu Simulasi", "081234567801");
  await add("Bima Simulasi", "081234567802");
  assert.equal(await page.getByText("Masih penuh", { exact: true }).count(), 2);
  assert.equal(await button("Buat reservasi").count(), 0);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId } }), 1);
  const cancelled = await prisma.booking.update({ where: { id: original.id }, data: { status: "CANCELLED" } });
  await button("Perbarui").click();
  await page.getByText("Tersedia", { exact: true }).waitFor();
  assert.equal(await button("Buat reservasi").count(), 1);
  assert.equal(await page.locator('a[href="tel:+6281234567801"]').count(), 1);
  await capture(page, "waitlist-desktop.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "waitlist-hp.png");
  await button("Buat reservasi").click();
  await dialog.getByText("Ayu Simulasi", { exact: true }).waitFor();
  assert.match((await dialog.innerText()).replace(/\s/g, ""), /Rp350\.000/);
  assert.equal(await button("Simpan reservasi").isDisabled(), true);
  await dialog.getByRole("checkbox").check();
  await button("Simpan reservasi").click();
  await page.getByText("Reservasi sudah dibuat.", { exact: true }).waitFor();
  await page.getByText("Masih penuh", { exact: true }).waitFor();
  assert.equal(await page.getByText("Ayu Simulasi", { exact: true }).count(), 0);
  const booked = await prisma.booking.findMany({ where: { serviceTypeId, status: "CONFIRMED" }, include: { receipts: true } });
  assert.equal(booked.length, 1);
  assert.deepEqual([booked[0].patientName, booked[0].startTime, booked[0].deskCreatedById, booked[0].paymentStatus, booked[0].receipts],
    ["Ayu Simulasi", startTime, desk.id, "UNPAID", []]);
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: original.id } }), cancelled);
  await button("Keluarkan Bima Simulasi").click();
  await button("Keluarkan dari daftar").click();
  await page.getByText("Belum ada pasien yang menunggu.", { exact: true }).waitFor();
  assert.equal(await prisma.waitlistEntry.count({ where: members }), 0);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId } }), 2);
});
