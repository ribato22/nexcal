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

async function amount(section: Locator, label: string, expected: number) {
  const value = section.getByText(label, { exact: true }).locator("..").locator("dd");
  assert.equal((await value.innerText()).replace(/\s/g, ""), "Rp" + expected.toLocaleString("id-ID"), label);
}

async function checkReturned(section: Locator, charged: number) {
  await section.getByText("Dikembalikan", { exact: true }).waitFor();
  await amount(section, "Penerimaan bruto", charged);
  await amount(section, "Pengembalian dana", charged);
  await amount(section, "Penerimaan bersih", 0);
  assert.equal(await section.getByText("Sisa pembayaran", { exact: true }).count(), 0);
}

async function capture(page: Page, filename: string, fullPage = false) {
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, filename), fullPage, animations: "disabled", style: "nextjs-portal {display:none}" });
}

for (const charged of [175000, 350000]) {
  const full = charged === 350000;
  const screenshot = full ? "penuh-kedaluwarsa" : "dp-kedaluwarsa";
  test(`returning a late ${full ? "full payment" : "deposit"} closes the expired visit without disturbing the new patient on webhook replay`,
    { timeout: 240_000 }, async t => {
    assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
    process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
    process.env.TZ = "Asia/Jakarta";
    const { prisma } = await import("../src/lib/prisma");
    const { getAvailableSlotsAction } = await import("../src/actions/slots");
    const signingKey = "expired-deposit-signature-fixture";
    const clinic = await prisma.organization.create({ data: {
      slug: randomUUID(), name: "Klinik Simulasi Melati", midtransServerKey: "SB-Mid-server-upgrade-fixture",
      midtransSignatureSecretKey: signingKey,
    } });
    const members = { organizationId: clinic.id };
    const scope = { booking: { user: members } };
    t.after(async () => {
      try {
        await prisma.expiredDepositReview.deleteMany({ where: scope });
        await prisma.paymentRefund.deleteMany({ where: { receipt: scope } });
        await prisma.paymentReceipt.deleteMany({ where: scope });
        await prisma.booking.deleteMany({ where: { user: members } });
        await prisma.user.deleteMany({ where: members });
        await prisma.organization.delete({ where: { id: clinic.id } });
      } finally { await prisma.$disconnect(); }
    });

    const password = randomUUID();
    const owner = await prisma.user.create({ data: {
      ...members, role: "OWNER", name: "Sari Pemilik", email: randomUUID() + "@example.invalid", hashedPassword: await hash(password, 4),
    } });
    const startTime = new Date();
    startTime.setDate(startTime.getDate() + 3);
    startTime.setHours(9, 0, 0, 0);
    const provider = await prisma.user.create({ data: {
      ...members, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
      serviceTypes: { create: { name: "Konsultasi simulasi", price: 350000, dpPercentage: full ? 100 : 50, duration: 30, bufferTime: 0 } },
    }, include: { serviceTypes: true } });
    const slot = { userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, date: toDatabaseDate(startTime),
      startTime, endTime: new Date(+startTime + 1800000), totalPrice: 350000 };
    const original = await prisma.booking.create({ data: {
      ...slot, patientName: "Ayu Simulasi", patientPhone: "0000000000", paymentGateway: "MIDTRANS", dpAmount: charged,
      paymentDueAt: new Date(Date.now() - 60000), paymentRefId: "late-dp",
      paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/late-dp",
    } });
    const read = () => prisma.booking.findUniqueOrThrow({ where: { id: original.id },
      include: { receipts: { include: { refunds: true } }, expiredDepositReview: true } });
    async function available() {
      const result = await getAvailableSlotsAction(slot.date.toISOString().slice(0, 10), slot.serviceTypeId);
      assert.equal(result.error, null);
      return result.slots.filter(s => s.available).map(s => s.startTime);
    }
    // Reading availability runs the real expiry sweep before the second patient books.
    assert.deepEqual(await available(), ["09:00", "09:30"]);
    const expired = await read();
    assert.deepEqual([expired.status, expired.paymentStatus, expired.paymentUrl], ["CANCELLED", "FAILED", null]);
    const replacement = await prisma.booking.create({ data: {
      ...slot, status: "CONFIRMED", patientName: "Bima Simulasi", patientPhone: "0000000001",
    } });
    async function checkSlot() {
      assert.deepEqual(await available(), ["09:30"]);
      assert.deepEqual(await prisma.booking.findMany({ where: { userId: provider.id, startTime, status: { not: "CANCELLED" } } }), [replacement]);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: replacement.id } }), 0);
    }
    await checkSlot();

    const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
      execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
      env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
        NEXCAL_TEST_MIDTRANS_BOOKING: original.id, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
        NEXCAL_TEST_MIDTRANS_FULL_BOOKING: full ? original.id : "",
        NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
    });
    t.after(async () => {
      if (!server.connected) return;
      const exited = once(server, "exit", { signal: AbortSignal.timeout(10_000) });
      server.disconnect();
      await exited;
    });
    const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
    const order = "NEXCAL-" + original.id;
    const gross = charged.toFixed(2);
    const signature = createHash("sha512").update(order + "200" + gross + signingKey).digest("hex");
    async function notify() {
      const response = await fetch(url + "/api/payment/callback", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: gross, signature_key: signature }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { status: "ok" });
    }
    await notify();
    const received = await read();
    assert.deepEqual([received.status, received.paymentStatus, received.midtransReviewReason], ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT"]);
    assert.deepEqual(received.receipts.map(r => [r.source, r.amount, r.refunds]), [["MIDTRANS", charged, []]]);
    await checkSlot();

    const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
      ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
    t.after(() => browser.close());
    const options = { timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" } as const;
    const page = await browser.newPage({ ...options, viewport: { width: 1440, height: 960 } });
    const patient = await browser.newPage({ ...options, viewport: { width: 390, height: 844 } });
    // Next's dev server can refresh both tabs mid-login. Keep the hydration
    // handshake and diagnostics, but ignore dev-only reloads and code updates.
    for (const tab of [page, patient]) {
      await tab.routeWebSocket(socket => socket.pathname === "/_next/hmr", socket => {
        socket.connectToServer().onMessage(message => {
          if (typeof message === "string" && ["reloadPage", "turbopack-message"].includes(JSON.parse(message).type)) return;
          socket.send(message);
        });
      });
    }
    let patientLoads = 0;
    patient.on("load", () => { patientLoads++; });
    await patient.goto(url + "/booking/manage/" + original.managementToken);
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await summary.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(/\/admin\//);
    assert.equal(patientLoads, 1, "The patient portal must stay open while the owner signs in");
    const bookings = url + "/admin/bookings";
    const queue = bookings + "?payment=REVIEW";
    const row = page.getByRole("button", { name: "Detail reservasi " + original.patientName });
    const detail = page.getByRole("dialog", { name: "Detail reservasi" });
    const close = detail.getByRole("button", { name: "Tutup peninjauan" });
    await page.goto(queue);
    await row.click();
    await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    const heading = full ? "Pembayaran penuh setelah batas waktu" : "Peninjauan DP terlambat";
    await detail.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.equal(await close.count(), 0);
    await detail.getByRole("link", { name: "Penerimaan dan pengembalian" }).click();
    const report = page.getByRole("region", { name: "Saldo reservasi" });
    await amount(report, "Bruto", charged);
    await amount(report, "Dikembalikan", 0);
    const reason = "Pengembalian dana untuk jadwal yang sudah terisi.";
    await report.getByText("Catat pengembalian dana", { exact: true }).click();
    assert.equal(await report.getByLabel("Penerimaan asal").inputValue(), received.receipts[0].id);
    await report.getByLabel("Jumlah pengembalian").fill(String(charged));
    await report.getByLabel("Cara pengembalian").selectOption("BANK_TRANSFER");
    await report.getByLabel("Alasan pengembalian").fill(reason);
    await report.getByRole("button", { name: "Simpan pengembalian" }).click();
    await page.getByRole("region", { name: "Rincian pengembalian" }).getByText(reason, { exact: true }).waitFor();
    await amount(report, "Dikembalikan", charged);
    await amount(report, "Sisa sebelum biaya", 0);
    const refunded = await read();
    assert.deepEqual([refunded.paymentStatus, refunded.expiredDepositReview], ["REVIEW", null]);
    assert.deepEqual(refunded.receipts[0].refunds.map(r => [r.receiptId, r.amount, r.method]),
      [[received.receipts[0].id, charged, "BANK_TRANSFER"]]);
    await checkSlot();

    await page.goto(queue);
    await row.click();
    const note = "Bukti transfer sesuai dengan mutasi rekening klinik.";
    assert.ok(await close.isDisabled());
    await detail.getByLabel("Catatan peninjauan").fill(note);
    await close.click();
    await checkReturned(detail, charged);
    await detail.getByText(note, { exact: true }).scrollIntoViewIfNeeded();
    await capture(page, screenshot + "-ditutup.png");
    const closed = await read();
    assert.deepEqual([closed.status, closed.paymentStatus, closed.midtransReviewReason], ["CANCELLED", "REFUNDED", null]);
    assert.deepEqual(closed.receipts, refunded.receipts);
    const review = closed.expiredDepositReview;
    assert.ok(review?.reviewedAt);
    assert.deepEqual([review.reviewedById, review.reviewedByName, review.note, review.amount], [owner.id, owner.name, note, charged]);
    await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
    await page.getByText("0 reservasi", { exact: true }).waitFor();

    await Promise.all([notify(), notify()]);
    assert.deepEqual(await read(), closed);
    await checkSlot();
    await page.reload();
    await page.getByText("0 reservasi", { exact: true }).waitFor();
    assert.equal(await row.count(), 0);
    await page.goto(bookings);
    await row.click();
    await detail.getByText(note, { exact: true }).waitFor();
    assert.equal(await close.count(), 0);
    await checkReturned(detail, charged);
    await patient.reload();
    await patient.getByText("Dibatalkan", { exact: true }).waitFor();
    await checkReturned(summary, charged);
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    const html = await patient.content();
    for (const privateValue of [reason, note, replacement.patientName]) assert.equal(html.includes(privateValue), false);
    await capture(patient, screenshot + "-pasien-hp.png", true);
    await page.goto(url + "/admin/reports?booking=" + original.id);
    await amount(report, "Bruto", charged);
    await amount(report, "Dikembalikan", charged);
    await amount(report, "Sisa sebelum biaya", 0);
    await capture(page, screenshot + "-laporan.png", true);
  });
}
