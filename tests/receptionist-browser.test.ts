import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { Booking } from "@prisma/client";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium, type Page } from "playwright-core";

test("a receptionist reschedules visits and the owner deactivates staff without losing those visits", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const key = randomUUID();
  const password = randomUUID();
  const ownerEmail = `owner-${key}@example.invalid`;
  const deskEmail = `desk-${key}@example.invalid`;
  const practitionerEmail = `practitioner-${key}@example.invalid`;
  const day = addDays(startOfDay(new Date()), 3);
  const targetDay = addDays(day, 1);
  const dateKey = (date: Date) => format(date, "yyyy-MM-dd");
  const clinic = await prisma.organization.create({ data: { slug: key, name: "Klinik Simulasi Melati",
    whatsappRemindersEnabled: true, multiwaUrl: "http://127.0.0.1:1", multiwaApiKey: "test", multiwaSessionId: "test" } });
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: { organizationId: clinic.id } } } });
      await prisma.booking.deleteMany({ where: { user: { organizationId: clinic.id } } });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  await prisma.user.create({ data: { email: ownerEmail, name: "Pemilik Simulasi", hashedPassword: await hash(password, 4),
    role: "OWNER", organizationId: clinic.id } });
  const visits: Booking[] = [];
  for (const [provider, patient] of [["Dr. Intan", "Ayu Simulasi"], ["Dr. Budi", "Bima Simulasi"]]) {
    const member = await prisma.user.create({ data: { email: provider === "Dr. Intan" ? practitionerEmail : randomUUID() + "@example.invalid", name: provider,
      hashedPassword: await hash(password, 4), role: "STAFF", organizationId: clinic.id,
      dateOverrides: { create: { date: new Date(dateKey(targetDay)), isBlocked: false, startTime: "09:00", endTime: "12:00" } },
      serviceTypes: { create: { name: "Konsultasi", duration: 30, price: 350000 } } }, include: { serviceTypes: true } });
    const startTime = setHours(day, 9);
    const visit = await prisma.booking.create({ data: { userId: member.id, serviceTypeId: member.serviceTypes[0].id,
      patientName: patient, patientPhone: "000000", status: "CONFIRMED", date: new Date(dateKey(day)),
      startTime, endTime: addMinutes(startTime, 30), paymentStatus: "PARTIAL", totalPrice: 350000, dpAmount: 175000,
      receipts: { create: { amount: 175000, source: "MIDTRANS", receivedAt: new Date() } } } });
    visits.push(visit);
  }
  const today = startOfDay(new Date());
  const tomorrow = addDays(today, 1);
  await prisma.booking.createMany({ data: Array.from({ length: 27 }, (_, i) => {
    const visit = visits[i % visits.length];
    const appointmentDay = i === 0 ? today : tomorrow;
    const startTime = addMinutes(setHours(appointmentDay, 8), i * 15);
    return { id: key + "-" + i, userId: visit.userId, serviceTypeId: visit.serviceTypeId, patientPhone: "000000",
      whatsappReminderOptIn: i < 26,
      patientName: i === 0 ? "Jadwal uji hari ini" : "Kontrol uji " + String(i).padStart(2, "0"),
      status: "CONFIRMED", date: new Date(dateKey(appointmentDay)), startTime, endTime: addMinutes(startTime, 30) };
  }) });
  await prisma.bookingReminder.updateMany({ where: { booking: { user: { organizationId: clinic.id } } },
    data: { status: "FAILED", failureReason: "invalid_phone", attempts: 1 } });
  const unknown = { bookingId: key + "-25" };
  const before = await prisma.bookingReminder.update({ where: unknown, data: { failureReason: "delivery_unknown" } });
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
    page.setDefaultTimeout(20_000);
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
  await owner.getByRole("dialog", { name: "Staf berhasil ditambahkan" }).getByRole("button", { name: "Tutup" }).click();

  const desk = await browser.newPage({ viewport: { width: 1280, height: 850 }, locale: "id-ID", reducedMotion: "reduce" });
  await login(desk, deskEmail);
  await desk.waitForURL("**/admin/bookings");
  await desk.getByRole("heading", { name: "Reservasi", exact: true }).waitFor();
  assert.equal(await desk.getByRole("link", { name: "Pengaturan", exact: true }).count(), 0);
  assert.equal(await desk.getByRole("link", { name: "Laporan penerimaan", exact: true }).count(), 0);
  const search = desk.getByRole("searchbox", { name: "Cari nama atau nomor WhatsApp" });
  const dayFilter = desk.getByLabel("Hari kunjungan");
  const applyFilters = desk.getByRole("button", { name: "Filter", exact: true });
  await dayFilter.selectOption({ label: "Hari ini" });
  await applyFilters.click();
  await desk.getByRole("button", { name: "Detail reservasi Jadwal uji hari ini", exact: true }).waitFor();
  await desk.getByText("1 reservasi", { exact: true }).waitFor();
  await dayFilter.selectOption({ label: "Besok" });
  await applyFilters.click();
  const pagination = desk.getByRole("navigation", { name: "Halaman reservasi" });
  await pagination.getByText("Halaman 1 dari 2").waitFor();
  await desk.getByText("26 reservasi", { exact: true }).waitFor();
  assert.equal(await desk.getByRole("button", { name: /^Detail reservasi Kontrol uji/ }).count(), 25);
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await desk.screenshot({ path: join(evidence, "reservasi-besok-desktop.png"), animations: "disabled",
      style: "nextjs-portal { display:none }" });
  }
  await desk.setViewportSize({ width: 390, height: 844 });
  await pagination.getByRole("link", { name: "Berikutnya" }).click();
  await pagination.getByText("Halaman 2 dari 2").waitFor();
  await desk.getByRole("button", { name: "Detail reservasi Kontrol uji 26", exact: true }).waitFor();
  assert.ok(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (evidence) await desk.screenshot({ path: join(evidence, "reservasi-besok-hp.png"), animations: "disabled",
    style: "nextjs-portal { display:none }" });
  await search.fill("Kontrol uji 01");
  await applyFilters.click();
  await desk.getByText("1 reservasi", { exact: true }).waitFor();
  await desk.getByRole("button", { name: "Detail reservasi Kontrol uji 01", exact: true }).waitFor();
  assert.equal(new URL(desk.url()).searchParams.get("day"), "tomorrow");
  assert.notEqual(new URL(desk.url()).searchParams.get("page"), "2");
  await search.fill("");
  await dayFilter.selectOption({ label: "Hari ini dan besok" });
  const attention = desk.getByRole("checkbox", { name: "Pengingat perlu diperiksa" });
  await attention.check();
  await desk.setViewportSize({ width: 1280, height: 850 });
  await applyFilters.click();
  await pagination.getByText("Halaman 1 dari 2").waitFor();
  await desk.getByRole("button", { name: "Detail reservasi Jadwal uji hari ini" }).waitFor();
  await desk.getByText("Nomor WhatsApp pasien tidak valid.").first().waitFor();
  if (evidence) await desk.screenshot({ path: join(evidence, "pengingat-perlu-diperiksa-desktop.png"), animations: "disabled",
    style: "nextjs-portal {display:none}" });
  await desk.setViewportSize({ width: 390, height: 844 });
  await pagination.getByRole("link", { name: "Berikutnya" }).click();
  await pagination.getByText("Halaman 2 dari 2").waitFor();
  assert.equal(new URL(desk.url()).searchParams.get("reminder"), "attention");
  assert.equal(await dayFilter.inputValue(), "next-two-days");
  assert.ok(await attention.isChecked());
  const uncertainVisit = desk.getByRole("button", { name: "Detail reservasi Kontrol uji 25" });
  await uncertainVisit.waitFor();
  assert.equal(await desk.getByRole("button", { name: "Detail reservasi Kontrol uji 26" }).count(), 0);
  await desk.getByText("Periksa riwayat MultiWA sebelum menghubungi pasien.", { exact: true }).filter({ visible: true }).waitFor();
  assert.ok(await desk.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (evidence) await desk.screenshot({ path: join(evidence, "pengingat-perlu-diperiksa-hp.png"), animations: "disabled",
    style: "nextjs-portal {display:none}" });
  await uncertainVisit.click();
  const reminderDetail = desk.getByRole("dialog", { name: "Detail reservasi" });
  await reminderDetail.getByText("Pengiriman belum terverifikasi", { exact: true }).waitFor();
  assert.equal(await reminderDetail.getByRole("button", { name: /kirim ulang|coba lagi/i }).count(), 0);
  await desk.keyboard.press("Escape");
  await reminderDetail.waitFor({ state: "hidden" });
  assert.deepEqual(await prisma.bookingReminder.findUniqueOrThrow({ where: unknown }), before);
  await attention.uncheck();
  await desk.setViewportSize({ width: 1280, height: 850 });
  await dayFilter.selectOption({ label: "Semua tanggal" });
  await search.fill("Simulasi");
  await Promise.all([
    desk.waitForURL(url => url.searchParams.get("search") === "Simulasi"),
    search.press("Enter"),
  ]);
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

  await owner.goto(origin + "/admin/bookings?search=Simulasi");
  for (const [index, visit] of visits.entries()) {
    await owner.setViewportSize(index === 0 ? { width: 1280, height: 850 } : { width: 390, height: 844 });
    if (index === 1) {
      await owner.getByRole("button", { name: "Aksi reservasi " + visit.patientName, exact: true }).click();
      await owner.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
      const settlement = owner.getByRole("dialog", { name: "Pelunasan kasir" });
      await settlement.getByRole("radio", { name: "Transfer bank" }).check();
      await settlement.getByRole("button", { name: "Simpan pelunasan" }).click();
      await settlement.waitFor({ state: "hidden" });
    }
    const ledger = () => prisma.paymentReceipt.findMany({ where: { bookingId: visit.id }, orderBy: { id: "asc" } });
    const receipts = await ledger();
    assert.equal(receipts.length, index === 0 ? 1 : 2);
    await owner.getByRole("button", { name: "Jadwalkan ulang " + visit.patientName, exact: true }).click();
    const dialog = owner.getByRole("dialog", { name: "Detail reservasi" });
    await dialog.getByLabel("Jam baru").selectOption("11:00");
    assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await owner.screenshot({ path: join(evidence, "jadwal-pemilik-" + (index === 0 ? "desktop" : "hp") + ".png"),
      animations: "disabled", style: "nextjs-portal { display:none }" });
    await dialog.getByRole("button", { name: "Simpan jadwal" }).click();
    await dialog.waitFor({ state: "hidden" });
    await owner.getByRole("status").filter({ hasText: "Jadwal kunjungan " + visit.patientName + " telah diperbarui." }).waitFor();
    const moved = await prisma.booking.findUniqueOrThrow({ where: { id: visit.id } });
    assert.deepEqual([format(moved.startTime, "yyyy-MM-dd HH:mm"), moved.rescheduleCount, moved.deskRescheduleCount],
      [dateKey(targetDay) + " 11:00", 2, 2]);
    assert.deepEqual(await ledger(), receipts);
  }
  await owner.setViewportSize({ width: 1280, height: 850 });
  await owner.goto(origin + "/admin/staff");

  const practitioner = await browser.newPage();
  await login(practitioner, practitionerEmail);
  await practitioner.waitForURL("**/admin/dashboard");
  async function currentSession(page: Page) {
    const response = await page.request.get(origin + "/api/auth/session");
    assert.equal(response.status(), 200);
    return response.json();
  }
  assert.equal((await currentSession(practitioner)).user.email, practitionerEmail);
  assert.equal((await currentSession(desk)).user.email, deskEmail);

  async function deactivate(name: string) {
    await owner.getByRole("button", { name: "Aksi staf " + name, exact: true }).click();
    await owner.getByRole("button", { name: "Nonaktifkan staf", exact: true }).click();
    const confirmation = owner.getByRole("dialog");
    await confirmation.getByRole("button", { name: "Nonaktifkan", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    await owner.getByRole("listitem").filter({ has: owner.getByRole("heading", { name, exact: true }) })
      .getByText("Nonaktif", { exact: true }).waitFor();
  }
  async function verifyRevoked(page: Page, email: string) {
    await page.goto(origin + "/admin/bookings");
    await page.waitForURL(url => url.pathname === "/login");
    assert.equal(await currentSession(page), null);
    await login(page, email);
    await page.getByText("Email atau password salah. Silakan coba lagi.", { exact: true }).waitFor();
    assert.equal(await currentSession(page), null);
  }

  await deactivate("Dr. Intan");
  await verifyRevoked(practitioner, practitionerEmail);
  await desk.goto(origin + "/admin/bookings");
  await desk.getByRole("link", { name: /Kunjungan praktisi nonaktif/i }).click();
  await desk.getByRole("heading", { name: "Kunjungan praktisi nonaktif", exact: true }).waitFor();
  await desk.getByRole("button", { name: "Detail reservasi Ayu Simulasi", exact: true }).waitFor();
  assert.equal(await desk.getByRole("button", { name: "Detail reservasi Bima Simulasi", exact: true }).count(), 0);
  if (evidence) await desk.screenshot({ path: join(evidence, "kunjungan-praktisi-nonaktif-hp.png"), animations: "disabled",
    style: "nextjs-portal { display:none }" });
  await deactivate("Rani Resepsionis");
  if (evidence) await owner.screenshot({ path: join(evidence, "staf-nonaktif-desktop.png"), animations: "disabled",
    style: "nextjs-portal { display:none }" });
  await verifyRevoked(desk, deskEmail);
});
