import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, format, setHours, startOfMonth, subMonths } from "date-fns";
import { chromium } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

test("daily cash closing follows the actual refund method on a paid two-receipt booking", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), name: "Klinik Simulasi Melati" } });
  const scope = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.dailyCashClosing.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { user: scope } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: scope } } });
      await prisma.booking.deleteMany({ where: { user: scope } });
      await prisma.user.deleteMany({ where: scope });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally {
      await prisma.$disconnect();
    }
  });
  const password = randomUUID();
  const owner = await prisma.user.create({ data: {
    ...scope, role: "OWNER", email: randomUUID() + "@example.invalid", name: "Sari Simulasi",
    hashedPassword: await hash(password, 4), serviceTypes: { create: { name: "Konsultasi simulasi", price: 350000, duration: 30 } },
  }, include: { serviceTypes: true } });
  const day = startOfMonth(subMonths(new Date(), 1));
  const receivedAt = setHours(day, 9);
  const refundedAt = setHours(day, 14);
  const period = format(day, "yyyy-MM-dd");
  const booking = await prisma.booking.create({ data: {
    userId: owner.id, serviceTypeId: owner.serviceTypes[0].id, date: toDatabaseDate(day),
    startTime: receivedAt, endTime: new Date(+receivedAt + 30 * 60_000), patientPhone: "0000000000",
    patientName: "Ayu Simulasi", totalPrice: 350000, dpAmount: 175000, paymentStatus: "PAID", status: "COMPLETED",
    receipts: { create: [
      { source: "MIDTRANS", amount: 175000, receivedAt },
      { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt },
    ] },
  } });
  const originalReceipts = () => prisma.paymentReceipt.findMany({ where: { bookingId: booking.id }, orderBy: { source: "asc" } });
  const originals = await originalReceipts();
  const deposit = originals.find(r => r.source === "MIDTRANS")!;
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [], env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" });
  page.setDefaultTimeout(25_000);
  await page.goto(url + "/login");
  await page.getByLabel("Email", { exact: true }).fill(owner.email);
  await page.getByLabel("Kata sandi", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.waitForURL(/\/admin\//);
  const dailyUrl = url + "/admin/reports?period=" + period;
  const definition = (term: string) => page.getByText(term, { exact: true }).locator("..").locator("dd");
  const valueInRupiah = async (term: string) => {
    const value = await definition(term).innerText();
    assert.match(value, /Rp/);
    return Number(value.replace(/\D/g, ""));
  };
  const evidenceDir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  async function csv(linkName: string) {
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: linkName, exact: true }).click()]);
    const path = await file.path();
    assert.ok(path);
    return (await readFile(path, "utf8")).trim().split(/\r?\n/);
  }
  for (const scenario of [
    { method: "CASH", name: "Tunai", cashOut: 50000, netCash: 125000, counted: "220000", difference: /Kurang\s*Rp\s*5\.000/, device: "desktop" },
    { method: "BANK_TRANSFER", name: "Transfer bank", cashOut: 0, netCash: 175000, counted: "275000", difference: /Sesuai\s*\(Rp\s*0\)/, device: "hp" },
  ] as const) {
    await t.test(scenario.name, async run => {
      // Each case starts from the same two receipts and has one independent refund.
      run.after(async () => { await prisma.paymentRefund.deleteMany({ where: { receiptId: deposit.id } }); });
      assert.equal(await prisma.paymentRefund.count({ where: { receiptId: deposit.id } }), 0);
      if (scenario.device === "hp") await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(dailyUrl + "&booking=" + booking.id);
      assert.equal(await page.getByText("Cocokkan kas fisik", { exact: true }).count(), 0);
      await page.getByText("Catat pengembalian dana", { exact: true }).click();
      await page.getByLabel("Penerimaan asal").selectOption(deposit.id);
      await page.getByLabel("Jumlah pengembalian").fill("50000");
      const method = page.getByLabel("Cara pengembalian");
      assert.equal(await method.inputValue(), "");
      await method.selectOption(scenario.method);
      await page.getByLabel("Waktu pengembalian").fill(format(refundedAt, "yyyy-MM-dd'T'HH:mm"));
      const reason = "Penyesuaian biaya konsultasi simulasi";
      await page.getByLabel("Alasan pengembalian").fill(reason);
      await page.getByRole("button", { name: "Simpan pengembalian" }).click();
      const ledger = page.getByRole("region", { name: "Rincian pengembalian" });
      await ledger.getByText(reason, { exact: true }).waitFor();
      const [refund] = await prisma.paymentRefund.findMany({ where: { receiptId: deposit.id } });
      assert.equal(refund.method, scenario.method);
      assert.equal(refund.amount, 50000);
      assert.deepEqual(refund.refundedAt, refundedAt);
      assert.equal(await ledger.getByText(scenario.name, { exact: true }).isVisible(), true);
      const [header, line, ...other] = await csv("Unduh CSV pengembalian");
      assert.match(header, /,Nominal pengembalian \(IDR\),Cara pengembalian$/);
      assert.ok(line.startsWith('"' + refund.id + '","' + deposit.id + '","' + booking.id + '",'));
      assert.ok(line.endsWith(',"Midtrans",50000,"' + scenario.name + '"'));
      assert.deepEqual(other, []);

      await page.goto(dailyUrl);
      const gross = page.getByRole("heading", { name: "Total penerimaan bruto" }).locator("..");
      assert.match(await gross.innerText(), /Rp\s*350\.000/);
      assert.match(await gross.innerText(), /2 penerimaan/);
      assert.equal(await valueInRupiah("Pengembalian pada periode ini"), 50000);
      assert.equal(await valueInRupiah("Sisa penerimaan sebelum biaya"), 300000);
      assert.equal(await valueInRupiah("Tunai masuk laci"), 175000);
      assert.equal(await valueInRupiah("Tunai keluar untuk pengembalian"), scenario.cashOut);
      assert.equal(await valueInRupiah("Perubahan kas tunai tercatat"), scenario.netCash);
      assert.deepEqual(await csv("Unduh CSV kas harian"), [
        "Tanggal,Tunai masuk laci (IDR),Tunai keluar untuk pengembalian (IDR),Perubahan kas tunai tercatat (IDR),Penerimaan dengan metode belum tercatat (IDR),Pengembalian dengan metode belum tercatat (IDR)",
        ['"' + period + '"', 175000, scenario.cashOut, scenario.netCash, 0, 0].join(","),
      ]);
      await page.getByText("Cocokkan kas fisik", { exact: true }).click();
      assert.equal(await definition("Selisih kas").innerText(), "—");
      const opening = page.getByLabel("Saldo awal laci (Rp)");
      await opening.fill("1.00");
      assert.equal(await opening.getAttribute("aria-invalid"), "true");
      await opening.fill("100.000");
      await page.getByLabel("Uang fisik terhitung (Rp)").fill(scenario.counted);
      assert.equal(await valueInRupiah("Uang yang diharapkan"), 100000 + scenario.netCash);
      assert.match(await definition("Selisih kas").innerText(), scenario.difference);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (evidenceDir) {
        await mkdir(evidenceDir, { recursive: true });
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.scrollTo({ top: 0, behavior: "instant" });
        });
        await page.waitForFunction(() => window.scrollY === 0);
        await page.screenshot({ path: join(evidenceDir, "tutup-kas-" + scenario.method.toLowerCase() + "-" + scenario.device + ".png"),
          animations: "disabled", fullPage: true, style: "nextjs-portal {display:none}" });
      }
      assert.deepEqual(await originalReceipts(), originals);
      assert.equal(await prisma.paymentRefund.count({ where: { receipt: { bookingId: booking.id } } }), 1);
      assert.equal((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).paymentStatus, "PAID");
    });
  }
  const historical = await prisma.paymentRefund.create({ data: { id: randomUUID(), receiptId: deposit.id, amount: 50000,
    refundedAt, reason: "Arsip simulasi", recordedByName: owner.name, recordedById: owner.id } });
  await page.goto(dailyUrl);
  await page.getByText("Cocokkan kas fisik", { exact: true }).click();
  await page.getByText(/Cocokkan transaksi tersebut dengan bukti kas/).waitFor();
  assert.equal(await page.getByLabel("Saldo awal laci (Rp)").count(), 0);
  assert.equal(await valueInRupiah("Pengembalian dengan metode belum tercatat"), 50000);
  assert.equal((await csv("Unduh CSV kas harian"))[1], '"' + period + '",175000,0,175000,0,50000');

  // A previous version could leave a methodless draft after losing the save response.
  const storageKey = "nexcal:pending-refund:" + owner.id + ":" + booking.id;
  await page.evaluate(({ key, draft }) => sessionStorage.setItem(key, JSON.stringify(draft)), {
    key: storageKey, draft: { requestId: historical.id, receiptId: deposit.id, amount: historical.amount,
      refundedAt: format(refundedAt, "yyyy-MM-dd'T'HH:mm") },
  });
  await page.goto(dailyUrl + "&booking=" + booking.id);
  await page.waitForFunction(key => sessionStorage.getItem(key) === null, storageKey);
  const history = await prisma.paymentRefund.findMany({ where: { receiptId: deposit.id } });
  assert.deepEqual(history, [historical]);

  await t.test("closing a day keeps the original count when a refund arrives later", async () => {
    await prisma.paymentRefund.delete({ where: { id: historical.id } });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto(dailyUrl);
    await page.getByText("Cocokkan kas fisik", { exact: true }).click();
    await page.getByLabel("Saldo awal laci (Rp)").fill("100.000");
    await page.getByLabel("Uang fisik terhitung (Rp)").fill("220.000");
    const note = "Selisih Rp5.000 saat serah terima.";
    await page.getByLabel("Catatan petugas (opsional)").fill(note);
    const refund = { receiptId: deposit.id, amount: 50000, reason: "Pengembalian dari laci",
      recordedByName: owner.name, recordedById: owner.id, refundedAt, method: "CASH" as const };
    await prisma.paymentRefund.create({ data: { ...refund, id: randomUUID() } });
    const save = page.getByRole("button", { name: "Simpan tutup kas" });
    await save.click();
    await page.getByRole("alert").filter({ hasText: /berubah/i }).waitFor();
    await page.getByRole("button", { name: "Muat ulang laporan" }).click();
    await page.waitForFunction(() => /Kurang\s*Rp\s*5\.000/.test(document.body.textContent ?? ""));
    assert.equal(await page.getByLabel("Uang fisik terhitung (Rp)").inputValue(), "220.000");
    await save.click();
    const saved = page.getByRole("region", { name: "Tutup kas tersimpan" });
    await saved.waitFor();
    async function checkSnapshot() {
      const record = await saved.innerText();
      assert.match(record, /Kurang\s*Rp\s*5\.000/);
      assert.match(record, /Rp\s*225\.000/);
      assert.match(record, /Rp\s*220\.000/);
      assert.ok(record.includes(owner.name));
      assert.ok(record.includes(note));
      assert.equal(await save.count(), 0);
    }
    async function capture(name: string) {
      if (!evidenceDir) return;
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.waitForFunction(() => window.scrollY === 0);
      await page.screenshot({ path: join(evidenceDir, name), fullPage: true, animations: "disabled", style: "nextjs-portal {display:none}" });
    }
    await checkSnapshot();
    await page.reload();
    await saved.waitFor();
    await checkSnapshot();
    assert.equal(await saved.getByText("Perlu diperiksa", { exact: true }).count(), 0);
    await capture("tutup-kas-tersimpan-desktop.png");

    // The second refund is entered after closing but belongs to this clinic day.
    await prisma.paymentRefund.create({ data: { ...refund, amount: 10000, id: randomUUID() } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(dailyUrl);
    await saved.getByText("Perlu diperiksa", { exact: true }).waitFor();
    await checkSnapshot();
    assert.equal(await valueInRupiah("Perubahan kas tunai tercatat"), 115000);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture("tutup-kas-perlu-diperiksa-hp.png");
    // Six newer, settled days must not hide the older day that needs attention.
    for (let offset = 1; offset <= 6; offset++) {
      await page.goto(url + "/admin/reports?period=" + format(addDays(day, offset), "yyyy-MM-dd"));
      await page.getByText("Cocokkan kas fisik", { exact: true }).click();
      await page.getByLabel("Saldo awal laci (Rp)").fill("0");
      await page.getByLabel("Uang fisik terhitung (Rp)").fill("0");
      await page.getByRole("button", { name: "Simpan tutup kas" }).click();
      await saved.waitFor();
    }
    await page.getByRole("link", { name: "Bulanan", exact: true }).click();
    const monthlyHistory = page.getByRole("region", { name: "Riwayat tutup kas" });
    await monthlyHistory.waitFor();
    assert.match(await monthlyHistory.innerText(), /Kurang\s*Rp\s*5\.000/);
    const flagged = monthlyHistory.getByRole("listitem").filter({ hasText: "Perlu diperiksa" });
    assert.equal(await flagged.count(), 1);
    assert.equal(await flagged.isVisible(), true);
    await flagged.getByRole("link").click();
    await saved.getByText("Perlu diperiksa", { exact: true }).waitFor();
    const entries = page.getByRole("region", { name: "Transaksi susulan" });
    assert.match(await entries.innerText(), /10\.000/);
    const reviewNote = page.getByRole("textbox", { name: "Catatan pemeriksaan" });
    const mark = page.getByRole("button", { name: "Tandai sudah diperiksa" });
    const noteText = "Bukti tunai dan transfer cocok dengan catatan klinik.";
    await reviewNote.fill(noteText);
    await prisma.paymentRefund.create({ data: { ...refund, id: randomUUID(), method: "BANK_TRANSFER", amount: 20000 } });
    await mark.click();
    await page.getByRole("alert").filter({ hasText: /berubah/i }).waitFor();
    await page.getByRole("button", { name: "Muat ulang laporan" }).click();
    await entries.getByText(/Transfer bank/).first().waitFor();
    assert.equal(await reviewNote.inputValue(), noteText);
    await mark.click();
    await saved.getByText("Sudah diperiksa", { exact: true }).waitFor();
    await page.reload();
    await saved.getByText(noteText, { exact: true }).waitFor();
    assert.equal(await mark.count(), 0);
    await page.setViewportSize({ width: 1440, height: 960 });
    await capture("pemeriksaan-tersimpan-desktop.png");
    await prisma.paymentRefund.create({ data: { ...refund, id: randomUUID(), amount: 5000 } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(dailyUrl);
    await saved.getByText("Perlu diperiksa", { exact: true }).waitFor();
    await saved.getByText(noteText, { exact: true }).waitFor();
    assert.match(await entries.innerText(), /5\.000/);
    assert.doesNotMatch(await entries.innerText(), /20\.000/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture("pemeriksaan-dibuka-kembali-hp.png");
    assert.equal(await prisma.dailyCashClosing.count({ where: { organizationId: clinic.id, period: new Date(period) } }), 1);
    assert.deepEqual(await originalReceipts(), originals);
  });
});
