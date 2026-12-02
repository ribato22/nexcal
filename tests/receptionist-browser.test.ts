import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium, type Page } from "playwright-core";

test("an owner creates a receptionist who reschedules two practitioners' visits", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const key = randomUUID();
  const password = randomUUID();
  const ownerEmail = `owner-${key}@example.invalid`;
  const deskEmail = `desk-${key}@example.invalid`;
  const day = addDays(startOfDay(new Date()), 3);
  const targetDay = addDays(day, 1);
  const dateKey = (date: Date) => format(date, "yyyy-MM-dd");
  const clinic = await prisma.organization.create({ data: { slug: key, name: "Klinik Simulasi Melati" } });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: { organizationId: clinic.id } } });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  await prisma.user.create({ data: { email: ownerEmail, name: "Pemilik Simulasi", hashedPassword: await hash(password, 4),
    role: "OWNER", organizationId: clinic.id } });
  const visits = [];
  for (const [provider, patient] of [["Dr. Intan", "Ayu Simulasi"], ["Dr. Budi", "Bima Simulasi"]]) {
    const member = await prisma.user.create({ data: { email: randomUUID() + "@example.invalid", name: provider,
      hashedPassword: "unused", role: "STAFF", organizationId: clinic.id,
      dateOverrides: { create: { date: new Date(dateKey(targetDay)), isBlocked: false, startTime: "09:00", endTime: "12:00" } },
      serviceTypes: { create: { name: "Konsultasi", duration: 30 } } }, include: { serviceTypes: true } });
    const startTime = setHours(day, 9);
    const visit = await prisma.booking.create({ data: { userId: member.id, serviceTypeId: member.serviceTypes[0].id,
      patientName: patient, patientPhone: "000000", status: "CONFIRMED", date: new Date(dateKey(day)),
      startTime, endTime: addMinutes(startTime, 30) } });
    visits.push(visit);
  }
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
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
  async function login(page: Page, email: string) {
    await page.goto(origin + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
  }
  const owner = await browser.newPage();
  await login(owner, ownerEmail);
  await owner.getByRole("link", { name: "Tim Staf" }).click();
  await owner.getByRole("button", { name: "Tambah Staf", exact: true }).click();
  const form = owner.getByRole("dialog", { name: "Tambah Staf Baru" });
  await form.getByLabel(/Nama Lengkap/).fill("Rani Resepsionis");
  await form.getByLabel(/Email masuk/).fill(deskEmail);
  await form.getByLabel("Peran").selectOption({ label: "Resepsionis" });
  await form.getByLabel(/Kata sandi/).fill(password);
  await form.getByRole("button", { name: "Tambah Staf", exact: true }).click();
  await form.waitFor({ state: "hidden" });

  const desk = await browser.newPage({ viewport: { width: 1280, height: 850 }, locale: "id-ID", reducedMotion: "reduce" });
  await login(desk, deskEmail);
  await desk.waitForURL("**/admin/bookings");
  await desk.getByRole("heading", { name: "Reservasi", exact: true }).waitFor();
  assert.equal(await desk.getByRole("link", { name: "Pengaturan", exact: true }).count(), 0);
  assert.equal(await desk.getByRole("link", { name: "Laporan penerimaan", exact: true }).count(), 0);
  const search = desk.getByRole("searchbox", { name: "Cari nama atau nomor WhatsApp" });
  await search.fill("Simulasi");
  await Promise.all([
    desk.waitForURL(url => url.searchParams.get("search") === "Simulasi"),
    search.press("Enter"),
  ]);
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  for (const [index, visit] of visits.entries()) {
    if (index === 1) await desk.setViewportSize({ width: 390, height: 844 });
    await desk.getByRole("button", { name: "Detail reservasi " + visit.patientName, exact: true }).click();
    const dialog = desk.getByRole("dialog", { name: "Detail reservasi" });
    await dialog.getByLabel("Tanggal baru").fill(dateKey(targetDay));
    const times = dialog.getByLabel("Jam baru");
    const label = await times.getByRole("option", { name: /10[:.]30/ }).textContent({ timeout: 15000 });
    assert.ok(label);
    await times.selectOption({ label: label.trim() });
    if (evidence) await desk.screenshot({ path: join(evidence, "receptionist-" + (index === 0 ? "desktop" : "phone") + ".png"),
      animations: "disabled", style: "nextjs-portal { display:none }" });
    assert.ok(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await Promise.all([
      desk.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/admin/bookings"),
      dialog.getByRole("button", { name: "Simpan jadwal" }).click(),
    ]);
    await dialog.waitFor({ state: "hidden" });
    const stored = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
    const patientChanges = stored.rescheduleCount - stored.deskRescheduleCount;
    assert.deepEqual([format(stored.startTime, "yyyy-MM-dd HH:mm"), stored.userId, stored.deskRescheduleCount, patientChanges],
      [dateKey(targetDay) + " 10:30", visit.userId, 1, 0]);
  }
  await desk.goto(origin + "/admin/settings");
  await desk.waitForURL("**/admin/bookings");
});
