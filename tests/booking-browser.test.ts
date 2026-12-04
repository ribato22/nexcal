import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { hash } from "bcryptjs";
import { chromium, type Locator, type Page } from "playwright-core";

async function expectFocus(control: Locator) {
  const element = await control.elementHandle();
  assert.ok(element);
  await control.page().waitForFunction(el => document.activeElement === el, element);
}

async function documentTop(control: Locator) {
  return control.evaluate(element => element.getBoundingClientRect().top + window.scrollY);
}

async function expectBookingTitle(page: Page) {
  assert.deepEqual(await page.getByRole("heading", { level: 1 }).allTextContents(), ["Buat janji temu."]);
}

async function displayedAmounts(breakdown: Locator) {
  return (await breakdown.locator("dd").allTextContents()).map(text => text.replace(/\s/g, ""));
}

async function capture(page: Page, directory: string | undefined, filename: string, fullPage = true) {
  if (!directory) return;
  await page.screenshot({ path: join(directory, filename), fullPage,
    animations: "disabled", style: "nextjs-portal { display: none }" });
}

// Transitions and animations are both allowed a sub-frame duration for reduced motion.
async function expectReducedMotion(surface: Locator) {
  const durations = await surface.evaluate(element => {
    const styles = getComputedStyle(element);
    return [styles.animationDuration, styles.transitionDuration].flatMap(value => value.split(",").map(part =>
      parseFloat(part) * (part.trim().endsWith("ms") ? 1 : 1000)));
  });
  assert.ok(durations.every(ms => ms <= 1), `Visible motion with reduce enabled: ${durations.join(", ")}ms`);
}

