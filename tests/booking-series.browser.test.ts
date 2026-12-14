import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { addDays, addMinutes, addWeeks, format } from "date-fns";
import { id } from "date-fns/locale";
import { chromium } from "playwright-core";
import { createReturnVisitClinic } from "../scripts/seed-return-visit-clinic.cjs";
import { toDatabaseDate } from "../src/lib/booking-date";

test("receptionists see weekly conflicts and confirm only the dates agreed with the patient", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  t.after(() => prisma.$disconnect());
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", AUTH_SECRET: randomUUID(), NEXT_TELEMETRY_DISABLED: "1",
    MIDTRANS_SERVER_KEY: "", NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
    NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(60_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  for (const [screen, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
    await t.test(screen, async t => {
      const { email, password, organizationId } = await createReturnVisitClinic(prisma, { requireEmpty: false });
      const members = { organizationId };
      const bookings = { user: members };
      t.after(async () => {
        await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
        await prisma.booking.deleteMany({ where: bookings });
        await prisma.user.deleteMany({ where: members });
        await prisma.organization.delete({ where: { id: organizationId } });
      });
      const patientName = "Ayu Simulasi";
      const source = await prisma.booking.findFirstOrThrow({ where: { ...bookings, patientName } });
      const scope = { userId: source.userId, serviceTypeId: source.serviceTypeId };
      await prisma.schedule.create({ data: {
        userId: source.userId, dayOfWeek: source.startTime.getDay(), startTime: "10:00", endTime: "12:00",
      } });
      const dates = [1, 2, 3, 4].map(n => addWeeks(source.startTime, n));
      const occupy = (startTime: Date) => prisma.booking.create({ data: {
        ...scope, startTime, endTime: addMinutes(startTime, 30), date: toDatabaseDate(startTime), totalPrice: 350000,
        patientName: "Pasien lain", patientPhone: "0000000001", status: "CONFIRMED",
      } });
      await occupy(dates[1]);
      const context = await browser.newContext({ viewport, locale: "id-ID", timezoneId: "America/Los_Angeles", reducedMotion: "reduce",
        isMobile: screen === "phone", hasTouch: screen === "phone", serviceWorkers: "block" });
      t.after(() => context.close());
      await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(url + "/admin/bookings");
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Kata sandi", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Masuk", exact: true }).click();
      await page.waitForURL(url + "/admin/bookings");
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await page.getByRole("link", { name: "Pesan kunjungan berikutnya" }).waitFor();
      await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
      const dialog = page.getByRole("dialog", { name: "Kunjungan berulang" });
      assert.equal(await dialog.getByLabel("Tanggal pertama").inputValue(), format(dates[0], "yyyy-MM-dd"));
      const check = dialog.getByRole("button", { name: "Periksa jadwal", exact: true });
      await check.click();
      const rows = dialog.getByRole("group", { name: "Pilih tanggal" }).getByRole("checkbox");
      await rows.nth(3).waitFor();
      assert.ok(await rows.nth(1).isDisabled());
      assert.ok(!await rows.nth(1).isChecked());
      assert.match((await dialog.innerText()).replace(/\s/g, ""), /Rp350.000/);
      assert.doesNotMatch(await dialog.innerText(), /Pasien lain/);
      const consent = dialog.getByRole("checkbox", { name: /Pasien menyetujui/ });
      const save = dialog.getByRole("button", { name: "Simpan 2 kunjungan" });
      await consent.check();
      await rows.nth(2).uncheck();
      assert.ok(!(await consent.isChecked()));
      assert.ok(await save.isDisabled());
      await consent.check();
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
      await save.scrollIntoViewIfNeeded();
      if (evidence) await page.screenshot({ path: join(evidence, `kunjungan-berulang-${screen}.png`),
        animations: "disabled", style: "nextjs-portal {display:none}" });
      await occupy(dates[3]);
      await save.click();
      await dialog.getByRole("alert").waitFor();
      assert.equal(await prisma.booking.count({ where: { seriesSourceId: source.id } }), 0);
      await check.click();
      await rows.nth(3).waitFor();
      assert.ok(await rows.nth(3).isDisabled());
      assert.ok(!(await consent.isChecked()));
      await consent.check();
      await save.click();
      await page.getByText("2 kunjungan baru untuk Ayu Simulasi tersimpan.", { exact: true }).waitFor();
      // Wait for the refreshed table before changing the visits or navigating away.
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).nth(2).waitFor();
      const created = await prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { startTime: "asc" }, include: { receipts: true } });
      assert.deepEqual(created.map(b => b.startTime), [dates[0], dates[2]]);
      for (const row of created) {
        assert.deepEqual([row.userId, row.serviceTypeId, row.paymentStatus, row.receipts.length],
          [source.userId, source.serviceTypeId, "UNPAID", 0]);
      }
      const moved = addMinutes(addDays(dates[0], 1), 60);
      await prisma.booking.update({ where: { id: created[0].id }, data: {
        startTime: moved, endTime: addMinutes(moved, 30), date: toDatabaseDate(moved),
        paymentStatus: "PAID", receipts: { create: { source: "MANUAL", cashierMethod: "CASH", amount: 350000, receivedAt: new Date() } },
      } });
      await prisma.booking.update({ where: { id: created[1].id }, data: { status: "CANCELLED" } });
      const seriesSnapshot = () => prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { id: "asc" }, include: { receipts: true } });
      const beforeReview = await seriesSnapshot();
      // Neither child is on the filtered page. Their details must still be reachable.
      await page.goto(url + "/admin/bookings?status=COMPLETED");
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
      await check.click();
      await dialog.getByRole("group", { name: "Pilih tanggal" }).waitFor();
      const text = await dialog.innerText();
      assert.match(text, /Dipindah/);
      assert.match(text, /Jadwal baru/);
      assert.ok(text.includes(format(moved, "d MMM yyyy, HH:mm", { locale: id })));
      assert.match(text, /Lunas/);
      assert.match(text, /Dibatalkan/);
      assert.doesNotMatch(text, /Pasien lain|Sudah dijadwalkan/);
      assert.equal(await dialog.getByRole("button", { name: /Simpan/ }).count(), 0);
      const details = dialog.getByRole("button", { name: /Detail kunjungan/ });
      assert.equal(await details.count(), 2);
      await details.last().scrollIntoViewIfNeeded();
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
      if (evidence) await page.screenshot({ path: join(evidence, `status-kunjungan-berulang-${screen}.png`),
        animations: "disabled", style: "nextjs-portal {display:none}" });
      for (const [index, expected] of [/11:00/, /Dibatalkan/].entries()) {
        await details.nth(index).click();
        const detail = page.getByRole("dialog", { name: "Detail reservasi" });
        await detail.waitFor();
        assert.match(await detail.innerText(), expected);
        await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
      }
      assert.deepEqual(await seriesSnapshot(), beforeReview);
      assert.deepEqual(await prisma.booking.findUnique({ where: { id: source.id } }), source);
    });
  }
});
