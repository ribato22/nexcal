import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { format } from "date-fns";
import { chromium } from "playwright-core";
import { createReturnVisitClinic } from "../scripts/seed-return-visit-clinic.cjs";

test("a receptionist books a separate follow-up for the original practitioner and service", { timeout: 180_000 }, async t => {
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
      const { email, password, organizationId, targetDate, targetLabel } = await createReturnVisitClinic(prisma, { requireEmpty: false });
      const members = { organizationId };
      const bookings = { user: members };
      t.after(async () => {
        await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
        await prisma.booking.deleteMany({ where: bookings });
        await prisma.user.deleteMany({ where: members });
        await prisma.organization.delete({ where: { id: organizationId } });
      });
      const patient = "Ayu Simulasi";
      const phone = "+12025550123";
      const original = await prisma.booking.findFirstOrThrow({ where: { ...bookings, patientName: patient }, include: { serviceType: true } });
      // The clinic fixture also has a different practitioner offering this named service.
      // Give the original practitioner a second service with the same name but a different price.
      await prisma.serviceType.create({ data: { userId: original.userId, name: original.serviceType.name, price: 100000, duration: 30 } });
      await prisma.booking.update({ where: { id: original.id }, data: { paymentStatus: "PAID", dpAmount: 175000,
        receipts: { create: [
          { amount: 175000, source: "MIDTRANS", receivedAt: original.startTime },
          { amount: 175000, source: "MANUAL", cashierMethod: "CASH", receivedAt: original.endTime },
        ] },
      } });
      const snapshot = () => prisma.booking.findMany({ where: bookings, orderBy: { id: "asc" }, include: { receipts: { orderBy: { id: "asc" } } } });
      const before = await snapshot();
      assert.equal(before.length, 2);
      const openSlot = "11:00";
      const context = await browser.newContext({ viewport, locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce",
        isMobile: screen === "phone", hasTouch: screen === "phone", serviceWorkers: "block" });
      t.after(() => context.close());
      await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
      const page = await context.newPage();
      const capture = async (step: string) => {
        if (evidence) await page.screenshot({ path: join(evidence, `kunjungan-baru-${screen}-${step}.png`),
          animations: "disabled", style: "nextjs-portal {display:none}" });
      };
      await page.goto(url + "/admin/bookings");
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Kata sandi", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Masuk", exact: true }).click();
      await page.waitForURL(url + "/admin/bookings");
      await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
      const action = page.getByRole("dialog", { name: "Detail reservasi" }).getByRole("link", { name: "Pesan kunjungan berikutnya", exact: true });
      await action.waitFor();
      const target = new URL((await action.getAttribute("href"))!, url);
      assert.equal(target.origin + target.pathname, url + "/");
      assert.deepEqual([...target.searchParams].sort(), [["practitioner", original.userId], ["service", original.serviceTypeId]]);
      assert.equal(target.hash, "");
      await action.scrollIntoViewIfNeeded();
      await capture("detail");
      await action.click();
      await page.getByRole("region", { name: "Tanggal reservasi" }).waitFor();
      assert.deepEqual(await snapshot(), before);
      if (!targetDate.startsWith(format(new Date(), "yyyy-MM"))) await page.getByRole("button", { name: "Bulan berikutnya" }).click();
      await page.getByRole("button", { name: targetLabel, exact: true }).click();
      const slots = page.getByRole("region", { name: "Pilih waktu" });
      const occupied = slots.getByRole("button", { name: "10:30 Tidak tersedia", exact: true });
      await occupied.waitFor();
      assert.ok(await occupied.isDisabled());
      await occupied.scrollIntoViewIfNeeded();
      await capture("jadwal");
      await slots.getByRole("button", { name: openSlot, exact: true }).click();
      await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
      assert.equal(await page.locator('input[name="serviceTypeId"]').inputValue(), original.serviceTypeId);
      const identity = page.getByLabel("Nama lengkap");
      const contact = page.getByLabel("Nomor WhatsApp");
      assert.equal(await identity.inputValue(), "");
      assert.equal(await contact.inputValue(), "");
      await identity.fill(patient);
      await contact.fill(phone);
      const prices = page.getByLabel("Rincian biaya sebelum konfirmasi");
      assert.deepEqual((await prices.locator("dd").allTextContents()).map(text => text.replace(/\s/g, "")), ["Rp350.000", "Rp0", "Rp350.000"]);
      const submit = page.getByRole("button", { name: "Konfirmasi reservasi" });
      await submit.scrollIntoViewIfNeeded();
      await capture("biaya");
      await submit.click();
      await page.getByRole("heading", { name: "Reservasi tercatat.", exact: true }).waitFor();
      await capture("tercatat");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const after = await snapshot();
      assert.equal(after.length, 3);
      const oldIds = new Set(before.map(b => b.id));
      assert.deepEqual(after.filter(b => oldIds.has(b.id)), before);
      const created = after.find(b => !oldIds.has(b.id))!;
      assert.deepEqual([created.userId, created.serviceTypeId, created.patientName, created.patientPhone, created.date.toISOString().slice(0, 10),
        format(created.startTime, "HH:mm"), created.totalPrice, created.paymentStatus, created.receipts.length],
      [original.userId, original.serviceTypeId, patient, phone, targetDate, openSlot, 350000, "UNPAID", 0]);
      assert.notEqual(created.managementToken, original.managementToken);

      async function expectChooseAgain(link: URL) {
        await page.goto(link.href);
        await page.getByText("Praktisi atau layanan pada tautan ini tidak tersedia. Silakan pilih kembali.", { exact: true }).waitFor();
        await page.locator('[aria-current="step"]').filter({ hasText: "Layanan" }).waitFor();
        assert.equal(await page.getByRole("region", { name: "Jadwal terdekat" }).count(), 0);
      }
      if (screen === "desktop") {
        const other = await prisma.serviceType.findFirstOrThrow({ where: { user: members, userId: { not: original.userId }, name: original.serviceType.name } });
        const mismatched = new URL(target);
        mismatched.searchParams.set("service", other.id);
        await expectChooseAgain(mismatched);
        const duplicated = new URL(target);
        duplicated.searchParams.append("service", original.serviceTypeId);
        await expectChooseAgain(duplicated);
      }
      // A saved link must never silently switch to the cheaper identically named service.
      await prisma.serviceType.update({ where: { id: original.serviceTypeId }, data: { isActive: false } });
      await expectChooseAgain(target);
      await capture("tautan-lama");
      assert.deepEqual(await snapshot(), after);
      if (evidence) await writeFile(join(evidence, `kunjungan-baru-${screen}.json`), JSON.stringify({
        viewport, targetDate, originalBookingId: original.id, newBookingId: created.id, practitionerId: created.userId,
        serviceId: created.serviceTypeId, patient: created.patientName, time: openSlot, total: created.totalPrice, newReceipts: 0,
        oldBookingsUnchanged: before.length, originalReceipts: before.find(b => b.id === original.id)!.receipts.map(({ id, source, amount }) => ({ id, source, amount })),
        staleLinkReturnedToServiceSelection: true, testedDuplicateAndMismatchedParameters: screen === "desktop",
      }, null, 2));
    });
  }
});
