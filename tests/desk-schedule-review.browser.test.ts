import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium, type Locator, type Page } from "playwright-core";

test("two receptionists must review intervening moves before saving their choice", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const { readProviderSlots } = await import("../src/lib/provider-slots");
  const { toDatabaseDate } = await import("../src/lib/booking-date");
  const { patientBookingPermissions } = await import("../src/lib/patient-booking-policy");
  const { getBookingByToken } = await import("../src/actions/booking-manage");

  const clinic = await prisma.organization.create({ data: { name: "Klinik Simulasi Meja", slug: randomUUID() } });
  t.after(async () => {
    try {
      const where = { user: { organizationId: clinic.id } };
      await prisma.paymentReceipt.deleteMany({ where: { booking: where } });
      await prisma.booking.deleteMany({ where });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const account = { organizationId: clinic.id, hashedPassword };
  const desks = await Promise.all(["Rina Simulasi", "Dita Simulasi"].map(name => prisma.user.create({
    data: { ...account, name, email: randomUUID() + "@example.invalid", role: "RECEPTIONIST" },
  })));
  const days = [3, 4].map(offset => addDays(startOfDay(new Date()), offset));
  const provider = await prisma.user.create({ data: {
    ...account, name: "Dr. Putri Simulasi", email: randomUUID() + "@example.invalid", role: "STAFF",
    dateOverrides: { create: days.map(day => ({ date: toDatabaseDate(day), isBlocked: false, startTime: "09:00", endTime: "14:00" })) },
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
  const pages = [];
  for (const { email } of desks) {
    const page = await browser.newPage({ locale: "id-ID", timezoneId: "Asia/Jakarta" });
    page.setDefaultTimeout(30_000);
    await page.goto(origin + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL("**/admin/bookings");
    const session = await (await page.request.get(origin + "/api/auth/session")).json();
    assert.deepEqual([session.user.email, session.user.role], [email, "RECEPTIONIST"]);
    pages.push(page);
  }
  const [rina, dita] = pages;
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  for (const [i, day] of days.entries()) {
    const moves = i === 0 ? [11] : [11, 9];
    await t.test("09:00 → " + moves.map(hour => format(setHours(day, hour), "HH:mm")).join(" → "), async () => {
      const visitName = i === 0 ? "Ayu Simulasi" : "Bima Simulasi";
      const date = toDatabaseDate(day);
      const start = setHours(day, 9);
      const visit = await prisma.booking.create({ data: {
        userId: provider.id, serviceTypeId: service.id, patientName: visitName, patientPhone: "000000", status: "CONFIRMED",
        date, startTime: start, endTime: addMinutes(start, 30), paymentStatus: "PAID", totalPrice: 350000, dpAmount: 175000,
        receipts: { create: [
          { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
          { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
        ] },
      }, select: { id: true, managementToken: true } });
      const state = () => prisma.booking.findUniqueOrThrow({ where: { id: visit.id }, select: {
        id: true, date: true, userId: true, serviceTypeId: true, startTime: true, endTime: true, status: true,
        rescheduleCount: true, deskRescheduleCount: true, totalPrice: true, paymentStatus: true, receipts: { orderBy: { id: "asc" } },
      } });
      const original = await state();
      assert.deepEqual(original.receipts.map(r => [r.source, r.cashierMethod, r.amount]).sort(),
        [["MANUAL", "CASH", 175000], ["MIDTRANS", null, 175000]]);
      assert.equal(original.receipts.reduce((sum, r) => sum + r.amount, 0), 350000);
      async function checkVisit(hour: number, revision: number) {
        const scheduled = setHours(day, hour);
        assert.deepEqual(await state(), { ...original, startTime: scheduled, endTime: addMinutes(scheduled, 30),
          status: "CONFIRMED", paymentStatus: "PAID", rescheduleCount: revision, deskRescheduleCount: revision });
        const portal = await getBookingByToken(visit.managementToken);
        assert.ok(portal);
        assert.equal(portal.rescheduleCount, 0, "the patient has not used their own change");
        assert.equal(patientBookingPermissions(portal).canReschedule, true);
        const slots = await readProviderSlots(day, service, [], prisma);
        for (const h of [9, 11, 13]) {
          const time = format(setHours(day, h), "HH:mm");
          assert.equal(slots.find(slot => slot.startTime === time)?.available, h !== hour, "availability at " + time);
        }
        const active = await prisma.booking.findMany({ where: { userId: provider.id, date, status: { in: ["CONFIRMED", "PENDING"] } },
          select: { id: true, startTime: true } });
        assert.deepEqual(active, [{ id: visit.id, startTime: scheduled }]);
      }
      async function openDetail(page: Page) {
        await page.getByRole("button", { name: "Detail reservasi " + visitName, exact: true }).click();
        return page.getByRole("dialog", { name: "Detail reservasi" });
      }
      async function choose(dialog: Locator, time: string) {
        await dialog.getByLabel("Tanggal baru").fill(format(day, "yyyy-MM-dd"));
        const times = dialog.getByLabel("Jam baru");
        await times.locator('option[value="' + time + '"]').waitFor({ state: "attached" });
        await times.selectOption(time);
      }

      await checkVisit(9, 0);
      const list = origin + "/admin/bookings?search=" + encodeURIComponent(visitName);
      await Promise.all([rina.goto(list), dita.goto(list)]);
      const old = await openDetail(rina);
      await old.getByText("09:00 – 09:30 Asia/Jakarta", { exact: true }).waitFor();
      await choose(old, "13:00");
      for (const [index, hour] of moves.entries()) {
        const dialog = await openDetail(dita);
        const hourLabel = format(setHours(day, hour), "HH:mm");
        await choose(dialog, hourLabel);
        await dialog.getByRole("button", { name: "Simpan jadwal", exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await dita.getByRole("row").filter({ hasText: visitName }).getByText(hourLabel + " –", { exact: false }).waitFor();
        await checkVisit(hour, index + 1);
      }

      const currentHour = moves[moves.length - 1];
      const currentTime = format(setHours(day, currentHour), "HH:mm");
      assert.equal(await old.getByLabel("Jam baru").inputValue(), "13:00");
      await Promise.all([
        rina.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/admin/bookings"),
        old.getByRole("button", { name: "Simpan jadwal", exact: true }).click(),
      ]);
      await checkVisit(currentHour, moves.length);
      const notice = old.getByRole("alert").filter({ hasText: /Jadwal reservasi berubah/i });
      const review = old.getByRole("button", { name: "Tinjau jadwal terbaru", exact: true });
      await review.waitFor();
      assert.ok((await notice.innerText()).includes(currentTime), "show the actual latest hour in the review");
      assert.equal(await old.getByRole("button", { name: "Simpan jadwal", exact: true }).count(), 0);
      if (evidence) {
        await review.scrollIntoViewIfNeeded();
        await rina.screenshot({ path: join(evidence, "desk-schedule-review-" + currentHour + ".png"),
          animations: "disabled", style: "nextjs-portal { display:none }" });
      }
      await review.click();
      assert.equal(await old.getByLabel("Tanggal baru").inputValue(), "");
      assert.equal(await old.getByLabel("Jam baru").inputValue(), "");
      const save = old.getByRole("button", { name: "Simpan jadwal", exact: true });
      assert.equal(await save.isDisabled(), true);
      await checkVisit(currentHour, moves.length);
      await choose(old, "13:00");
      await save.click();
      await old.waitFor({ state: "hidden" });
      await checkVisit(13, moves.length + 1);
    });
  }
});
