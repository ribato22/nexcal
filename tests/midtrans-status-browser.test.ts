import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { chromium, type Page, type Route } from "playwright-core";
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
  const activeBooking = await prisma.booking.create({ data: { ...slot(day), ...deposit, patientName: "Ayu Simulasi",
    paymentRefId: "existing-checkout", paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/existing-checkout",
    paymentDueAt: new Date(Date.now() + 30 * 60_000) } });
  await prisma.schedule.create({ data: { userId: practitioner.id, dayOfWeek: day.getDay(), startTime: "08:00", endTime: "17:00" } });
  const laterSlot = slot(new Date(+day + 60 * 60_000));
  const expired = await prisma.booking.create({ data: { ...laterSlot, ...deposit, patientName: "Bima Simulasi",
    paymentDueAt: new Date(Date.now() - 30 * 60 * 60_000) } });
  assert.equal((await expireDepositHolds(prisma, { userId: practitioner.id })).count, 1);
  const replacement = await prisma.booking.create({ data: { ...laterSlot, patientName: "Citra Simulasi", status: "CONFIRMED", totalPrice: 350000 } });
  const missing = await prisma.booking.create({ data: { ...slot(new Date(+day + 2 * 60 * 60_000)), ...deposit,
    patientName: "Sinta Checkout", paymentDueAt: new Date(Date.now() + 30 * 60_000) } });
  const snapshot = (id: string) => prisma.paymentReceipt.findMany({ where: { bookingId: id }, orderBy: { source: "asc" },
    select: { id: true, source: true, amount: true, receivedAt: true, cashierMethod: true } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_TEST_MIDTRANS_BOOKING: missing.id, NEXCAL_TEST_MIDTRANS_DANA_BOOKING: expired.id,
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
  const saveEvidence = async (filename: string, fullPage = false) => {
    const dir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
    if (dir) {
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, filename), fullPage, animations: "disabled", style: "nextjs-portal {display:none}" });
    }
  };
  const queueName = "Tautan pembayaran belum tersedia";
  const marker = page.getByRole("link", { name: new RegExp(queueName) });
  await page.waitForURL(url + "/admin/dashboard");
  assert.match(await marker.innerText(), /2\s+reservasi/);
  await saveEvidence("dashboard-tautan-belum-tersedia.png");
  await marker.click();
  await page.getByRole("heading", { name: queueName, exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("checkout"), "missing");
  assert.equal(await page.getByRole("checkbox", { name: queueName, exact: true }).isChecked(), true);
  assert.equal(await page.getByRole("button", { name: "Detail reservasi " + activeBooking.patientName }).count(), 0);
  const missingRow = page.getByRole("button", { name: "Detail reservasi " + missing.patientName });
  await page.setViewportSize({ width: 390, height: 844 });
  await missingRow.waitFor();
  await saveEvidence("daftar-tautan-belum-tersedia-hp.png", true);
  await missingRow.click();
  const missingDetail = page.getByRole("dialog", { name: "Detail reservasi" });
  await missingDetail.getByRole("button", { name: "Buat ulang tautan pembayaran" }).click();
  const patientPayUrl = url + "/booking/manage/" + missing.managementToken + "/pay";
  const openLink = missingDetail.getByRole("link", { name: "Buka tautan pembayaran" });
  assert.equal(await openLink.getAttribute("href"), patientPayUrl);
  assert.equal(await missingDetail.getByLabel("Tautan pembayaran pasien").inputValue(), patientPayUrl);
  assert.equal(await missingDetail.getByRole("button", { name: "Salin tautan pembayaran" }).isVisible(), true);
  await missingDetail.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await missingRow.waitFor({ state: "detached" });
  await page.getByText("1 reservasi", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Detail reservasi " + expired.patientName }).click();
  const occupied = page.getByRole("dialog", { name: "Detail reservasi" });
  await occupied.getByRole("button", { name: "Buat ulang tautan pembayaran" }).click();
  await occupied.getByRole("alert").filter({ hasText: /Jadwal semula sudah tidak tersedia/ }).waitFor();
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: replacement.id } }), replacement);
  assert.deepEqual(await snapshot(expired.id), []);
  await occupied.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.goto(url + "/admin/dashboard");
  assert.match(await marker.innerText(), /1\s+reservasi/);
  await page.setViewportSize({ width: 1440, height: 900 });
  const reopened = await detail(page, missing.patientName);
  await reopened.getByRole("button", { name: "Tampilkan tautan pembayaran" }).click();
  assert.equal(await reopened.getByRole("link", { name: "Buka tautan pembayaran" }).getAttribute("href"), patientPayUrl);
  const payRedirect = await page.request.get(patientPayUrl, { maxRedirects: 0 });
  assert.equal(payRedirect.status(), 303);
  assert.equal(payRedirect.headers().location, "https://app.sandbox.midtrans.com/snap/v4/redirection/upgrade-checkout-" + missing.id);
  assert.deepEqual(await snapshot(missing.id), []);
  const dialog = await detail(page, missing.patientName, "PENDING");
  const check = dialog.getByRole("button", { name: "Cek status Midtrans", exact: true });
  await dialog.getByText("Belum bayar", { exact: true }).waitFor();
  assert.deepEqual(await snapshot(missing.id), []);
  assert.equal(await check.isVisible(), true, "The owner can check a Midtrans booking before any webhook arrives");
  await check.click();
  await dialog.getByText("Dibayar sebagian", { exact: true }).waitFor();
  assert.match(await dialog.innerText(), /Sisa pembayaran\s*Rp\s*175\.000/);
  const recovered = await snapshot(missing.id);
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
      reply.request().postData()?.includes(missing.id) === true && new URL(reply.url()).pathname === "/admin/bookings"),
    check.click(),
    notify(missing.id),
  ]);
  await dialog.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.goto(url + "/admin/bookings?search=" + encodeURIComponent(missing.patientName));
  await page.getByRole("button", { name: "Aksi reservasi " + missing.patientName }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Transfer bank" }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Detail reservasi " + missing.patientName }).click();
  const paid = page.getByRole("dialog", { name: "Detail reservasi" });
  assert.equal(await paid.getByRole("group", { name: "Tautan pembayaran Midtrans" }).count(), 0);
  await paid.getByText("Lunas", { exact: true }).waitFor();
  assert.match(await paid.innerText(), /Sisa pembayaran\s*Rp\s*0\b/);
  const settled = await snapshot(missing.id);
  assert.deepEqual(settled.find(r => r.source === "MIDTRANS"), recovered[0]);
  assert.deepEqual(settled.map(r => [r.source, r.amount, r.cashierMethod]), [["MANUAL", 175000, "BANK_TRANSFER"], ["MIDTRANS", 175000, null]]);
  assert.equal(settled.reduce((sum, r) => sum + r.amount, 0), 350000);
  await paid.getByRole("button", { name: "Cek status Midtrans" }).click();
  await paid.getByRole("status").filter({ hasText: /terverifikasi/i }).waitFor();
  await notify(missing.id);
  assert.deepEqual(await snapshot(missing.id), settled);
  const stored = await prisma.booking.findUniqueOrThrow({ where: { id: missing.id } });
  assert.deepEqual([stored.status, stored.paymentStatus], ["CONFIRMED", "PAID"]);
  assert.equal(stored.managementToken, missing.managementToken);
  assert.deepEqual(stored.startTime, missing.startTime);
  assert.deepEqual(await snapshot(activeBooking.id), []);
  await saveEvidence("pelunasan-desktop.png");
  await page.goto(url + "/admin/dashboard");
  const grossCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Penerimaan bruto", exact: true }) }).first();
  assert.match(await grossCard.locator("strong").first().innerText(), /^Rp\s*350\.000$/);
  await saveEvidence("dashboard-pemulihan-lunas.png");
  await page.goto(url + "/admin/reports?booking=" + missing.id);
  const report = page.getByRole("region", { name: "Saldo reservasi" });
  await report.waitFor();
  assert.match(await report.innerText(), /Bruto\s*Rp\s*350\.000/);
  const receipts = page.getByRole("row").filter({ hasText: missing.patientName });
  await receipts.first().waitFor();
  assert.equal(await receipts.count(), 2);
  for (const source of ["Midtrans", "Transfer bank"]) {
    assert.match(await receipts.filter({ hasText: source }).innerText(), /Rp\s*175\.000/);
  }
  await saveEvidence("dua-kuitansi-desktop.png", true);
  // Switch the expired fixture from a missing checkout to an issued order after three inconclusive checks.
  const now = Date.now();
  await prisma.booking.update({ where: { id: expired.id }, data: {
    paymentRefId: "private-checkout-reference",
    midtransRecoveryChecks: { create: [20, 15, 0].map((minutes, index) => {
      const at = new Date(now - minutes * 60_000);
      return { attempt: index + 1, scheduledFor: index ? at : expired.paymentDueAt!, startedAt: at, finishedAt: at,
        outcome: index ? "NOT_FOUND" : "UNAVAILABLE", needsReview: index === 2 };
    }) },
  } });
  await page.goto(url + "/admin/dashboard");
  await page.getByRole("link", { name: "Tinjau pembayaran (1)" }).click();
  await page.getByRole("heading", { name: "Pembayaran perlu ditinjau" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("payment"), "REVIEW");
  await page.getByText("Midtrans perlu diperiksa", { exact: true }).first().waitFor();
  const row = page.getByRole("button", { name: "Detail reservasi " + expired.patientName });
  await row.waitFor();
  await saveEvidence("pemeriksaan-midtrans-desktop.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await row.click();
  const late = page.getByRole("dialog", { name: "Detail reservasi" });
  const history = late.getByText("Riwayat pemeriksaan otomatis", { exact: true });
  await history.click();
  await late.getByText("Pemeriksaan 3 · Transaksi belum ditemukan", { exact: true }).waitFor();
  assert.match(await late.innerText(), /Jadwal awal.*Asia\/Jakarta/);
  assert.ok(!(await page.content()).includes("private-checkout-reference"));
  assert.equal(await late.evaluate(el => el.scrollWidth > el.clientWidth), false);
  await saveEvidence("pemeriksaan-midtrans-hp.png");
  await history.click();
  assert.deepEqual(await snapshot(expired.id), []);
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
  // No desk task exists. Two owner tabs must not overwrite each other's audit note.
  const second = await page.context().newPage();
  const tabs = [page, second];
  const notes = ["Mutasi bank dan Midtrans diperiksa. DP belum masuk.", "Mutasi dan DANA diperiksa. Belum ada DP."];
  const closeButton = { name: "Tutup tanpa penerimaan", exact: true };
  const dialogs = await Promise.all(tabs.map(tab => detail(tab, expired.patientName)));
  const submit = dialogs.map(dialog => dialog.getByRole("button", closeButton));
  await Promise.all(dialogs.map(async (dialog, i) => {
    const note = dialog.getByLabel("Catatan peninjauan");
    await note.fill("   ");
    assert.equal(await submit[i].isDisabled(), true);
    await note.fill(notes[i]);
    assert.match(await dialog.innerText(), /Sudah diterima\s*Rp\s*0\b/);
  }));
  await submit[0].scrollIntoViewIfNeeded();
  await saveEvidence("tutup-midtrans-hp.png");
  // Hold each real server action until both tabs have submitted.
  const requests = tabs.map(() => Promise.withResolvers<Route>());
  const gates = requests.map(({ resolve }, i) => (route: Route) => {
    const request = route.request();
    if (!request.headers()["next-action"] || !request.postData()?.includes(notes[i])) return route.continue();
    resolve(route);
  });
  const pattern = "**/admin/bookings*";
  await Promise.all(tabs.map((tab, i) => tab.route(pattern, gates[i])));
  const timer = setTimeout(() => requests.forEach(r => r.reject(Error("Both owner notes must arrive"))), 20_000);
  try {
    const [routes] = await Promise.all([Promise.all(requests.map(r => r.promise)), ...submit.map(b => b.click())]);
    await Promise.all(routes.map(route => route.continue()));
  } finally {
    clearTimeout(timer);
    await Promise.all(tabs.map((tab, i) => tab.unroute(pattern, gates[i])));
  }
  const results = await Promise.all(dialogs.map(async (dialog, i) => {
    const saved = dialog.getByRole("status").getByText(notes[i], { exact: true });
    const conflict = dialog.getByRole("alert").filter({ hasText: "Status pemeriksaan berubah" });
    await saved.or(conflict).first().waitFor();
    return conflict.isVisible();
  }));
  assert.equal(results.filter(Boolean).length, 1);
  const winner = notes[results.indexOf(false)];
  await second.close();
  const decisions = () => prisma.midtransRecoveryCheck.findMany({ where: { bookingId: expired.id, reviewedAt: { not: null } } });
  const recorded = await decisions();
  assert.equal(recorded.length, 1);
  const [decision] = recorded;
  assert.deepEqual([decision.attempt, decision.reviewedById, decision.reviewedByName, decision.reviewNote,
    decision.reviewDeadline, decision.needsReview], [3, owner.id, owner.name, winner, expired.paymentDueAt, false]);
  assert.equal(await prisma.depositReviewRequest.count({ where: { bookingId: expired.id } }), 0);
  assert.deepEqual(await snapshot(expired.id), []);
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: replacement.id } }), replacement);
  await page.goto(url + "/admin/dashboard");
  await page.getByRole("link", { name: "Tinjau pembayaran", exact: true }).click();
  await page.getByText("0 reservasi", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });
  await detail(page, expired.patientName);
  await late.getByText(winner, { exact: true }).waitFor();
  assert.match(await late.innerText(), /Sudah diterima\s*Rp\s*0\b/);
  assert.match(await late.innerText(), /Sari Pemilik.*Asia\/Jakarta/);
  assert.equal(await late.getByRole("button", closeButton).count(), 0);
  assert.equal(await late.getByText("Midtrans perlu diperiksa", { exact: true }).count(), 0);
  await saveEvidence("midtrans-ditutup-desktop.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await saveEvidence("midtrans-ditutup-hp.png");
  await discloseDana.click();
  const danaTransaction = "DANA-STATUS-FIXTURE";
  await danaField.fill(danaTransaction);
  await checkLate.click();
  await late.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  assert.equal(await late.getByText("Midtrans perlu diperiksa", { exact: true }).count(), 0);
  assert.equal(await prisma.midtransRecoveryCheck.count({ where: { bookingId: expired.id, needsReview: true } }), 0);
  assert.equal(await history.isVisible(), true);
  await late.getByText("Dibatalkan", { exact: true }).first().waitFor();
  assert.match(await late.innerText(), /Penerimaan tercatat\s*Rp\s*175\.000/);
  await saveEvidence("pembayaran-terlambat-hp.png");
  await late.getByText(winner, { exact: true }).waitFor();
  await Promise.all([notify(expired.id, danaTransaction), notify(expired.id, danaTransaction)]);
  assert.deepEqual(await decisions(), recorded);
  const reviewed = await prisma.booking.findUniqueOrThrow({ where: { id: expired.id } });
  assert.deepEqual([reviewed.status, reviewed.paymentStatus, reviewed.midtransReviewReason],
    ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT"]);
  assert.deepEqual((await snapshot(expired.id)).map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: replacement.id } }), replacement);
  assert.deepEqual(await snapshot(replacement.id), []);
  assert.deepEqual(await prisma.booking.findMany({ where: { userId: practitioner.id, startTime: laterSlot.startTime,
    status: { not: "CANCELLED" } }, select: { id: true } }), [{ id: replacement.id }]);
  await page.goto(url + "/admin/dashboard");
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  assert.equal(await marker.count(), 0);
  await page.getByRole("link", { name: "Tinjau pembayaran (1)" }).click();
  await row.waitFor();
  t.diagnostic("Two owner tabs, one decision at Rp0, one late Rp175000 receipt and one open review after two replays.");
  await page.goto(url + "/admin/bookings?checkout=missing");
  await page.getByText("Tidak ada reservasi yang memerlukan tautan pembayaran untuk filter ini.").waitFor();
  await page.getByRole("link", { name: "Semua reservasi" }).click();
  await page.getByRole("button", { name: "Detail reservasi " + missing.patientName }).waitFor();
  const manual = await detail(page, replacement.patientName);
  assert.equal(await manual.getByRole("button", { name: "Cek status Midtrans" }).count(), 0);

  // Render an actual automatic recovery, without using the owner's check button.
  const { reconcileNextMidtransPayment } = await import("../src/lib/payment/midtrans-reconciliation");
  const afternoon = slot(new Date(+day + 4 * 3600000));
  const missed = await prisma.booking.create({ data: { ...afternoon, ...deposit, patientName: "Dina Simulasi",
    paymentRefId: "outage-checkout", paymentDueAt: new Date(now - 30 * 3600000),
    midtransNextCheckAt: new Date(now - 29 * 3600000),
  } });
  await expireDepositHolds(prisma, { userId: practitioner.id });
  const next = await prisma.booking.create({ data: { ...afternoon, patientName: "Eka Simulasi", status: "CONFIRMED" } });
  const http = t.mock.method(globalThis, "fetch", async () => Response.json({
    order_id: "NEXCAL-" + missed.id, status_code: "200", gross_amount: "175000.00", currency: "IDR",
    transaction_status: "settlement", payment_type: "bank_transfer",
  }));
  try {
    assert.equal(await reconcileNextMidtransPayment(), true);
    assert.equal(http.mock.callCount(), 1);
  } finally { http.mock.restore(); }
  assert.deepEqual((await snapshot(missed.id)).map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  assert.deepEqual(await prisma.booking.findUniqueOrThrow({ where: { id: next.id } }), next);
  const automatic = await detail(page, missed.patientName);
  await automatic.getByText("Riwayat pemeriksaan otomatis", { exact: true }).click();
  await automatic.getByText("Pemeriksaan 1 · Pembayaran terverifikasi", { exact: true }).waitFor();
  assert.match(await automatic.innerText(), /Penerimaan tercatat\s*Rp\s*175\.000/);
  await automatic.getByText("Dibatalkan", { exact: true }).first().waitFor();
  await saveEvidence("dp-otomatis-hp.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  await saveEvidence("dp-otomatis-desktop.png");
  for (const user of [receptionist, practitioner]) {
    const staffPage = await login(user.email);
    await staffPage.goto(url + "/admin/bookings");
    await staffPage.getByRole("heading", { name: "Reservasi", exact: true }).waitFor();
    assert.equal(await staffPage.getByRole("checkbox", { name: queueName }).count(), 0);
    const staffDetail = await detail(staffPage, expired.patientName);
    assert.equal(await staffDetail.getByRole("button", { name: "Cek status Midtrans" }).count(), 0);
    assert.equal(await staffDetail.getByText("Riwayat pemeriksaan otomatis").count(), 0);
    assert.ok(!(await staffPage.content()).includes("midtransRecoveryChecks"));
    assert.ok(!(await staffPage.content()).includes(winner));
    assert.equal(await staffDetail.getByRole("button", closeButton).count(), 0);
    const activeCheckout = await detail(staffPage, activeBooking.patientName);
    assert.equal(await activeCheckout.getByRole("group", { name: "Tautan pembayaran Midtrans" }).count(), 0);
    await staffPage.context().close();
  }
});