test("patients and clinic staff can use the booking and ledger views at desktop and phone sizes", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const firstDay = addDays(startOfDay(new Date()), 1);
  const secondDay = addDays(firstDay, 1);
  const databaseDate = (day: Date) => new Date(format(day, "yyyy-MM-dd"));
  const password = randomUUID();
  const org = await prisma.organization.create({ data: {
    name: "Praktik Melati", slug: randomUUID(),
    members: { create: {
      name: "Rani Pratama", email: "rani+" + randomUUID().slice(0, 8) + "@example.invalid",
      clinicName: "Praktik Melati", role: "OWNER", hashedPassword: await hash(password, 4),
      dateOverrides: { create: [
        { date: databaseDate(firstDay), isBlocked: false, startTime: "09:00", endTime: "11:00" },
        { date: databaseDate(secondDay), isBlocked: false, startTime: "08:00", endTime: "09:00" },
      ] },
    } },
  }, include: { members: true } });
  const practitioner = org.members[0];
  t.after(async () => {
    try {
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { userId: practitioner.id } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { userId: practitioner.id } } });
      await prisma.user.delete({ where: { id: practitioner.id } });
      await prisma.organization.delete({ where: { id: org.id } });
    } finally { await prisma.$disconnect(); }
  });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: {
      ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
      MIDTRANS_SERVER_KEY: "", MIDTRANS_CLIENT_KEY: "", MIDTRANS_SIGNATURE_SECRET_KEY: "",
    },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const { url } = await new Promise<{ url: string }>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("Next.js did not start")), 90_000);
    server.once("message", message => { clearTimeout(timeout); resolve(message as { url: string }); });
    server.once("exit", code => { clearTimeout(timeout); reject(Error(`Next.js exited with code ${code}`)); });
    server.once("error", reject);
  });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE }
    : { channel: "chrome" });
  t.after(() => browser.close());
  const screenshotDir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  const serviceName = "Konsultasi awal";
  let staffAmounts: string[] = [];
  await t.test("the owner creates and edits the service, with a live preview of the patient's costs", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "id-ID", colorScheme: "light", reducedMotion: "reduce" });
    try {
      await page.goto(url + "/login");
      await page.getByLabel("Email", { exact: true }).fill(practitioner.email);
      await page.getByLabel("Kata sandi", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Masuk", exact: true }).press("Enter");
      await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
      await page.goto(url + "/admin/services");
      const add = page.getByRole("button", { name: /^Tambah layanan$/i });
      await add.press("Enter");
      const create = page.getByRole("dialog", { name: "Tambah layanan" });
      const name = create.getByRole("textbox", { name: /nama layanan/i });
      await name.fill(serviceName);
      const preview = create.getByRole("region", { name: "Pratinjau biaya pasien" });
      assert.deepEqual(await preview.locator("dt").allTextContents(), ["Total", "Bayar sekarang", "Sisa di kasir"]);
      assert.deepEqual(await displayedAmounts(preview), ["Gratis", "Rp0", "Rp0"]);
      const price = create.locator("#edit-service-price"), deposit = create.locator("#edit-service-deposit");
      await price.fill("10001");
      await deposit.fill("50");
      assert.deepEqual(await displayedAmounts(preview), ["Rp10.001", "Rp0", "Rp10.001"]);
      await create.getByRole("button", { name: /simpan layanan/i }).press("Enter");
      await create.waitFor({ state: "hidden" });
      await prisma.organization.update({ where: { id: org.id }, data: { midtransServerKey: "SB-Mid-server-fixture-only" } });
      await page.reload();
      await page.getByRole("button", { name: "Aksi layanan " + serviceName }).press("Enter");
      await page.getByRole("button", { name: "Edit", exact: true }).press("Enter");
      const edit = page.getByRole("dialog", { name: "Edit layanan" });
      assert.equal(await edit.locator("#edit-service-price").inputValue(), "10001");
      const finalPreview = edit.getByRole("region", { name: "Pratinjau biaya pasien" });
      const editDeposit = edit.locator("#edit-service-deposit");
      assert.deepEqual(await displayedAmounts(finalPreview), ["Rp10.001", "Rp5.001", "Rp5.000"]);
      await editDeposit.fill("0");
      assert.deepEqual(await displayedAmounts(finalPreview), ["Rp10.001", "Rp10.001", "Rp0"]);
      await editDeposit.fill("50");
      await edit.locator("#edit-service-duration").fill("30");
      await edit.locator("#edit-service-buffer").fill("10");
      await edit.locator("#edit-service-price").fill("350000");
      staffAmounts = await displayedAmounts(finalPreview);
      assert.deepEqual(staffAmounts, ["Rp350.000", "Rp175.000", "Rp175.000"]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await finalPreview.scrollIntoViewIfNeeded();
      await capture(page, screenshotDir, "service-preview-phone.png", false);
      if (screenshotDir) {
        await page.setViewportSize({ width: 1440, height: 960 });
        await finalPreview.scrollIntoViewIfNeeded();
        await capture(page, screenshotDir, "service-preview-desktop.png", false);
        await page.setViewportSize({ width: 390, height: 844 });
      }
      await edit.getByRole("button", { name: /perbarui layanan/i }).press("Enter");
      await edit.waitFor({ state: "hidden" });
      await page.getByRole("heading", { name: serviceName, exact: true }).waitFor();
    } finally { await page.close(); }
  });
  const configured = await prisma.serviceType.findFirstOrThrow({ where: { userId: practitioner.id, name: serviceName } });
  const booked = setHours(firstDay, 9);
  await prisma.booking.create({ data: {
    userId: practitioner.id, serviceTypeId: configured.id, date: databaseDate(firstDay),
    startTime: booked, endTime: addMinutes(booked, 30), patientName: "Fixture", patientPhone: "0000000000",
  } });
  for (const viewport of [{ name: "desktop", width: 1440, height: 960 }, { name: "phone", width: 390, height: 844 }]) {
    await t.test(viewport.name, async () => {
      const mobile = viewport.name === "phone";
      const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, locale: "id-ID",
        colorScheme: "light", reducedMotion: mobile ? "reduce" : "no-preference" });
      const recording = !mobile && process.env.NEXCAL_BROWSER_RECORDING;
      try {
        await page.goto(url);
        const provider = page.getByRole("button", { name: /Rani Pratama/ });
        if (await provider.count()) await provider.click();
        const service = page.getByRole("button", { name: /Konsultasi awal/ });
        await service.waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        await expectBookingTitle(page);
        const progress = page.getByRole("list", { name: "Langkah reservasi" });
        const summary = page.getByRole("complementary", { name: "Ringkasan pilihan" });
        const sheet = page.locator(".pt-form-sheet");
        if (!mobile) await capture(page, screenshotDir, "booking-start-desktop.png");
        if (recording) {
          await mkdir(dirname(recording), { recursive: true });
          await page.addStyleTag({ content: "nextjs-portal { display: none }" });
          await page.screencast.start({ path: recording, size: { width: 1200, height: 800 } });
          await page.waitForTimeout(700); // Hold this frame for the preview.
        }
        await service.press("Space");
        assert.equal(await service.getAttribute("aria-pressed"), "true");
        const serviceProgressTop = await documentTop(progress);
        const serviceSummaryTop = !mobile ? await documentTop(summary) : undefined;
        if (recording) await page.waitForTimeout(600);
        await page.getByRole("button", { name: "Pilih jadwal" }).press("Enter");
        await expectFocus(page.getByRole("heading", { level: 2, name: "Pilih jadwal", exact: true }));
        await expectBookingTitle(page);
        assert.ok(Math.abs(await documentTop(progress) - serviceProgressTop) <= 1, "Step indicator moved on the page");
        if (serviceSummaryTop !== undefined)
          assert.ok(Math.abs(await documentTop(summary) - serviceSummaryTop) <= 1, "Desktop summary moved on the page");
        assert.match(await progress.locator('[aria-current="step"]').innerText(), /Jadwal/);
        const stage = page.locator(".pt-stage");
        if (mobile) await expectReducedMotion(stage);
        else assert.notEqual(await stage.evaluate(el => getComputedStyle(el).animationName), "none");
        const suggestions = page.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button");
        await suggestions.nth(2).waitFor();
        assert.deepEqual(await suggestions.locator("strong").allTextContents(), ["10:00", "10:30", "08:00"]);
        if (mobile) {
          await sheet.evaluate(el => el.scrollIntoView({ block: "start", behavior: "instant" }));
          await capture(page, screenshotDir, "booking-slots-phone.png", false);
          await page.getByText("Pilih lewat kalender", { exact: true }).press("Enter");
          const dates = page.getByRole("group", { name: /Pilih tanggal/ });
          await dates.waitFor();
          const cursor = dates.locator('button[tabindex="0"]');
          assert.equal(await cursor.count(), 1);
          const today = await cursor.getAttribute("aria-label");
          await cursor.press("ArrowRight");
          await expectFocus(cursor);
          assert.notEqual(await cursor.getAttribute("aria-label"), today);
          await cursor.press("Enter");
          assert.equal(await cursor.getAttribute("aria-pressed"), "true");
        }
        if (recording) await page.waitForTimeout(650);
        await suggestions.nth(2).press("Enter");
        const continueButton = page.getByRole("button", { name: "Lanjut isi data diri" });
        if (recording) await page.waitForTimeout(650);
        await continueButton.click();
        await expectFocus(page.getByRole("heading", { level: 2, name: "Data diri Anda" }));
        await expectBookingTitle(page);
        await page.getByLabel("Nama lengkap").fill("Pasien Uji");
        await page.getByLabel("Nomor WhatsApp").fill("080000000000");
        assert.equal(await page.locator('input[name="startTime"]').inputValue(), "08:00");
        assert.equal(await page.locator('input[name="date"]').inputValue(), format(secondDay, "yyyy-MM-dd"));
        const costs = page.locator('dl[aria-label="Rincian biaya sebelum konfirmasi"]');
        assert.deepEqual(await costs.locator("dt").allTextContents(), ["Total", "Bayar sekarang", "Sisa di kasir"]);
        assert.deepEqual(await displayedAmounts(costs), staffAmounts);
        const submit = page.getByRole("button", { name: "Konfirmasi reservasi" });
        assert.ok(await submit.isEnabled());
        const amountBox = await costs.boundingBox(), buttonBox = await submit.boundingBox();
        assert.ok(amountBox && buttonBox && amountBox.y + amountBox.height <= buttonBox.y);
        if (mobile) {
          const appointment = page.getByRole("region", { name: "Janji yang dipilih" });
          assert.match(await appointment.innerText(), /Konsultasi awal/);
          assert.match(await appointment.innerText(), /08:00/);
          const slotBox = await appointment.boundingBox();
          assert.ok(slotBox && slotBox.y + slotBox.height <= amountBox.y);
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.getByLabel("Nomor WhatsApp").blur();
        if (mobile) await sheet.evaluate(el => el.scrollIntoView({ block: "end", behavior: "instant" }));
        await capture(page, screenshotDir, `booking-costs-${viewport.name}.png`, !mobile);
        if (recording) {
          await submit.scrollIntoViewIfNeeded();
          await page.waitForTimeout(1200);
          await page.screencast.stop();
        }
        await progress.getByRole("button", { name: /Jadwal/ }).press("Enter");
        await expectFocus(page.getByRole("heading", { name: "Pilih jadwal", exact: true }));
        assert.equal(await suggestions.nth(2).getAttribute("aria-pressed"), "true");
        await continueButton.click();
        assert.equal(await page.getByLabel("Nama lengkap").inputValue(), "Pasien Uji");
      } finally { await page.close(); }
    });
  }
  // The test ends at the final confirmation and never requests a Snap transaction.
  assert.equal(await prisma.booking.count({ where: { userId: practitioner.id } }), 1);

  await t.test("the ledger and mobile navigation work with keyboard and reduced motion", async () => {
    const today = new Date();
    const start = setHours(startOfDay(today), 14);
    const paidBooking = await prisma.booking.create({ data: {
      userId: practitioner.id, serviceTypeId: configured.id, date: databaseDate(today),
      startTime: start, endTime: addMinutes(start, 30), patientName: "Pasien Uji",
      patientPhone: "0000000000", status: "CONFIRMED", totalPrice: 350000, dpAmount: 175000, paymentStatus: "PARTIAL",
      receipts: { create: { source: "MIDTRANS", amount: 175000, receivedAt: today } },
    } });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: "id-ID", colorScheme: "light" });
    try {
      await page.goto(url + "/login");
      const emailField = page.getByLabel("Email", { exact: true });
      const passwordField = page.getByLabel("Kata sandi", { exact: true });
      const signIn = page.getByRole("button", { name: "Masuk", exact: true });
      await emailField.fill(practitioner.email);
      await passwordField.fill("incorrect-test-password");
      await page.getByRole("button", { name: "Tampilkan kata sandi" }).press("Space");
      assert.equal(await passwordField.getAttribute("type"), "text");
      await page.getByRole("button", { name: "Sembunyikan kata sandi" }).press("Space");
      assert.equal(await passwordField.getAttribute("type"), "password");
      await signIn.press("Enter");
      const alert = page.getByRole("alert").filter({ hasText: /salah/i });
      await alert.waitFor();
      assert.equal(await emailField.inputValue(), practitioner.email);
      assert.equal(await passwordField.getAttribute("aria-describedby"), await alert.getAttribute("id"));
      await expectFocus(passwordField);
      await passwordField.fill(password);
      await signIn.press("Enter");
      await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
      await page.goto(url + "/admin/bookings?search=Pasien+Uji");
      await page.getByRole("button", { name: "Aksi reservasi Pasien Uji" }).click();
      await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
      const settlement = page.getByRole("dialog", { name: "Pelunasan kasir", exact: true });
      const save = settlement.getByRole("button", { name: "Simpan pelunasan" });
      assert.ok(await save.isDisabled());
      await settlement.getByLabel("Transfer bank").check();
      await capture(page, screenshotDir, "cashier-method-desktop.png", false);
      await save.press("Enter");
      await settlement.waitFor({ state: "hidden" });
      await page.goto(url + "/admin/dashboard");
      const cash = page.locator("section").filter({ has: page.getByRole("heading", { name: "Penerimaan bruto", exact: true }) });
      const text = (await cash.innerText()).replace(/\s/g, "");
      for (const total of ["Rp350.000", "MidtransRp175.000", "KasirRp175.000"])
        assert.ok(text.includes(total), total);
      await capture(page, screenshotDir, "dashboard-desktop.png", false);
      const metrics = page.getByRole("group", { name: "Ukuran grafik" });
      const bookings = metrics.getByRole("button", { name: "Reservasi" });
      await bookings.press("Space");
      assert.equal(await bookings.getAttribute("aria-pressed"), "true");
      await metrics.getByRole("button", { name: "Penerimaan" }).press("Enter");
      assert.equal(await bookings.getAttribute("aria-pressed"), "false");

      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const open = page.getByRole("button", { name: "Buka navigasi" });
      const menu = page.getByRole("dialog", { name: "Menu admin" });
      await open.press("Enter");
      await expectFocus(menu.getByRole("link", { name: "Dashboard" }));
      assert.equal(await open.getAttribute("aria-expanded"), "true");
      await expectReducedMotion(menu);
      await capture(page, screenshotDir, "admin-navigation-phone.png", false);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await expectFocus(open);
      await open.press("Enter");
      await page.setViewportSize({ width: 1024, height: 800 });
      await menu.waitFor({ state: "hidden" });
      const rail = page.getByRole("navigation", { name: "Navigasi admin" });
      await expectFocus(rail.getByRole("link", { name: "Dashboard" }));

      await page.setViewportSize({ width: 390, height: 844 });
      await open.press("Enter");
      await menu.getByRole("link", { name: "Reservasi", exact: true }).press("Enter");
      await page.getByRole("heading", { name: "Reservasi", exact: true }).waitFor();
      await menu.waitFor({ state: "hidden" });
      await expectFocus(page.getByRole("main"));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      const period = format(today, "yyyy-MM-dd");
      await page.goto(url + "/admin/reports?period=" + period);
      const breakdown = page.locator('dl[aria-label="Rincian penerimaan bruto kasir"]');
      await breakdown.waitFor({ state: "visible" });
      assert.deepEqual(await displayedAmounts(breakdown), ["Rp0", "Rp175.000"]);
      await capture(page, screenshotDir, "cashier-transfer-report-phone.png");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("link", { name: "Unduh CSV harian" }).press("Enter"),
      ]);
      assert.equal(download.suggestedFilename(), `nexcal-penerimaan-${period}.csv`);
      const downloadPath = await download.path();
      assert.ok(downloadPath);
      const csv = await readFile(downloadPath, "utf8");
      const [, ...rows] = csv.trim().split(/\r?\n/);
      assert.equal(rows.length, 2);
      assert.equal(new Set(rows.map(row => row.split(",", 1)[0])).size, 2);
      assert.ok(rows.every(row => row.includes(`,"${paidBooking.id}",`)));
      assert.ok(rows.some(row => row.endsWith(',"Midtrans",175000,""')));
      assert.ok(rows.some(row => row.endsWith(',"Kasir",175000,"Transfer bank"')));
      if (screenshotDir) await download.saveAs(join(screenshotDir, download.suggestedFilename()));

      // Yesterday's cashier payment is refundable from today's booking lookup.
      const yesterday = addDays(today, -1);
      await prisma.paymentReceipt.updateMany({ where: { bookingId: paidBooking.id }, data: { receivedAt: yesterday } });
      await page.goto(url + "/admin/bookings?search=Pasien+Uji");
      await page.getByRole("button", { name: "Aksi reservasi Pasien Uji" }).click();
      await page.getByRole("link", { name: "Penerimaan dan pengembalian" }).click();
      await page.getByText("Catat pengembalian dana", { exact: true }).click();
      const cashReceipt = await prisma.paymentReceipt.findFirstOrThrow({ where: { bookingId: paidBooking.id, source: "MANUAL" } });
      await page.getByLabel("Penerimaan asal").selectOption(cashReceipt.id);
      await page.getByLabel("Jumlah pengembalian").fill("175000");
      await page.getByLabel("Cara pengembalian").selectOption("CASH");
      await page.getByLabel("Alasan pengembalian").fill("Pembatalan simulasi");
      await page.getByRole("button", { name: "Simpan pengembalian" }).click();
      await page.waitForURL(current => current.searchParams.get("period") === period && current.hash === "#pengembalian");
      const refundLedger = page.getByRole("region", { name: "Rincian pengembalian" });
      await refundLedger.getByText("Pembatalan simulasi").waitFor();
      const balance = page.getByRole("region", { name: "Saldo reservasi" });
      assert.deepEqual(await displayedAmounts(balance), ["Rp350.000", "Rp175.000", "Rp175.000"]);
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: cashReceipt.id } }), 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.goto(url + "/admin/reports?" + new URLSearchParams({ booking: paidBooking.id, period }), { waitUntil: "networkidle" });
      await refundLedger.getByText("Pembatalan simulasi").waitFor();
      await capture(page, screenshotDir, "refund-close-phone.png");
      await page.setViewportSize({ width: 1440, height: 960 });
      await capture(page, screenshotDir, "refund-close-desktop.png");
      await page.goto(url + "/admin/reports?" + new URLSearchParams({ booking: paidBooking.id, period: format(yesterday, "yyyy-MM-dd") }), { waitUntil: "networkidle" });
      const original = page.getByLabel("Saldo periode");
      assert.deepEqual(await displayedAmounts(original), ["Rp0", "Rp350.000"]);
      await capture(page, screenshotDir, "refund-payment-day-desktop.png");
      await page.setViewportSize({ width: 390, height: 844 });
      await capture(page, screenshotDir, "refund-payment-day-phone.png");

      // Drop only the HTTP response after the server has committed a partial refund.
      const midtransReceipt = await prisma.paymentReceipt.findFirstOrThrow({ where: { bookingId: paidBooking.id, source: "MIDTRANS" } });
      const enterPartial = async () => {
        await page.getByText("Catat pengembalian dana", { exact: true }).click();
        await page.getByLabel("Jumlah pengembalian").fill("25000");
        await page.getByLabel("Cara pengembalian").selectOption("PAYMENT_GATEWAY");
        await page.getByLabel("Alasan pengembalian").fill("Koreksi simulasi");
      };
      await enterPartial();
      let dropNextAction = true;
      const lostResponse = Promise.withResolvers<void>();
      await page.route("**/admin/reports*", async route => {
        if (!dropNextAction || !route.request().headers()["next-action"]) return route.continue();
        dropNextAction = false;
        try {
          const serverResult = await route.fetch();
          assert.equal(serverResult.status(), 200);
          await route.abort("failed");
          lostResponse.resolve();
        } catch (error) { lostResponse.reject(error); }
      });
      await page.getByRole("button", { name: "Simpan pengembalian" }).click();
      await lostResponse.promise;
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: midtransReceipt.id } }), 1);
      const pendingValue = await page.evaluate(() => Object.entries(sessionStorage).find(([k]) => k.startsWith("nexcal:pending-refund:"))?.[1]);
      assert.equal(JSON.parse(pendingValue!).amount, 25000);
      assert.equal(JSON.parse(pendingValue!).method, "PAYMENT_GATEWAY");
      assert.ok(!pendingValue!.includes("Koreksi simulasi"));
      await page.reload();
      await page.getByText("Pengembalian dana tercatat.", { exact: true }).waitFor();
      await page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("nexcal:pending-refund:")));
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: midtransReceipt.id } }), 1);

      // After acknowledgement, another deliberately submitted partial refund gets its own key.
      await enterPartial();
      await page.getByRole("button", { name: "Simpan pengembalian" }).click();
      await page.waitForFunction(() => !Object.keys(sessionStorage).some(k => k.startsWith("nexcal:pending-refund:")));
      await page.getByText("Pengembalian dana tercatat.", { exact: true }).waitFor();
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: midtransReceipt.id } }), 2);

      // A report kept open overnight uses the clinic's current clock when the form is opened.
      const previousNight = addDays(startOfDay(today), -1);
      await page.clock.setFixedTime(addMinutes(startOfDay(today), -2));
      await page.goto(url + "/admin/reports?booking=" + paidBooking.id, { waitUntil: "networkidle" });
      const nextMorning = addMinutes(startOfDay(today), 7);
      await page.clock.setFixedTime(nextMorning);
      await page.getByText("Catat pengembalian dana", { exact: true }).click();
      const refundClock = page.getByLabel("Waktu pengembalian");
      assert.equal(await refundClock.inputValue(), format(nextMorning, "yyyy-MM-dd'T'HH:mm"));
      const manualTime = format(setHours(previousNight, 23), "yyyy-MM-dd'T'HH:mm");
      await refundClock.fill(manualTime);
      await page.getByText("Catat pengembalian dana", { exact: true }).click();
      await page.getByText("Catat pengembalian dana", { exact: true }).click();
      assert.equal(await refundClock.inputValue(), manualTime);

      // An outstanding key for an already exhausted receipt must not silently switch sources.
      const storageKey = "nexcal:pending-refund:" + practitioner.id + ":" + paidBooking.id;
      await page.evaluate(({ key, value }) => sessionStorage.setItem(key, JSON.stringify(value)), {
        key: storageKey, value: { requestId: randomUUID(), receiptId: cashReceipt.id, amount: 175000, refundedAt: manualTime },
      });
      await page.reload();
      const dismiss = page.getByRole("button", { name: "Tutup draf" });
      await dismiss.waitFor();
      assert.equal(await page.getByText("Lanjutkan pencatatan", { exact: true }).count(), 0);
      await dismiss.click();
      await page.getByText("Catat pengembalian dana", { exact: true }).waitFor();
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: cashReceipt.id } }), 1);
    } finally { await page.close(); }
  });
});
