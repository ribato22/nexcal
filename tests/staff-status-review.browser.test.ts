import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay, subHours } from "date-fns";
import { chromium, type Page } from "playwright-core";

const actions = [
  { status: "CANCELLED", action: "Batalkan", badge: "Dibatalkan" },
  { status: "NO_SHOW", action: "Tidak Hadir", badge: "Tidak Hadir" },
  { status: "COMPLETED", action: "Tandai Selesai", badge: "Selesai" },
] as const;

test("a practitioner must review a receptionist's schedule change before updating status", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const { readProviderSlots } = await import("../src/lib/provider-slots");
  const { toDatabaseDate } = await import("../src/lib/booking-date");
  const clinic = await prisma.organization.create({ data: {
    name: "Klinik Simulasi Status", slug: randomUUID(), whatsappRemindersEnabled: true,
    multiwaUrl: "http://127.0.0.1:1", multiwaApiKey: "test", multiwaSessionId: "test",
  } });
  t.after(async () => {
    try {
      const where = { user: { organizationId: clinic.id } };
      await prisma.paymentReceipt.deleteMany({ where: { booking: where } });
      await prisma.booking.deleteMany({ where });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const days = Array.from({ length: actions.length * 2 }, (_, i) => addDays(startOfDay(new Date()), 3 + i));
  const password = randomUUID();
  const account = { organizationId: clinic.id, hashedPassword: await hash(password, 4) };
  const deskAccount = await prisma.user.create({ data: {
    ...account, name: "Nia Simulasi", email: randomUUID() + "@example.invalid", role: "RECEPTIONIST",
  } });
  const provider = await prisma.user.create({ data: {
    ...account, name: "Dr. Sari Simulasi", email: randomUUID() + "@example.invalid", role: "STAFF",
    dateOverrides: { create: days.map(day => ({ date: toDatabaseDate(day), isBlocked: false, startTime: "09:00", endTime: "12:00" })) },
    serviceTypes: { create: { name: "Konsultasi Simulasi", duration: 30, bufferTime: 0, price: 350000 } },
  }, include: { serviceTypes: true } });
  const service = provider.serviceTypes[0];

  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Next.js did not start")), 90_000);
    server.once("message", msg => { clearTimeout(timer); resolve((msg as { url: string }).url); });
    server.once("exit", code => { clearTimeout(timer); reject(Error("Next.js exited: " + code)); });
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const locale = { locale: "id-ID", timezoneId: "Asia/Jakarta" };
  const practitioner = await browser.newPage(locale);
  const desk = await browser.newPage(locale);
  async function login(page: Page, email: string, landing: string) {
    page.setDefaultTimeout(30_000);
    await page.goto(origin + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL("**/admin/" + landing);
  }
  await login(desk, deskAccount.email, "bookings");
  await login(practitioner, provider.email, "dashboard");
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  for (const returnsToNine of [false, true]) {
    for (const [i, { status, action, badge }] of actions.entries()) {
      await t.test(status + (returnsToNine ? " after 09:00 → 11:00 → 09:00" : " after 09:00 → 11:00"), async () => {
        const index = (returnsToNine ? actions.length : 0) + i;
        const day = days[index];
        const visitName = "Pasien Simulasi " + (index + 1);
        const date = toDatabaseDate(day);
        const initialTime = setHours(day, 9);
        const visit = await prisma.booking.create({ data: {
          userId: provider.id, serviceTypeId: service.id, status: "CONFIRMED", date, patientName: visitName, patientPhone: "000000",
          startTime: initialTime, endTime: addMinutes(initialTime, 30), whatsappReminderOptIn: true,
          paymentStatus: "PAID", totalPrice: 350000, dpAmount: 175000, receipts: { create: [
            { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
            { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
          ] },
        }, select: { id: true } });
        const state = () => prisma.booking.findUniqueOrThrow({ where: { id: visit.id }, select: {
          id: true, userId: true, serviceTypeId: true, date: true, startTime: true, endTime: true,
          status: true, cancelReason: true, rescheduleCount: true, deskRescheduleCount: true, whatsappReminder: true,
          paymentStatus: true, totalPrice: true, dpAmount: true, receipts: { orderBy: { id: "asc" } },
        } });
        async function checkSlots(hour?: number) {
          const times = await readProviderSlots(day, service, [], prisma);
          for (const h of [9, 11]) {
            const slot = times.find(slot => slot.startTime === format(setHours(day, h), "HH:mm"));
            assert.equal(slot?.available, h !== hour, "slot availability at " + h);
          }
          const active = await prisma.booking.findMany({ where: {
            userId: provider.id, date, status: { in: ["PENDING", "CONFIRMED"] },
          }, select: { id: true, startTime: true } });
          assert.deepEqual(active, hour ? [{ id: visit.id, startTime: setHours(day, hour) }] : []);
        }
        const before = await state();
        assert.deepEqual(before.receipts.map(r => [r.source, r.amount]).sort(), [["MANUAL", 175000], ["MIDTRANS", 175000]]);
        assert.equal(before.receipts.reduce((sum, receipt) => sum + receipt.amount, 0), 350000);
        // This isolated list contains a newly inserted visit and no open detail dialog.
        // Without pending delivery jobs the practitioner tab does not poll while reception works.
        assert.equal(await prisma.bookingLifecycleJob.count({ where: { bookingId: visit.id, state: "pending" } }), 0);
        await checkSlots(9);
        const list = origin + "/admin/bookings?search=" + encodeURIComponent(visitName);
        await Promise.all([practitioner.goto(list), desk.goto(list)]);
        const row = practitioner.getByRole("row").filter({ hasText: visitName });
        await row.getByText("09:00 – 09:30 Asia/Jakarta", { exact: true }).waitFor();
        await row.getByRole("button", { name: "Aksi reservasi " + visitName }).click();
        const choose = row.getByRole("button", { name: action, exact: true });
        const reason = row.getByLabel("Alasan pembatalan");
        if (status === "CANCELLED") {
          await choose.click();
          await reason.fill("Catatan untuk jadwal lama");
        }
        async function move(hour: number) {
          await desk.getByRole("button", { name: "Detail reservasi " + visitName, exact: true }).click();
          const dialog = desk.getByRole("dialog", { name: "Detail reservasi" });
          await dialog.getByLabel("Tanggal baru").fill(format(day, "yyyy-MM-dd"));
          const time = format(setHours(day, hour), "HH:mm");
          const times = dialog.getByLabel("Jam baru");
          await times.locator('option[value="' + time + '"]').waitFor({ state: "attached" });
          await times.selectOption(time);
          await dialog.getByRole("button", { name: "Simpan jadwal", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
          await desk.getByRole("row").filter({ hasText: visitName }).getByText(time + " –", { exact: false }).waitFor();
          await checkSlots(hour);
        }
        await move(11);
        if (returnsToNine) await move(9);
        const currentHour = returnsToNine ? 9 : 11;
        const moved = await state();
        const revision = returnsToNine ? 2 : 1;
        assert.deepEqual([moved.status, moved.rescheduleCount, moved.deskRescheduleCount], ["CONFIRMED", revision, revision]);
        assert.equal(moved.paymentStatus, "PAID");
        assert.deepEqual(moved.receipts, before.receipts);
        assert.equal(moved.whatsappReminder?.status, "SCHEDULED");
        assert.deepEqual(moved.whatsappReminder.scheduledFor, subHours(setHours(day, currentHour), 24));

        await row.getByText("09:00 – 09:30 Asia/Jakarta", { exact: true }).waitFor();
        await Promise.all([
          practitioner.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/admin/bookings"),
          choose.click(),
        ]);
        assert.deepEqual(await state(), moved, "the stale action must not change this booking, reminder or either receipt");
        await checkSlots(currentHour);
        const review = row.getByRole("button", { name: "Tinjau jadwal terbaru" });
        await review.waitFor();
        const latest = format(setHours(day, currentHour), "HH:mm");
        await row.getByRole("alert").filter({ hasText: /Jadwal reservasi berubah/i }).waitFor();
        const reviewCell = row.getByRole("cell").filter({ hasText: "Tinjau jadwal terbaru" });
        assert.ok((await reviewCell.innerText()).includes(latest), "the review prompt shows the current hour");
        assert.equal(await choose.isVisible(), false);
        if (evidence && status === "CANCELLED") {
          await review.scrollIntoViewIfNeeded();
          await practitioner.screenshot({ path: join(evidence, returnsToNine ? "status-review-back-at-09.png" : "status-review-at-11.png"),
            animations: "disabled", style: "nextjs-portal { display:none }" });
        }
        await review.click();
        assert.deepEqual(await state(), moved, "review alone must never replay the old action");
        await choose.click();
        if (status === "CANCELLED") {
          assert.equal(await reason.inputValue(), "");
          await reason.fill("Dikonfirmasi setelah meninjau jadwal");
          await choose.click();
        }
        await row.getByRole("cell").nth(2).getByText(badge, { exact: true }).waitFor();
        const final = await state();
        assert.equal(final.status, status);
        assert.equal(final.cancelReason, status === "CANCELLED" ? "Dikonfirmasi setelah meninjau jadwal" : null);
        assert.deepEqual([final.id, final.startTime, final.rescheduleCount, final.deskRescheduleCount],
          [visit.id, moved.startTime, revision, revision]);
        assert.equal(final.paymentStatus, "PAID");
        assert.deepEqual(final.receipts, before.receipts);
        await checkSlots();
      });
    }
  }
});
