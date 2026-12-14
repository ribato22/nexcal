import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { chromium, type Locator, type Page } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

async function checkAmount(section: Locator, label: string, amount: number) {
  const value = section.getByText(label, { exact: true }).locator("..").locator("dd");
  assert.equal((await value.innerText()).replace(/\s/g, ""), "Rp" + amount.toLocaleString("id-ID"), label);
}

async function checkBalance(section: Locator, refunded: number) {
  await checkAmount(section, "Total layanan", 350000);
  await checkAmount(section, "Penerimaan bruto", 525000);
  await checkAmount(section, "Pengembalian dana", refunded);
  await checkAmount(section, "Penerimaan bersih", 525000 - refunded);
  await checkAmount(section, "Sisa kelebihan", 175000 - refunded);
}

async function capture(page: Page, filename: string, fullPage = false) {
  const dir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, filename), fullPage, animations: "disabled", style: "nextjs-portal {display:none}" });
}

test("an owner refunds a late Midtrans deposit after full cashier payment and closes the review once", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const signingKey = "overpayment-signature-fixture";
  const clinic = await prisma.organization.create({ data: {
    slug: randomUUID(), name: "Klinik Simulasi Melati", midtransServerKey: "SB-Mid-server-upgrade-fixture",
    midtransSignatureSecretKey: signingKey,
  } });
  const scope = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.overpaymentReview.deleteMany({ where: { booking: { user: scope } } });
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { user: scope } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: scope } } });
      await prisma.booking.deleteMany({ where: { user: scope } });
      await prisma.user.deleteMany({ where: scope });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const owner = await prisma.user.create({ data: {
    ...scope, role: "OWNER", name: "Sari Pemilik", email: randomUUID() + "@example.invalid", hashedPassword: await hash(password, 4),
  } });
  const provider = await prisma.user.create({ data: {
    ...scope, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    serviceTypes: { create: { name: "Konsultasi simulasi", price: 350000, dpPercentage: 50, duration: 30 } },
  }, include: { serviceTypes: true } });
  const startTime = new Date();
  startTime.setDate(startTime.getDate() + 3);
  startTime.setHours(9, 0, 0, 0);
  const booking = await prisma.booking.create({ data: {
    userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, patientName: "Ayu Simulasi", patientPhone: "0000000000",
    date: toDatabaseDate(startTime), startTime, endTime: new Date(+startTime + 30 * 60_000), status: "CONFIRMED",
    totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS",
  } });
  const where = { bookingId: booking.id };
  const receipts = () => prisma.paymentReceipt.findMany({ where, orderBy: { source: "asc" } });
  const refunds = () => prisma.paymentRefund.findMany({ where: { receipt: where } });
  const reviews = () => prisma.overpaymentReview.findMany({ where });
  const current = () => prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });

  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_TEST_MIDTRANS_BOOKING: booking.id, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
      NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const options = { timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" } as const;
  const page = await browser.newPage({ ...options, viewport: { width: 1440, height: 960 } });
  const patient = await browser.newPage({ ...options, viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(25_000);
  await page.goto(url + "/login");
  await page.getByLabel("Email", { exact: true }).fill(owner.email);
  await page.getByLabel("Kata sandi", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.waitForURL(/\/admin\//);
  const bookingsUrl = url + "/admin/bookings";
  const reviewUrl = bookingsUrl + "?payment=REVIEW";
  const row = page.getByRole("button", { name: "Detail reservasi " + booking.patientName });
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  const close = detail.getByRole("button", { name: "Tutup peninjauan" });
  await page.goto(bookingsUrl);
  await page.getByRole("button", { name: "Aksi reservasi " + booking.patientName }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir\s*Rp\s*350\.000/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Tunai" }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  const first = await receipts();
  assert.deepEqual(first.map(r => [r.source, r.cashierMethod, r.amount]), [["MANUAL", "CASH", 350000]]);
  assert.equal((await current()).paymentStatus, "PAID");

  const order = "NEXCAL-" + booking.id;
  const signature = createHash("sha512").update(order + "200175000.00" + signingKey).digest("hex");
  const body = JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00", signature_key: signature });
  async function notify() {
    const response = await fetch(url + "/api/payment/callback", {
      method: "POST", headers: { "content-type": "application/json" }, body,
    });
    assert.equal(response.status, 200, await response.text());
  }
  await notify();
  const originals = await receipts();
  assert.deepEqual(originals.map(r => [r.source, r.amount]), [["MANUAL", 350000], ["MIDTRANS", 175000]]);
  assert.deepEqual(originals[0], first[0]);
  const overpaid = await current();
  assert.deepEqual([overpaid.paymentStatus, overpaid.midtransReviewReason], ["REVIEW", "OVERPAYMENT"]);
  await page.goto(reviewUrl);
  const filter = page.getByRole("checkbox", { name: "Pembayaran perlu ditinjau" });
  assert.equal(await filter.isChecked(), true);
  await row.click();
  await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  await checkBalance(detail, 0);
  assert.equal(await close.count(), 0);
  const openReport = detail.getByRole("link", { name: "Penerimaan dan pengembalian" });
  await openReport.scrollIntoViewIfNeeded();
  await capture(page, "kelebihan-sebelum-pengembalian.png");
  await openReport.click();
  const report = page.getByRole("region", { name: "Saldo reservasi" });
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 0);
  const lines = page.getByRole("row").filter({ has: page.getByRole("link", { name: "Lihat penerimaan reservasi " + booking.id }) });
  assert.equal(await lines.count(), 2);
  assert.match(await lines.filter({ hasText: "Tunai" }).innerText(), /Rp\s*350\.000/);
  assert.match(await lines.filter({ hasText: "Midtrans" }).innerText(), /Rp\s*175\.000/);
  const reason = "DP Midtrans diterima setelah pelunasan tunai.";
  await report.getByText("Catat pengembalian dana", { exact: true }).click();
  const draft = await browser.newPage({ ...options, storageState: await page.context().storageState() });
  await draft.goto(url + "/admin/reports?booking=" + booking.id);
  await draft.getByText("Catat pengembalian dana", { exact: true }).click();
  await draft.getByLabel("Jumlah pengembalian").fill("175000");
  await report.getByLabel("Penerimaan asal").selectOption(originals[1].id);
  await report.getByLabel("Jumlah pengembalian").fill("175000");
  await report.getByLabel("Cara pengembalian").selectOption("BANK_TRANSFER");
  await report.getByLabel("Alasan pengembalian").fill(reason);
  await report.getByRole("button", { name: "Simpan pengembalian" }).click();
  const refundLedger = page.getByRole("region", { name: "Rincian pengembalian" });
  await refundLedger.getByText(reason, { exact: true }).waitFor();
  const refundLine = refundLedger.getByRole("row").filter({ hasText: booking.patientName });
  assert.match(await refundLine.innerText(), /Rp\s*175\.000/);
  await refundLine.getByText("Transfer bank", { exact: true }).waitFor();
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 175000);
  await checkAmount(report, "Sisa sebelum biaya", 350000);
  const recorded = await refunds();
  // A client-side change of period must not silently bind a draft to the updated balance.
  await draft.getByRole("link", { name: "Harian", exact: true }).click();
  await draft.getByRole("alert").filter({ hasText: /Saldo reservasi berubah/ }).waitFor();
  assert.equal(await draft.getByRole("button", { name: "Simpan pengembalian" }).count(), 0);
  await draft.close();
  assert.deepEqual(recorded.map(r => [r.receiptId, r.method, r.amount]), [[originals[1].id, "BANK_TRANSFER", 175000]]);
  assert.deepEqual(await receipts(), originals);
  assert.deepEqual(await reviews(), []);
  assert.equal((await current()).paymentStatus, "REVIEW");

  await patient.goto(url + "/booking/manage/" + booking.managementToken);
  const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
  await summary.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  await checkBalance(summary, 175000);
  assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
  await capture(patient, "kelebihan-saldo-pasien-hp.png", true);
  await page.goto(reviewUrl);
  await row.click();
  await checkBalance(detail, 175000);
  const field = detail.getByLabel("Catatan peninjauan");
  assert.equal(await close.isDisabled(), true);
  await field.fill("   ");
  assert.equal(await close.isDisabled(), true);
  const note = "Bukti transfer pengembalian sudah dicocokkan dengan mutasi bank.";
  await field.fill(note);
  await close.click();
  await detail.getByText("Lunas", { exact: true }).waitFor();
  await detail.getByText("Peninjauan ditutup", { exact: true }).waitFor();
  await detail.getByText(note, { exact: true }).scrollIntoViewIfNeeded();
  await checkAmount(detail, "Sisa pembayaran", 0);
  await capture(page, "kelebihan-peninjauan-ditutup.png");
  const closed = await reviews();
  assert.deepEqual(closed.map(r => [r.reviewedById, r.reviewedByName, r.note]), [[owner.id, owner.name, note]]);
  assert.deepEqual([closed[0].gross, closed[0].refunded], [BigInt(525000), 175000]);
  assert.ok(closed[0].reviewedAt);
  const settled = await current();
  assert.deepEqual([settled.status, settled.paymentStatus], [booking.status, "PAID"]);
  await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.getByText("0 reservasi", { exact: true }).waitFor();

  await Promise.all([notify(), notify(), notify()]);
  assert.deepEqual(await receipts(), originals);
  assert.deepEqual(await refunds(), recorded);
  assert.deepEqual(await reviews(), closed);
  assert.deepEqual(await current(), settled);
  await page.reload();
  assert.equal(await filter.isChecked(), true);
  assert.equal(await row.count(), 0);
  await filter.uncheck();
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await row.click();
  await detail.getByText(note, { exact: true }).waitFor();
  assert.ok((await detail.innerText()).includes(owner.name));
  assert.equal(await close.count(), 0);
  await checkBalance(detail, 175000);
  await patient.reload();
  await summary.getByText("Lunas", { exact: true }).waitFor();
  await checkBalance(summary, 175000);
  await checkAmount(summary, "Sisa pembayaran", 0);
  const portal = await patient.content();
  assert.equal(portal.includes(note), false);
  assert.equal(portal.includes(reason), false);
  await capture(patient, "kelebihan-lunas-pasien-hp.png", true);
  await page.goto(url + "/admin/reports?booking=" + booking.id);
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 175000);
  await checkAmount(report, "Sisa sebelum biaya", 350000);
  assert.equal(await lines.count(), 2);
  assert.equal(await refundLine.count(), 1);
  await capture(page, "kelebihan-laporan-pengembalian.png", true);
  await report.getByText("Catat pengembalian dana", { exact: true }).click();
  await report.getByText("Kelebihan bayar sudah dikembalikan sepenuhnya.", { exact: true }).waitFor();
  const save = report.getByRole("button", { name: "Simpan pengembalian" });
  assert.equal(await save.isDisabled(), true);
  await report.getByRole("checkbox", { name: /bukti untuk pengembalian lain/i }).check();
  assert.equal(await save.isEnabled(), true);
  assert.deepEqual(await refunds(), recorded);
});
