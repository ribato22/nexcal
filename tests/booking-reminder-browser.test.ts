import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { addDays, addMinutes, format, startOfDay, subHours } from "date-fns";
import { hash } from "bcryptjs";
import { chromium, type Page } from "playwright-core";

test("a clinic can manage patient-approved reminders and see the receipt-based balance", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const { dispatchNextBookingReminder } = await import("../src/lib/booking-reminders");
  const requests: Array<{ to: string; text: string }> = [];
  const stub = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/api/sessions/reminder-test/messages/send"
      || req.headers["x-api-key"] !== "local-reminder-test") {
      res.writeHead(404).end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "Content-Type": "application/json" }).end('{"success":true}');
  });
  stub.listen(0, "127.0.0.1");
  await once(stub, "listening");
  t.after(() => new Promise<void>(resolve => stub.close(() => resolve())));
  const key = randomUUID();
  const password = randomUUID();
  const day = addDays(startOfDay(new Date()), 3);
  const nextDay = addDays(day, 1);
  const org = await prisma.organization.create({ data: {
    name: "Praktik Melati", slug: key,
    multiwaUrl: "http://127.0.0.1:" + (stub.address() as AddressInfo).port,
    multiwaApiKey: "local-reminder-test", multiwaSessionId: "reminder-test",
    members: { create: {
      name: "Dr. Intan", email: key + "@example.invalid", clinicName: "Praktik Melati",
      role: "OWNER", hashedPassword: await hash(password, 4),
      serviceTypes: { create: { name: "Konsultasi klinik", duration: 30, price: 350000, dpPercentage: 50 } },
      dateOverrides: { create: [day, nextDay].map(date => ({
        date: new Date(format(date, "yyyy-MM-dd")), isBlocked: false, startTime: "09:00", endTime: "12:00",
      })) },
    } },
  }, include: { members: true } });
  const practitioner = org.members[0];
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { userId: practitioner.id } } });
      await prisma.user.delete({ where: { id: practitioner.id } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });

  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: {
      ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
      NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
      MIDTRANS_SERVER_KEY: "", MIDTRANS_CLIENT_KEY: "", MIDTRANS_SIGNATURE_SECRET_KEY: "",
      MULTIWA_API_URL: "", MULTIWA_API_KEY: "", MULTIWA_SESSION_ID: "",
    },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const { url } = await new Promise<{ url: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Booking server startup timed out")), 90_000);
    server.once("message", result => { clearTimeout(timer); resolve(result as { url: string }); });
    server.once("error", error => { clearTimeout(timer); reject(error); });
    server.once("exit", code => { clearTimeout(timer); reject(Error("Booking server exited " + code)); });
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const patient = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const staff = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "id-ID", reducedMotion: "reduce" });
  const screenshotDir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  async function capture(page: Page, filename: string) {
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, filename),
      animations: "disabled", style: "nextjs-portal { display: none }" });
  }

  async function openBookingForm() {
    await patient.goto(url);
    const provider = patient.getByRole("button", { name: /Dr\. Intan/ });
    if (await provider.count()) await provider.click();
    await patient.getByRole("button", { name: /Konsultasi klinik/ }).click();
    await patient.getByRole("button", { name: "Pilih jadwal" }).click();
    await patient.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button").first().click();
    await patient.getByRole("button", { name: "Lanjut isi data diri" }).click();
    await patient.getByRole("heading", { name: "Data diri Anda" }).waitFor();
  }
  const consent = patient.getByRole("checkbox", { name: /Ingatkan saya lewat WhatsApp/i });
  async function book(name: string, optIn: boolean, phone = "080000000000") {
    await openBookingForm();
    await patient.getByLabel("Nama lengkap").fill(name);
    const contact = patient.getByLabel("Nomor WhatsApp");
    if (optIn) {
      await contact.fill("81 90-1234-5678");
      await consent.check();
      await patient.getByRole("button", { name: /Internasional.*\+81/ }).click();
      assert.equal(await consent.isChecked(), false, "Correcting the destination requires fresh consent");
      await contact.fill("81 90-1234-5678");
      assert.equal(await consent.isChecked(), false, "Editing back must not restore consent");
    }
    await contact.fill(phone);
    assert.equal(await consent.isChecked(), false);
    if (optIn) await consent.check();
    await patient.getByRole("button", { name: "Konfirmasi reservasi" }).click();
    await patient.getByRole("heading", { name: "Reservasi tercatat." }).waitFor();
    const href = await patient.getByRole("link", { name: /Kelola Reservasi Anda/ }).getAttribute("href");
    assert.ok(href);
    const booking = await prisma.booking.findFirstOrThrow({ where: { userId: practitioner.id, patientName: name } });
    assert.equal(booking.whatsappReminderOptIn, optIn);
    return { booking, portal: new URL(href, url).href };
  }
  await openBookingForm();
  assert.equal(await consent.count(), 0);
  await staff.goto(url + "/login");
  await staff.getByLabel("Email", { exact: true }).fill(practitioner.email);
  await staff.getByLabel("Kata sandi", { exact: true }).fill(password);
  await staff.getByRole("button", { name: "Masuk", exact: true }).click();
  await staff.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  await staff.goto(url + "/admin/settings");
  const enable = staff.getByRole("checkbox", { name: "Pengingat WhatsApp 24 jam sebelum janji" });
  assert.equal(await enable.isChecked(), false);
  await enable.check();
  await staff.getByRole("button", { name: "Simpan Pengaturan WhatsApp" }).click();
  await staff.getByText("Pengaturan berhasil disimpan!", { exact: true }).waitFor();
  const active = await book("Pasien Contoh", true, "+12025550123");
  const declined = await book("Tanpa Pengingat", false);
  const cancelled = await book("Reservasi Batal", true);
  const withdrawn = await book("Persetujuan Ditarik", true);

  // These are synthetic receipts. Checkout and the real WhatsApp network are never involved.
  for (const { booking } of [active, declined, cancelled, withdrawn]) {
    await prisma.booking.update({ where: { id: booking.id }, data: { paymentStatus: "PARTIAL",
      receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt: new Date() } } } });
    await staff.goto(url + "/admin/bookings");
    await staff.getByRole("button", { name: "Aksi reservasi " + booking.patientName }).click();
    await staff.getByRole("button", { name: "Konfirmasi", exact: true }).click();
    await staff.getByRole("button", { name: "Konfirmasi", exact: true }).waitFor({ state: "hidden" });
    assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status, "CONFIRMED");
  }
  const reminder = () => prisma.booking.findUniqueOrThrow({
    where: { id: active.booking.id }, select: { startTime: true, whatsappReminder: true },
  });
  const initial = await reminder();
  assert.equal(initial.whatsappReminder?.status, "SCHEDULED");
  assert.equal(initial.whatsappReminder.scheduledFor.getTime(), subHours(active.booking.startTime, 24).getTime());
  const dialog = staff.getByRole("dialog", { name: "Detail reservasi" });
  const detail = staff.getByRole("button", { name: "Detail reservasi Pasien Contoh" });
  await detail.press("Enter");
  await dialog.getByText("Terjadwal", { exact: true }).waitFor();
  await staff.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await patient.goto(active.portal);
  await patient.getByRole("button", { name: "Jadwalkan ulang" }).click();
  await patient.getByLabel("Tanggal baru").fill(format(nextDay, "yyyy-MM-dd"));
  await patient.getByRole("button", { name: "09:30" }).click();
  await patient.getByRole("button", { name: "Simpan jadwal baru" }).click();
  await patient.getByText("Jadwal berhasil diubah.", { exact: true }).waitFor();
  const moved = await reminder();
  assert.equal(format(moved.startTime, "yyyy-MM-dd HH:mm"), format(nextDay, "yyyy-MM-dd") + " 09:30");
  assert.equal(moved.whatsappReminder?.scheduledFor.getTime(), subHours(moved.startTime, 24).getTime());
  assert.ok(moved.startTime > active.booking.startTime);
  await patient.goto(cancelled.portal);
  await patient.getByRole("button", { name: "Batalkan reservasi", exact: true }).click();
  await patient.getByRole("button", { name: "Ya, batalkan reservasi" }).click();
  await patient.getByText("Reservasi berhasil dibatalkan.", { exact: true }).waitFor();
  await patient.goto(withdrawn.portal);
  await patient.getByRole("button", { name: "Matikan pengingat" }).click();
  await patient.getByRole("status").filter({ hasText: /pengingat WhatsApp .* sudah dimatikan/i }).waitFor();
  const optedOut = await prisma.booking.findUniqueOrThrow({
    where: { id: withdrawn.booking.id }, include: { whatsappReminder: true },
  });
  assert.equal(optedOut.whatsappReminderOptIn, false);
  assert.equal(optedOut.whatsappReminder?.status, "CANCELLED");
  const cancelledBooking = await prisma.booking.findUniqueOrThrow({
    where: { id: cancelled.booking.id }, include: { whatsappReminder: true },
  });
  assert.equal(cancelledBooking.whatsappReminder?.status, "CANCELLED");
  const withoutConsent = await prisma.booking.findUniqueOrThrow({
    where: { id: declined.booking.id }, include: { whatsappReminder: true },
  });
  assert.equal(withoutConsent.whatsappReminder, null);
  assert.equal(await dispatchNextBookingReminder(withdrawn.booking.id), false);
  assert.equal(await dispatchNextBookingReminder(cancelled.booking.id), false);
  assert.equal(await dispatchNextBookingReminder(declined.booking.id), false);
  assert.equal(await dispatchNextBookingReminder(active.booking.id), false);
  assert.equal(requests.length, 0);

  // Advance the synthetic dispatch deadline instead of waiting 24 hours.
  const due = new Date(Date.now() - 1000);
  await prisma.booking.update({ where: { id: active.booking.id }, data: {
    whatsappReminder: { update: { scheduledFor: due, nextAttemptAt: due } },
  } });
  await dispatchNextBookingReminder(active.booking.id);
  await dispatchNextBookingReminder(active.booking.id);
  assert.equal((await reminder()).whatsappReminder?.status, "SENT");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].to, "12025550123");
  assert.match(requests[0].text, /09[:.]30/);
  await staff.goto(url + "/admin/bookings");
  await detail.press("Enter");
  await dialog.waitFor();
  const summary = (await dialog.innerText()).replace(/\s/g, "");
  assert.match(summary, /09:30/);
  assert.match(summary, /SisapembayaranRp175\.000/);
  assert.match(summary, /Terkirim/);
  assert.ok(await staff.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await capture(staff, "booking-reminder-phone.png");
  await staff.setViewportSize({ width: 1440, height: 960 });
  await capture(staff, "booking-reminder-desktop.png");
  await staff.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  // Keep a past acknowledgement distinct from the new appointment's reminder.
  await prisma.booking.update({ where: { id: active.booking.id }, data: {
    startTime: addMinutes(moved.startTime, 30), endTime: addMinutes(moved.startTime, 60),
  } });
  await staff.reload();
  await detail.click();
  await dialog.getByText("Terjadwal", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Pengingat sudah terkirim untuk jadwal sebelumnya .*09[.:]30/);

  // Replay a pre-upgrade booking through the real worker and loopback MultiWA.
  const { dispatchNextBookingLifecycle } = await import("../src/lib/booking-lifecycle-queue");
  const legacy = declined.booking;
  await prisma.booking.update({ where: { id: legacy.id }, data: { patientPhone: "447700900123" } });
  async function drain(bookingId: string) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!await dispatchNextBookingLifecycle(undefined, bookingId)) return;
    }
    assert.fail("Lifecycle queue did not drain");
  }
  await Promise.all([drain(legacy.id), drain(legacy.id)]);
  const held = await prisma.whatsAppFollowUp.findMany({ where: { bookingId: legacy.id, reviewedAt: null } });
  assert.deepEqual(held.map(issue => [issue.kind, issue.reason]), [["confirmed", "invalid_phone"]]);
  assert.equal(requests.length, 1, "No gateway request for the ambiguous number");
  await drain(active.booking.id);
  assert.deepEqual(requests.map(request => request.to), ["12025550123", "12025550123"]);
  assert.ok(requests[1].text.includes("/booking/manage/" + active.booking.managementToken));
  assert.ok(requests.every(request => !request.text.includes(legacy.managementToken)));
});
