import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { chromium, type Page } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

test("the owner recovers a missed Midtrans deposit without duplicating receipts or reclaiming a slot", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const { expireDepositHolds } = await import("../src/lib/payment/deposit-hold");
  const signingKey = "status-signature-fixture";
  const clinic = await prisma.organization.create({ data: { slug: randomUUID(), name: "Klinik Simulasi Melati",
    midtransServerKey: "SB-Mid-server-upgrade-fixture", midtransSignatureSecretKey: signingKey } });
  const members = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const actor = (role: "OWNER" | "RECEPTIONIST" | "STAFF", name: string) => prisma.user.create({ data: {
    ...members, role, name, email: randomUUID() + "@example.invalid", hashedPassword,
  } });
  const owner = await actor("OWNER", "Sari Pemilik");
  const practitioner = await actor("STAFF", "Dr. Intan");
  const receptionist = await actor("RECEPTIONIST", "Dewi Resepsionis");
  const service = await prisma.serviceType.create({ data: { userId: practitioner.id,
    name: "Konsultasi simulasi", duration: 30, price: 350000, dpPercentage: 50 } });
  const day = new Date();
  day.setDate(day.getDate() + 3);
  day.setHours(9, 0, 0, 0);
  const slot = (startTime: Date) => ({ userId: practitioner.id, serviceTypeId: service.id,
    date: toDatabaseDate(startTime), startTime, endTime: new Date(+startTime + 30 * 60_000), patientPhone: "0000000000" });
  const deposit = { totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" };
  const normal = await prisma.booking.create({ data: { ...slot(day), ...deposit, patientName: "Ayu Simulasi",
    paymentDueAt: new Date(Date.now() + 30 * 60_000) } });
  const laterSlot = slot(new Date(+day + 60 * 60_000));
  const expired = await prisma.booking.create({ data: { ...laterSlot, ...deposit, patientName: "Bima Simulasi",
    paymentDueAt: new Date(Date.now() - 60_000) } });
  assert.equal((await expireDepositHolds(prisma, { userId: practitioner.id })).count, 1);
  const replacement = await prisma.booking.create({ data: { ...laterSlot, patientName: "Citra Simulasi", status: "CONFIRMED", totalPrice: 350000 } });
  const missing = await prisma.booking.create({ data: { ...slot(new Date(+day + 2 * 60 * 60_000)), ...deposit,
    patientName: "Sinta Checkout", paymentDueAt: new Date(Date.now() + 30 * 60_000) } });
  const snapshot = (id: string) => prisma.paymentReceipt.findMany({ where: { bookingId: id }, orderBy: { source: "asc" },
    select: { id: true, source: true, amount: true, receivedAt: true, cashierMethod: true } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_TEST_MIDTRANS_BOOKING: normal.id, NEXCAL_TEST_MIDTRANS_DANA_BOOKING: expired.id,
      NEXCAL_TEST_MIDTRANS_CHECKOUT: "1", NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT: missing.id,
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(60_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  async function login(email: string) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: "Asia/Jakarta", locale: "id-ID" });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(/\/admin\//);
    return page;
  }
  async function detail(page: Page, patient: string, status?: string) {
    const query = new URLSearchParams({ search: patient });
    if (status) query.set("status", status);
    await page.goto(url + "/admin/bookings?" + query);
    await page.getByRole("button", { name: "Detail reservasi " + patient }).click();
    const dialog = page.getByRole("dialog", { name: "Detail reservasi" });
    await dialog.getByRole("heading", { name: patient }).waitFor();
    return dialog;
  }
  const page = await login(owner.email);
  const missingDetail = await detail(page, missing.patientName);
  await missingDetail.getByRole("button", { name: "Buat ulang tautan pembayaran" }).click();
  const patientPayUrl = url + "/booking/manage/" + missing.managementToken + "/pay";
  const openLink = missingDetail.getByRole("link", { name: "Buka tautan pembayaran" });
  assert.equal(await openLink.getAttribute("href"), patientPayUrl);
  assert.equal(await missingDetail.getByLabel("Tautan pembayaran pasien").inputValue(), patientPayUrl);
  assert.equal(await missingDetail.getByRole("button", { name: "Salin tautan pembayaran" }).isVisible(), true);
  await missingDetail.getByRole("button", { name: "Tutup detail reservasi" }).click();
  const reopened = await detail(page, missing.patientName);
  await reopened.getByRole("button", { name: "Tampilkan tautan pembayaran" }).click();
  assert.equal(await reopened.getByRole("link", { name: "Buka tautan pembayaran" }).getAttribute("href"), patientPayUrl);
  const payRedirect = await page.request.get(patientPayUrl, { maxRedirects: 0 });
  assert.equal(payRedirect.status(), 303);
  assert.equal(payRedirect.headers().location, "https://app.sandbox.midtrans.com/snap/v4/redirection/upgrade-checkout-" + missing.id);
  assert.deepEqual(await snapshot(missing.id), []);
  const saveEvidence = async (filename: string, fullPage = false) => {
    const dir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, filename), fullPage, animations: "disabled", style: "nextjs-portal {display:none}" });
    }
  };
  const dialog = await detail(page, normal.patientName, "PENDING");
  const check = dialog.getByRole("button", { name: "Cek status Midtrans", exact: true });
  await dialog.getByText("Belum bayar", { exact: true }).waitFor();
  assert.deepEqual(await snapshot(normal.id), []);
  assert.equal(await check.isVisible(), true, "The owner can check a Midtrans booking before any webhook arrives");
  await check.click();
  await dialog.getByText("Dibayar sebagian", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Sisa pembayaran\s*Rp\s*175\.000/);
  const recovered = await snapshot(normal.id);
  assert.deepEqual(recovered.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  await saveEvidence("cek-status-dp-desktop.png");
  async function notify(id: string, danaTransaction?: string) {
    const order = "NEXCAL-" + id;
    const signature = createHash("sha512").update(order + "200175000.00" + signingKey).digest("hex");
    const reply = await fetch(url + "/api/payment/callback", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00", signature_key: signature,
        ...(danaTransaction && { payment_type: "dana", transaction_id: danaTransaction }) }) });
    assert.equal(reply.status, 200, await reply.text());
  }
  await Promise.all([
    page.waitForResponse(reply => reply.request().method() === "POST" &&
      reply.request().postData()?.includes(normal.id) === true && new URL(reply.url()).pathname === "/admin/bookings"),
    check.click(),
    notify(normal.id),
  ]);
  await dialog.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.goto(url + "/admin/bookings?search=" + encodeURIComponent(normal.patientName));
  await page.getByRole("button", { name: "Aksi reservasi " + normal.patientName }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Transfer bank" }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Detail reservasi " + normal.patientName }).click();
  const paid = page.getByRole("dialog", { name: "Detail reservasi" });
  assert.equal(await paid.getByRole("group", { name: "Tautan pembayaran Midtrans" }).count(), 0);
  await paid.getByText("Lunas", { exact: true }).waitFor();
  assert.match(await paid.innerText(), /Sisa pembayaran\s*Rp\s*0\b/);
  const settled = await snapshot(normal.id);
  assert.deepEqual(settled.find(r => r.source === "MIDTRANS"), recovered[0]);
  assert.deepEqual(settled.map(r => [r.source, r.amount, r.cashierMethod]), [["MANUAL", 175000, "BANK_TRANSFER"], ["MIDTRANS", 175000, null]]);
  assert.equal(settled.reduce((sum, r) => sum + r.amount, 0), 350000);
  await paid.getByRole("button", { name: "Cek status Midtrans" }).click();
  await paid.getByRole("status").filter({ hasText: /terverifikasi/i }).waitFor();
  await notify(normal.id);
  assert.deepEqual(await snapshot(normal.id), settled);
  const stored = await prisma.booking.findUniqueOrThrow({ where: { id: normal.id } });
  assert.deepEqual([stored.status, stored.paymentStatus], ["CONFIRMED", "PAID"]);
  await saveEvidence("pelunasan-desktop.png");
  await page.goto(url + "/admin/reports?booking=" + normal.id);
  const report = page.getByRole("region", { name: "Saldo reservasi" });
  await report.waitFor();
  assert.match(await report.innerText(), /Bruto\s*Rp\s*350\.000/);
  const receipts = page.getByRole("row").filter({ hasText: normal.patientName });
  await receipts.first().waitFor();
  assert.equal(await receipts.count(), 2);
  for (const source of ["Midtrans", "Transfer bank"]) {
    assert.match(await receipts.filter({ hasText: source }).innerText(), /Rp\s*175\.000/);
  }
  await saveEvidence("dua-kuitansi-desktop.png", true);
  await page.setViewportSize({ width: 390, height: 844 });
  const late = await detail(page, expired.patientName);
  const checkLate = late.getByRole("button", { name: "Cek status Midtrans" });
  const discloseDana = late.getByRole("button", { name: /Bayar dengan DANA/i });
  const danaField = late.getByLabel("ID transaksi DANA (opsional)");
  await discloseDana.press("Enter");
  await danaField.fill("DANA-STATUS-FIXTURE");
  await discloseDana.press("Space");
  assert.equal(await danaField.isVisible(), false);
  await checkLate.click();
  await late.getByRole("alert").waitFor();
  assert.deepEqual(await snapshot(expired.id), []);
  const danaTransaction = "DANA-STATUS-FIXTURE";
  await danaField.fill(danaTransaction);
  await checkLate.click();
  await late.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  await late.getByText("Dibatalkan", { exact: true }).first().waitFor();
  assert.match(await late.innerText(), /Penerimaan tercatat\s*Rp\s*175\.000/);
  await saveEvidence("pembayaran-terlambat-hp.png");
  await notify(expired.id, danaTransaction);
  const reviewed = await prisma.booking.findUniqueOrThrow({ where: { id: expired.id } });
  assert.deepEqual([reviewed.status, reviewed.paymentStatus], ["CANCELLED", "REVIEW"]);
  assert.deepEqual((await snapshot(expired.id)).map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: replacement.id } }), replacement);
  assert.deepEqual(await snapshot(replacement.id), []);
  assert.deepEqual(await prisma.booking.findMany({ where: { userId: practitioner.id, startTime: laterSlot.startTime,
    status: { not: "CANCELLED" } }, select: { id: true } }), [{ id: replacement.id }]);
  const manual = await detail(page, replacement.patientName);
  assert.equal(await manual.getByRole("button", { name: "Cek status Midtrans" }).count(), 0);
  for (const user of [receptionist, practitioner]) {
    const staffPage = await login(user.email);
    const staffDetail = await detail(staffPage, expired.patientName);
    assert.equal(await staffDetail.getByRole("button", { name: "Cek status Midtrans" }).count(), 0);
    const activeCheckout = await detail(staffPage, missing.patientName);
    assert.equal(await activeCheckout.getByRole("group", { name: "Tautan pembayaran Midtrans" }).count(), 0);
    await staffPage.context().close();
  }
});
