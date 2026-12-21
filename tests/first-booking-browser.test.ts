import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, format } from "date-fns";
import { Client } from "pg";
import { chromium, type Page } from "playwright-core";

async function capture(page: Page, name: string) {
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: join(directory, name), animations: "disabled",
    style: "nextjs-portal { display: none }" });
}

test("a new owner publishes a service and hours, then a patient books its first slot on a phone", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const password = randomUUID();
  const practice = await prisma.organization.create({ data: {
    slug: randomUUID(), name: "Klinik Simulasi Melati", members: { create: {
      name: "Dina Melati", clinicName: "Klinik Simulasi Melati", role: "OWNER",
      email: `melati+${randomUUID().slice(0, 8)}@example.invalid`, hashedPassword: await hash(password, 4),
    } },
  }, include: { members: true } });
  const owner = practice.members[0];
  t.after(async () => {
    try {
      await prisma.user.delete({ where: { id: owner.id } });
      await prisma.organization.delete({ where: { id: practice.id } });
    } finally { await prisma.$disconnect(); }
  });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: {
      ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
      NEXCAL_REMINDER_DELIVERY_DISABLED: "true", MIDTRANS_SERVER_KEY: "", MIDTRANS_CLIENT_KEY: "",
      MIDTRANS_SIGNATURE_SECRET_KEY: "", MULTIWA_API_URL: "", MULTIWA_API_KEY: "", MULTIWA_SESSION_ID: "",
    },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const url = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Next.js did not start")), 90_000);
    server.once("message", message => { clearTimeout(timeout); resolve((message as { url: string }).url); });
    server.once("error", error => { clearTimeout(timeout); reject(error); });
    server.once("exit", code => { clearTimeout(timeout); reject(Error(`Next.js exited with code ${code}`)); });
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: "id-ID" });
  const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "id-ID" };
  const serviceName = "Konsultasi pertama";
  const patientName = "Pasien Simulasi";
  const day = addDays(new Date(), 1);
  const weekday = new Intl.DateTimeFormat("id-ID", { weekday: "long" }).format(day);
  const guide = desktop.getByRole("region", { name: "Siap menerima reservasi" });
  const dashboard = desktop.getByRole("navigation", { name: "Navigasi admin" }).getByRole("link", { name: "Dashboard" });

  await desktop.goto(url + "/login");
  await desktop.getByLabel("Email", { exact: true }).fill(owner.email);
  await desktop.getByLabel("Kata sandi", { exact: true }).fill(password);
  await desktop.getByRole("button", { name: "Masuk", exact: true }).click();
  const addService = guide.getByRole("link", { name: "Tambah layanan" });
  await addService.waitFor();
  await capture(desktop, "first-booking-guide-desktop.png");
  await addService.click();
  await desktop.getByRole("button", { name: /^Tambah layanan$/i }).click();
  const dialog = desktop.getByRole("dialog", { name: "Tambah layanan" });
  await dialog.getByRole("textbox", { name: /nama layanan/i }).fill(serviceName);
  await dialog.getByRole("button", { name: /simpan layanan/i }).click();
  await dialog.waitFor({ state: "hidden" });
  await dashboard.click();

  await guide.getByRole("link", { name: "Atur jam praktik" }).click();
  await desktop.getByRole("button", { name: "Tambah sesi " + weekday }).click();
  await desktop.getByLabel(weekday + " mulai, sesi 1").fill("09:00");
  await desktop.getByLabel(weekday + " selesai, sesi 1").fill("11:00");
  await desktop.getByRole("button", { name: "Simpan Jadwal" }).click();
  await desktop.getByText("Jadwal berhasil disimpan!", { exact: true }).waitFor();
  await dashboard.click();
  const preview = guide.getByRole("link", { name: "Coba sebagai pasien" });
  await preview.waitFor();
  assert.equal(await preview.getAttribute("href"), "/");
  const details = await guide.innerText();
  assert.match(details, /Konsultasi pertama bersama Dina Melati/);
  assert.match(details, /09:00/);
  const ownerPhone = await browser.newPage({ ...phone, storageState: await desktop.context().storageState() });
  const mobileGuide = ownerPhone.getByRole("region", { name: "Siap menerima reservasi" });
  // Hold only the test database's slot lookup while the rest of the dashboard renders.
  const scheduleLock = new Client({ connectionString: process.env.NEXCAL_TEST_DATABASE_URL });
  await scheduleLock.connect();
  try {
    await scheduleLock.query("BEGIN");
    await scheduleLock.query("LOCK TABLE schedules IN ACCESS EXCLUSIVE MODE");
    await ownerPhone.goto(desktop.url(), { waitUntil: "commit" });
    await ownerPhone.getByRole("heading", { name: "Agenda hari ini" }).waitFor();
    await ownerPhone.getByRole("heading", { name: "Penerimaan bruto" }).waitFor();
    assert.equal(await mobileGuide.getByRole("link", { name: "Coba sebagai pasien" }).count(), 0);
    await scheduleLock.query("ROLLBACK");
  } finally { await scheduleLock.end(); }
  await mobileGuide.getByRole("link", { name: "Coba sebagai pasien" }).waitFor();
  assert.ok(await ownerPhone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Guide overflows phone");
  await mobileGuide.scrollIntoViewIfNeeded();
  await capture(ownerPhone, "first-booking-guide-phone.png");

  // Follow the same advertised link without inheriting the owner's session.
  const patient = await browser.newPage(phone);
  await patient.goto(await preview.evaluate(link => (link as HTMLAnchorElement).href));
  const provider = patient.getByRole("button", { name: /Dina Melati/ });
  if (await provider.count()) await provider.click();
  await patient.getByRole("button", { name: new RegExp(serviceName) }).click();
  await patient.getByRole("button", { name: "Pilih jadwal" }).click();
  const firstSlot = patient.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button").first();
  assert.equal(await firstSlot.locator("strong").innerText(), "09:00");
  await firstSlot.click();
  await patient.getByRole("button", { name: "Lanjut isi data diri" }).click();
  await patient.getByLabel("Nama lengkap").fill(patientName);
  const contact = patient.getByLabel("Nomor WhatsApp");
  await contact.fill("447700900123");
  await patient.getByRole("button", { name: "Konfirmasi reservasi" }).click();
  await patient.getByRole("alert").filter({ hasText: /nomor.*internasional.*\+/i }).waitFor();
  assert.equal(await prisma.booking.count({ where: { userId: owner.id } }), 0);
  assert.equal(await patient.getByLabel("Nama lengkap").inputValue(), patientName);
  assert.ok(await patient.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await contact.scrollIntoViewIfNeeded();
  await capture(patient, "phone-correction.png");
  // The same digits with and without "+" can address two different patients.
  await contact.fill("81 90-1234-5678");
  await patient.getByRole("button", { name: "Konfirmasi reservasi" }).click();
  const choices = patient.getByRole("group", { name: "Pilih nomor tujuan WhatsApp" });
  await choices.waitFor({ timeout: 8000 });
  assert.equal(await contact.inputValue(), "81 90-1234-5678");
  assert.equal(await prisma.booking.count({ where: { userId: owner.id } }), 0);
  assert.ok(await patient.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await choices.scrollIntoViewIfNeeded();
  await capture(patient, "confirm-country-phone.png");
  await patient.setViewportSize({ width: 1366, height: 900 });
  await capture(patient, "confirm-country-desktop.png");
  await choices.getByRole("button", { name: /Indonesia.*\+62/ }).click();
  assert.equal(await contact.inputValue(), "+62819012345678");
  assert.equal(await prisma.booking.count({ where: { userId: owner.id } }), 0);
  await patient.setViewportSize({ width: 390, height: 844 });
  await contact.fill("81 90-1234-5678");
  await choices.getByRole("button", { name: /Internasional.*\+81/ }).click();
  assert.equal(await contact.inputValue(), "+819012345678");
  assert.equal(await prisma.booking.count({ where: { userId: owner.id } }), 0);
  await patient.getByRole("button", { name: "Konfirmasi reservasi" }).click();
  await patient.getByRole("heading", { name: "Reservasi tercatat." }).waitFor();
  const bookings = await prisma.booking.findMany({ where: { userId: owner.id }, include: { serviceType: true } });
  assert.equal(bookings.length, 1);
  assert.equal(bookings[0].patientName, patientName);
  assert.equal(bookings[0].patientPhone, "+819012345678");
  assert.equal(bookings[0].serviceType.name, serviceName);
  assert.equal(format(bookings[0].startTime, "yyyy-MM-dd HH:mm"), format(day, "yyyy-MM-dd") + " 09:00");

  await desktop.reload();
  await desktop.getByRole("heading", { name: "Agenda hari ini" }).waitFor();
  assert.equal(await guide.count(), 0);
  await desktop.getByRole("heading", { name: "Penerimaan bruto" }).waitFor();
});
