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
import { ignoreDevReloads } from "./fixtures/dev-reloads";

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

for (const [charged, checkedEarlier] of [[175000, false], [175000, true], [350000, false]] as const) {
  const full = charged === 350000;
  const screenshot = full ? "penuh-kedaluwarsa" : checkedEarlier ? "dp-diperiksa" : "dp-kedaluwarsa";
  test(`returning a late ${full ? "full payment" : "deposit"}${checkedEarlier ? " after a no-receipt decision" : ""} closes the expired visit without disturbing the new patient on webhook replay`,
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
      paymentDueAt: new Date(Date.now() + 1800000), paymentRefId: "late-dp",
      paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/late-dp",
    } });
    const read = () => prisma.booking.findUniqueOrThrow({ where: { id: original.id },
      include: { receipts: { include: { refunds: true } }, expiredDepositReview: true,
        depositReviewRequest: { include: { decisions: true } } } });
    async function available() {
      const result = await getAvailableSlotsAction(slot.date.toISOString().slice(0, 10), slot.serviceTypeId);
      assert.equal(result.error, null);
      return result.slots.filter(s => s.available).map(s => s.startTime);
    }
    const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
      execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
      env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
        NEXCAL_TEST_MIDTRANS_BOOKING: original.id, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
        NEXCAL_TEST_MIDTRANS_FULL_BOOKING: full ? original.id : "", NEXCAL_MIDTRANS_RECONCILIATION_DISABLED: "true",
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
    const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
      ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
    t.after(() => browser.close());
    const options = { timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" } as const;
    const page = await browser.newPage({ ...options, viewport: { width: 1440, height: 960 } });
    const patient = await browser.newPage({ ...options, viewport: { width: 390, height: 844 } });
    await Promise.all([page, patient].map(ignoreDevReloads));
    async function login(tab: Page, user: typeof owner) {
      await tab.goto(url + "/login");
      await tab.getByLabel("Email", { exact: true }).fill(user.email);
      await tab.getByLabel("Kata sandi", { exact: true }).fill(password);
      await tab.getByRole("button", { name: "Masuk", exact: true }).click();
      await tab.waitForURL(user.role === "OWNER" ? "**/admin/dashboard" : "**/admin/bookings");
    }
    const visit = "/admin/bookings?visit=" + original.id;
    if (!full) {
      const receptionist = await prisma.user.create({ data: {
        ...members, role: "RECEPTIONIST", name: "Rani Melati", email: randomUUID() + "@example.invalid", hashedPassword: owner.hashedPassword,
      } });
      const desk = await browser.newPage({ ...options, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await ignoreDevReloads(desk);
      await login(desk, receptionist);
      await desk.goto(url + visit);
      const dialog = desk.getByRole("dialog", { name: "Detail reservasi" });
      await dialog.getByRole("button", { name: "Tandai untuk pemilik", exact: true }).click();
      await dialog.getByText("Menunggu pemilik", { exact: true }).waitFor();
      assert.equal((await read()).depositReviewRequest?.requestedById, receptionist.id);
      await desk.close();
    }
    // Reading availability runs the real expiry sweep before the second patient books.
    await prisma.booking.update({ where: { id: original.id }, data: { paymentDueAt: new Date(Date.now() - 60000) } });
    assert.deepEqual(await available(), ["09:00", "09:30"]);
    const expired = await read();
    assert.deepEqual([expired.status, expired.paymentStatus, expired.paymentUrl], ["CANCELLED", "FAILED", null]);
    assert.deepEqual(expired.receipts, []);
    const replacement = await prisma.booking.create({ data: {
      ...slot, status: "CONFIRMED", patientName: "Bima Simulasi", patientPhone: "0000000001",
    } });
    async function checkSlot() {
      assert.deepEqual(await available(), ["09:30"]);
      assert.deepEqual(await prisma.booking.findMany({ where: { userId: provider.id, startTime, status: { not: "CANCELLED" } } }), [replacement]);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: replacement.id } }), 0);
    }
    await checkSlot();
    await login(page, owner);
    const detail = page.getByRole("dialog", { name: "Detail reservasi" });
    const task = page.locator(`a[href="${visit}"]`);
    const earlierNote = "Mutasi dan riwayat Midtrans belum menunjukkan pembayaran.";
    async function checkTask(open: boolean) {
      await page.goto(url + "/admin/today");
      await page.getByRole("heading", { name: "Tindak lanjut" }).waitFor();
      assert.equal(await task.count(), open ? 1 : 0);
      if (open) {
        assert.match(await task.innerText(), /Perlu pemeriksaan pemilik/);
        assert.ok((await task.innerText()).includes(original.patientName));
      }
    }
    // This booking is three days ahead. Only an explicit request belongs in today's handoff.
    await checkTask(!full);
    if (!full) {
      await capture(page, screenshot + "-tugas.png");
      await page.getByRole("button", { name: "Serah terima", exact: true }).click();
      const handoff = page.getByRole("dialog", { name: "Serah terima" });
      await handoff.waitFor();
      const link = handoff.getByRole("link", { name: /Perlu pemeriksaan pemilik/ });
      assert.equal(await link.count(), 1);
      assert.equal(await link.getAttribute("href"), visit);
      await link.click();
      await detail.getByRole("heading", { name: original.patientName }).waitFor();
      await checkSlot();
      if (checkedEarlier) {
        const finish = detail.getByRole("button", { name: "Tutup tanpa penerimaan" });
        assert.ok(await finish.isDisabled());
        await detail.getByLabel("Catatan peninjauan").fill(earlierNote);
        await finish.click();
        await detail.getByText(earlierNote, { exact: true }).waitFor();
        await checkTask(false);
        await checkSlot();
        const checked = await read();
        assert.deepEqual(checked.receipts, []);
        assert.equal(checked.depositReviewRequest?.decisions.length, 1);
      }
    }
    await notify();
    const received = await read();
    assert.deepEqual([received.status, received.paymentStatus, received.midtransReviewReason], ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT"]);
    assert.deepEqual(received.receipts.map(r => [r.source, r.amount, r.refunds]), [["MIDTRANS", charged, []]]);
    await checkSlot();
    if (!full) await checkTask(true);
    let patientLoads = 0;
    patient.on("load", () => { patientLoads++; });
    await patient.goto(url + "/booking/manage/" + original.managementToken);
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await summary.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    const bookings = url + "/admin/bookings";
    const queue = bookings + "?payment=REVIEW";
    const row = page.getByRole("button", { name: "Detail reservasi " + original.patientName });
    const close = detail.getByRole("button", { name: "Tutup peninjauan" });
    await page.goto(queue);
    await row.click();
    await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    const heading = full ? "Pembayaran penuh setelah batas waktu" : "Peninjauan DP terlambat";
    await detail.getByRole("heading", { name: heading, exact: true }).waitFor();
    assert.equal(await detail.getByRole("button", { name: "Tutup tanpa penerimaan" }).count(), 0);
    if (checkedEarlier) await detail.getByText(earlierNote, { exact: true }).waitFor();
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
    if (!full) await checkTask(true);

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
    assert.deepEqual(closed.depositReviewRequest, received.depositReviewRequest);
    assert.equal(closed.depositReviewRequest?.requestedById, expired.depositReviewRequest?.requestedById);
    const review = closed.expiredDepositReview;
    assert.ok(review?.reviewedAt);
    assert.deepEqual([review.reviewedById, review.reviewedByName, review.note, review.amount], [owner.id, owner.name, note, charged]);
    await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
    await page.getByText("0 reservasi", { exact: true }).waitFor();
    await checkTask(false);

    await Promise.all([notify(), notify()]);
    assert.deepEqual(await read(), closed);
    await checkSlot();
    await checkTask(false);
    await page.goto(queue);
    await page.getByText("0 reservasi", { exact: true }).waitFor();
    assert.equal(await row.count(), 0);
    await page.goto(bookings);
    await row.click();
    await detail.getByText(note, { exact: true }).waitFor();
    if (!full) await detail.getByText("Permintaan cek DP ditutup", { exact: true }).waitFor();
    assert.equal(await close.count(), 0);
    await checkReturned(detail, charged);
    assert.equal(patientLoads, 1, "The patient portal must stay open throughout the refund and review");
    await patient.reload();
    await patient.getByText("Dibatalkan", { exact: true }).waitFor();
    await checkReturned(summary, charged);
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    const html = await patient.content();
    for (const privateValue of [reason, note, earlierNote, replacement.patientName]) assert.equal(html.includes(privateValue), false);
    await capture(patient, screenshot + "-pasien-hp.png", true);
    await page.goto(url + "/admin/reports?booking=" + original.id);
    await amount(report, "Bruto", charged);
    await amount(report, "Dikembalikan", charged);
    await amount(report, "Sisa sebelum biaya", 0);
    await capture(page, screenshot + "-laporan.png", true);
  });
}
