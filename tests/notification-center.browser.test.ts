import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, setHours, startOfDay, subDays } from "date-fns";
import { chromium, type Page } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";
import { ignoreDevReloads } from "./fixtures/dev-reloads";

test("two operators cannot overwrite the same WhatsApp review or retry an uncertain delivery", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { name: "Klinik Simulasi Melati", slug: randomUUID(),
    whatsappRemindersEnabled: true, multiwaUrl: "http://127.0.0.1:1", multiwaSessionId: "mock", multiwaApiKey: "mock" } });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: { organizationId: clinic.id } } });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const member = { organizationId: clinic.id, hashedPassword: await hash(password, 4) };
  const owner = await prisma.user.create({ data: { ...member, role: "OWNER", name: "Sari Pemilik", email: randomUUID() + "@example.invalid" } });
  const desk = await prisma.user.create({ data: { ...member, role: "RECEPTIONIST", name: "Rani Resepsionis", email: randomUUID() + "@example.invalid" } });
  const doctor = await prisma.user.create({ data: { ...member, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid",
    serviceTypes: { create: { name: "Konsultasi", duration: 30 } } }, include: { serviceTypes: true } });
  const startTime = setHours(addDays(startOfDay(new Date()), 1), 10);
  const visit = await prisma.booking.create({ data: { userId: doctor.id, serviceTypeId: doctor.serviceTypes[0].id,
    date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30), status: "CONFIRMED",
    patientName: "Ayu Simulasi", patientPhone: "080000000000", patientNotes: "Catatan privat simulasi" } });
  const bookingId = visit.id;
  const scheduledFor = subDays(startTime, 1);
  await prisma.bookingReminder.create({ data: { bookingId, status: "FAILED", failureReason: "restore_review",
    scheduledFor, nextAttemptAt: scheduledFor } });
  await prisma.bookingLifecycleJob.create({ data: { bookingId, channel: "whatsapp", kind: "confirmed",
    state: "attention", reason: "delivery_unknown", attempts: 1 } });

  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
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
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  const incident = (page: Page, kind: string) => page.getByRole("article").filter({ hasText: visit.patientName }).filter({ hasText: kind });
  const reminder = (page: Page) => incident(page, "Pengingat kunjungan");
  const message = (page: Page) => incident(page, "Konfirmasi reservasi");
  async function openQueue(email: string, phone: boolean) {
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
    await ignoreDevReloads(page);
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(/\/admin\//);
    await page.goto(url + "/admin/notifications");
    await page.getByRole("heading", { name: "Notifikasi WhatsApp" }).waitFor();
    await page.getByRole("link", { name: /Perlu ditinjau/ }).waitFor();
    await reminder(page).waitFor();
    await message(page).waitFor();
    assert.equal(await page.getByRole("button", { name: /kirim ulang|coba lagi/i }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(!(await page.getByRole("main").innerText()).includes(visit.patientNotes!));
    if (evidence) await page.screenshot({ path: join(evidence, phone ? "notifications-phone.png" : "notifications-desktop.png"),
      animations: "disabled", style: "nextjs-portal { display: none }" });
    await reminder(page).getByRole("button", { name: "Tinjau", exact: true }).click();
    await page.getByRole("radio", { name: "Ditangani di luar NexCal" }).waitFor();
    if (evidence) await page.screenshot({ path: join(evidence, phone ? "review-phone.png" : "review-desktop.png"),
      animations: "disabled", style: "nextjs-portal { display: none }" });
    return page;
  }

  const desktop = await openQueue(owner.email, false);
  const mobile = await openQueue(desk.email, true);
  const save = (page: Page) => page.getByRole("button", { name: "Simpan hasil" });
  await mobile.getByRole("radio", { name: "Tidak perlu dikirim" }).check();
  await desktop.getByRole("radio", { name: "Sudah diterima MultiWA" }).check();
  await save(desktop).click();
  await reminder(desktop).waitFor({ state: "hidden" });
  await message(desktop).waitFor();
  await save(mobile).click();
  await mobile.getByText(/sudah ditinjau atau berubah/i).waitFor();
  await mobile.getByRole("link", { name: /Riwayat/ }).click();
  await reminder(mobile).getByText(/Sudah diterima MultiWA/).waitFor();
  const history = await reminder(mobile).innerText();
  assert.ok(history.includes(owner.name));
  assert.doesNotMatch(history, /Tidak perlu dikirim/);
  assert.equal(await message(mobile).count(), 0);
  await mobile.getByRole("link", { name: "Perlu ditinjau" }).click();
  await message(mobile).waitFor();
  await mobile.getByRole("link", { name: "Pengingat", exact: true }).click();
  await mobile.getByText("Tidak ada notifikasi yang perlu ditinjau").waitFor();
  await mobile.getByRole("link", { name: "Reservasi", exact: true }).and(mobile.locator("main a")).click();
  await message(mobile).waitFor();
  const raw = await prisma.bookingReminder.findUniqueOrThrow({ where: { bookingId } });
  assert.deepEqual([raw.status, raw.failureReason, raw.attempts, raw.sentAt], ["FAILED", "restore_review", 0, null]);
  const queued = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: { bookingId, channel: "whatsapp" } } });
  assert.deepEqual([queued.state, queued.reason, queued.attempts], ["attention", "delivery_unknown", 1]);
});
