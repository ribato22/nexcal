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

test("today keeps handoffs inside the clinic, opens the selected visit and refreshes on reconnect", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { name: "Klinik Melati", slug: randomUUID(), multiwaApiKey: randomUUID() } });
  const other = await prisma.organization.create({ data: { name: "Klinik lain", slug: randomUUID() } });
  t.after(async () => {
    const organizationId = { in: [clinic.id, other.id] };
    try {
      await prisma.booking.deleteMany({ where: { user: { organizationId } } });
      await prisma.user.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const member = (name: string, role: "OWNER" | "RECEPTIONIST" | "STAFF", organization = clinic) =>
    prisma.user.create({ data: { name, role, organizationId: organization.id, clinicName: organization.name,
      email: randomUUID().slice(0, 8) + "@example.invalid", hashedPassword,
      serviceTypes: role === "STAFF" ? { create: { name: "Konsultasi", duration: 30 } } : undefined,
    }, include: { serviceTypes: true } });
  const owner = await member("Ayu Melati", "OWNER");
  const desk = await member("Rani Putri", "RECEPTIONIST");
  const doctor = await member("dr. Intan", "STAFF");
  const colleague = await member("dr. Budi", "STAFF");
  const outsider = await member("dr. Luar", "STAFF", other);
  async function visit(provider: typeof doctor, patientName: string, startTime: Date, reminder = false) {
    const scheduledFor = subDays(startTime, 1);
    return prisma.booking.create({ data: {
      userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, status: "CONFIRMED",
      startTime, endTime: addMinutes(startTime, 30), date: toDatabaseDate(startTime),
      patientName, patientPhone: "080000000000", patientNotes: "Catatan privat simulasi",
      whatsappReminder: reminder ? { create: { scheduledFor, nextAttemptAt: scheduledFor,
        status: "FAILED", failureReason: "restore_review" } } : undefined,
    } });
  }
  const foreign = await visit(outsider, "Pasien klinik lain", startOfDay(new Date()), true);
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
    NEXCAL_REMINDER_DELIVERY_DISABLED: "true", NEXCAL_MIDTRANS_RECONCILIATION_DISABLED: "true",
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
  const api = url + "/api/admin/today";
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  async function capture(page: Page, name: string) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await page.screenshot({ path: join(evidence, name + ".png"), fullPage: true,
      animations: "disabled", style: "nextjs-portal { display: none }" });
  }
  async function login(user: typeof owner, phone = false) {
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
    await ignoreDevReloads(page);
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(user.email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(user.role === "RECEPTIONIST" ? "**/admin/bookings" : "**/admin/dashboard");
    return page;
  }
  const heading = (page: Page) => page.getByRole("heading", { level: 1, name: "Hari ini", exact: true });
  const nav = (page: Page) => page.getByRole("navigation", { name: "Navigasi admin" })
    .getByRole("link", { name: "Hari ini", exact: true });
  const task = (page: Page) => page.getByRole("link", { name: /Periksa pengingat WhatsApp/ });
  const appointment = (page: Page, patient: string) =>
    page.locator('main a[href^="/admin/bookings?visit="]').filter({ hasText: patient });

  const staff = await login(doctor);
  assert.equal(await nav(staff).count(), 0);
  assert.equal((await staff.request.get(api)).status(), 403);
  await staff.goto(url + "/admin/today");
  await staff.waitForURL("**/admin/bookings");
  await staff.close();

  const desktop = await login(owner);
  await nav(desktop).click();
  await heading(desktop).waitFor();
  await desktop.getByText("Belum ada reservasi hari ini.", { exact: true }).waitFor();
  await desktop.getByText("Tidak ada tindak lanjut untuk hari ini.", { exact: true }).waitFor();
  const empty = await (await desktop.request.get(api)).json();
  assert.deepEqual([empty.visits, empty.messages, empty.openings], [[], [], []]);

  // Keep both a past and a later visit on the clinic day. If the test can cross midnight,
  // repeat the same schedule tomorrow so either day's refresh has exactly two appointments.
  const now = new Date();
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const days = addMinutes(now, 5) >= tomorrow ? [today, tomorrow] : [today];
  const hour = Math.min(22, Math.max(1, now.getHours()));
  const reminders = [];
  for (const day of days) {
    await visit(colleague, "Sinta Pratiwi", setHours(day, hour - 1));
    reminders.push(await visit(doctor, "Nadia Putri", setHours(day, hour + 1), true));
  }
  await desktop.reload();
  const mobile = await login(desk, true);
  await mobile.getByRole("button", { name: "Buka navigasi" }).click();
  await nav(mobile).click();
  await mobile.getByRole("dialog", { name: "Menu admin" }).waitFor({ state: "hidden" });
  for (const page of [desktop, mobile]) {
    const screen = page === desktop ? "desktop" : "phone";
    await heading(page).waitFor();
    await page.getByRole("heading", { name: "Jadwal hari ini" }).waitFor();
    await page.getByRole("heading", { name: "Tindak lanjut" }).waitFor();
    await appointment(page, "Sinta Pratiwi").waitFor();
    await appointment(page, "Nadia Putri").waitFor();
    assert.match(await task(page).getAttribute("href") ?? "", /^\/admin\/notifications\?case=([\da-f-]+)#case-\1$/);
    assert.ok((await task(page).innerText()).includes(doctor.name));
    const response = await page.request.get(api);
    assert.equal(response.status(), 200);
    assert.match(response.headers()["cache-control"], /no-store/);
    const data = await response.json();
    assert.deepEqual([data.visits.length, data.messages.length, data.openings.length], [2, 1, 0]);
    const payload = await response.text();
    assert.doesNotMatch(payload, /"(?:patientPhone|patientNotes|managementToken|paymentUrl|multiwaApiKey)":/i);
    const content = payload + (await page.getByRole("main").innerText());
    for (const secret of [foreign.id, foreign.patientName, foreign.patientPhone, foreign.patientNotes!,
      clinic.multiwaApiKey!, ...reminders.map(r => r.managementToken)]) {
      assert.ok(!content.includes(secret), "The desk leaked private or unrelated data");
    }
    await capture(page, "today-" + screen);
    await page.getByRole("button", { name: "Serah terima", exact: true }).click();
    const handoff = page.getByRole("dialog", { name: "Serah terima" });
    await handoff.getByRole("link", { name: "Riwayat notifikasi" }).waitFor();
    await capture(page, "today-handoff-" + screen);
    await handoff.getByRole("button", { name: "Tutup", exact: true }).click();
    await handoff.waitFor({ state: "hidden" });
  }

  const filter = desktop.getByLabel("Filter praktisi");
  await filter.selectOption({ label: doctor.name });
  await appointment(desktop, "Sinta Pratiwi").waitFor({ state: "hidden" });
  await appointment(desktop, "Nadia Putri").waitFor();
  await task(desktop).click();
  const target = desktop.locator("article.wa-item:target");
  await target.getByRole("heading", { name: "Nadia Putri" }).waitFor();
  assert.ok((await target.innerText()).includes(doctor.name));
  const link = appointment(mobile, "Nadia Putri");
  assert.ok(reminders.map(r => "/admin/bookings?visit=" + r.id).includes(await link.getAttribute("href") ?? ""));
  await link.click();
  const detail = mobile.getByRole("dialog", { name: "Detail reservasi" });
  await detail.getByRole("heading", { name: "Nadia Putri", exact: true }).waitFor();
  await mobile.goBack();
  await heading(mobile).waitFor();
  await task(mobile).waitFor();
  await mobile.context().setOffline(true);
  for (const reminder of reminders) {
    const result = await prisma.whatsAppFollowUp.updateMany({
      where: { bookingId: reminder.id, kind: "reminder", reviewedAt: null },
      data: { actorId: owner.id, actorName: owner.name, reviewedAt: new Date(), reviewedVisitAt: reminder.startTime,
        reviewedPractitioner: doctor.name, outcome: "verified" },
    });
    assert.equal(result.count, 1);
  }
  await Promise.all([
    mobile.waitForResponse(response => response.url().startsWith(api) && response.status() === 200),
    mobile.context().setOffline(false),
  ]);
  await mobile.getByText("Tidak ada tindak lanjut untuk hari ini.", { exact: true }).waitFor();
  assert.equal(await task(mobile).count(), 0);
  await appointment(mobile, "Nadia Putri").waitFor();

  // A deposit needs an owner's check. The agenda never collects money on behalf of the desk.
  const held = await visit(colleague, "Reza Firdaus", addMinutes(setHours(startOfDay(new Date()), hour), 30));
  await prisma.booking.update({ where: { id: held.id }, data: {
    status: "PENDING", totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS",
    paymentDueAt: addMinutes(new Date(), 15),
  } });
  await mobile.reload();
  const deposit = mobile.getByRole("link", { name: /Periksa status DP/ });
  assert.ok((await deposit.innerText()).includes("Minta pemilik"));
  await mobile.emulateMedia({ colorScheme: "dark" });
  await mobile.setViewportSize({ width: 320, height: 720 });
  await capture(mobile, "today-narrow-dark");
  await deposit.click();
  await detail.getByRole("heading", { name: "Reza Firdaus" }).waitFor();
  assert.equal(await detail.getByRole("button", { name: /Cek status Midtrans|Lunasi/ }).count(), 0);
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: held.id } }), 0);
});
