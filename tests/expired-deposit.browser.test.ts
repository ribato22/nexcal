import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { chromium, type Locator, type Page, type Route } from "playwright-core";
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

async function submitTogether(tabs: Page[], buttons: Locator[], markers: string[]) {
  // Release the real server actions only after both browser sessions have submitted.
  const pending = tabs.map(() => Promise.withResolvers<Route>());
  const pattern = "**/admin/bookings*";
  const gates = pending.map(({ resolve }, i) => (route: Route) => {
    const request = route.request();
    if (!request.headers()["next-action"] || !request.postData()?.includes(markers[i])) return route.continue();
    resolve(route);
  });
  await Promise.all(tabs.map((tab, i) => tab.route(pattern, gates[i])));
  const timer = setTimeout(() => pending.forEach(p => p.reject(Error("Expected both booking actions"))), 20_000);
  try {
    const [routes] = await Promise.all([Promise.all(pending.map(p => p.promise)), ...buttons.map(b => b.click())]);
    await Promise.all(routes.map(route => route.continue()));
    return routes.map(route => route.request());
  } finally {
    clearTimeout(timer);
    await Promise.all(tabs.map((tab, i) => tab.unroute(pattern, gates[i])));
  }
}

async function closeFromTwoTabs(tabs: Page[], notes: string[]) {
  const dialogs = tabs.map(tab => tab.getByRole("dialog", { name: "Detail reservasi" }));
  const buttons = dialogs.map(dialog => dialog.getByRole("button", { name: "Tutup tanpa penerimaan" }));
  await Promise.all(dialogs.map(async (dialog, i) => {
    await buttons[i].waitFor();
    assert.ok(await buttons[i].isDisabled());
    await dialog.getByLabel("Catatan peninjauan").fill(notes[i]);
  }));
  await submitTogether(tabs, buttons, notes);
  const results = await Promise.all(dialogs.map(async (dialog, i) => {
    const saved = dialog.getByRole("status").getByText(notes[i], { exact: true });
    const conflict = dialog.getByRole("alert").filter({ hasText: "Permintaan ini sudah ditutup" });
    await saved.or(conflict).first().waitFor();
    return conflict.isVisible();
  }));
  assert.equal(results.filter(Boolean).length, 1);
  await capture(tabs[1], "dp-dua-tab-hp.png");
  return notes[results.indexOf(false)];
}

async function practiceClinic(t: test.TestContext, { full = false, checkedEarlier = false, cashierOnly = false } = {}) {
  const charged = full ? 350000 : 175000;
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const { getAvailableSlotsAction } = await import("../src/actions/slots");
  const { reconcileNextMidtransPayment } = await import("../src/lib/payment/midtrans-reconciliation");
  const signingKey = "expired-deposit-signature-fixture";
  const clinic = await prisma.organization.create({ data: {
    slug: randomUUID(), name: "Klinik Simulasi Melati",
    ...(!cashierOnly && { midtransServerKey: "SB-Mid-server-upgrade-fixture", midtransSignatureSecretKey: signingKey }),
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
    ...members, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid", hashedPassword: owner.hashedPassword,
    schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
    serviceTypes: { create: { name: "Konsultasi simulasi", price: 350000, dpPercentage: full ? 100 : 50, duration: 30, bufferTime: 0 } },
  }, include: { serviceTypes: true } });
  const slot = { userId: provider.id, serviceTypeId: provider.serviceTypes[0].id, date: toDatabaseDate(startTime),
    startTime, endTime: new Date(+startTime + 1800000), totalPrice: 350000 };
  const original = await prisma.booking.create({ data: {
    ...slot, patientName: "Ayu Simulasi", patientPhone: "0000000000", dpAmount: charged,
    ...(!cashierOnly && {
      paymentGateway: "MIDTRANS", paymentDueAt: new Date(Date.now() + 1800000), paymentRefId: "late-dp",
      paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/late-dp",
    }),
  } });
  const read = () => prisma.booking.findUniqueOrThrow({ where: { id: original.id },
    include: { receipts: { orderBy: { source: "asc" }, include: { refunds: { orderBy: { id: "asc" } } } }, expiredDepositReview: true,
      depositReviewRequest: { include: { decisions: true } } } });
  async function available() {
    const result = await getAvailableSlotsAction(slot.date.toISOString().slice(0, 10), slot.serviceTypeId);
    assert.equal(result.error, null);
    return result.slots.filter(s => s.available).map(s => s.startTime);
  }
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: cashierOnly ? [] : ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      MIDTRANS_SERVER_KEY: "", MIDTRANS_CLIENT_KEY: "", MIDTRANS_SIGNATURE_SECRET_KEY: "",
      NEXCAL_TEST_MIDTRANS_BOOKING: cashierOnly ? "" : original.id, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
      NEXCAL_TEST_MIDTRANS_DANA_BOOKING: checkedEarlier ? original.id : "",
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
    assert.ok(!cashierOnly);
    const response = await fetch(url + "/api/payment/callback", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: gross, signature_key: signature,
        ...(checkedEarlier && { payment_type: "dana", transaction_id: "DANA-STATUS-FIXTURE" }) }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "ok" });
  }
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const options = { timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce" } as const;
  const ownerContext = await browser.newContext({ ...options, viewport: { width: 1440, height: 960 } });
  const page = await ownerContext.newPage();
  const patient = await browser.newPage({ ...options, viewport: { width: 390, height: 844 } });
  await Promise.all([page, patient].map(ignoreDevReloads));
  async function login(tab: Page, user: typeof owner) {
    await tab.goto(url + "/login");
    await tab.getByLabel("Email", { exact: true }).fill(user.email);
    await tab.getByLabel("Kata sandi", { exact: true }).fill(password);
    await tab.getByRole("button", { name: "Masuk", exact: true }).click();
    await tab.waitForURL(user.role === "RECEPTIONIST" ? "**/admin/bookings" : "**/admin/dashboard");
  }
  const visit = "/admin/bookings?visit=" + original.id;
  const task = page.locator(`a[href="${visit}"]`);
  return { prisma, members, owner, provider, slot, startTime, original, read, available, url, browser, options, page, patient, login, visit, task,
    reconcileNextMidtransPayment, notify, charged };
}

async function settleInFull(page: Page, bookings: string, patientName: string, method: "CASH" | "BANK_TRANSFER") {
  const actions = page.getByRole("button", { name: "Aksi reservasi " + patientName });
  await page.goto(bookings);
  await actions.click();
  await page.getByRole("button", { name: /Catat pelunasan kasir\s*Rp\s*350\.000/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: method === "CASH" ? "Tunai" : "Transfer bank", exact: true }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  const row = page.getByRole("row").filter({ hasText: patientName });
  await row.getByText("Lunas", { exact: true }).waitFor();
  await actions.click();
  await page.getByRole("button", { name: "Konfirmasi", exact: true }).click();
  await row.getByText("Dikonfirmasi", { exact: true }).waitFor();
}

for (const mode of [
  "expired", "checked", "unmarked", "full", "paid-before-cancel", "paid-after-cancel",
  "staff-before-cancel", "staff-after-cancel", "owner-before-cancel", "owner-after-cancel",
  "mixed-after-settlement", "mixed-race",
  "late-cash-before-cancel", "late-transfer-after-cancel",
  "late-full-cash-before-cancel", "late-full-transfer-after-cancel",
] as const) {
  const automaticExpiry = mode === "unmarked" || mode === "full";
  const full = mode === "full" || mode.startsWith("late-full-");
  const checkedEarlier = mode === "checked";
  const mixed = mode.startsWith("mixed-");
  const racing = mode === "mixed-race";
  const lateCashier = mode.startsWith("late-");
  const cashierAmount = lateCashier ? 350000 : 175000;
  const cashierMethod = mode.endsWith("-transfer-after-cancel") ? "BANK_TRANSFER" : "CASH";
  const paidBefore = mixed || mode.endsWith("-before-cancel");
  const practitioner = racing || mode.startsWith("staff-") || cashierMethod === "BANK_TRANSFER";
  const cancelledByClinic = practitioner || mode.startsWith("owner-");
  const cancelledByPatient = mode === "mixed-after-settlement" || mode.startsWith("paid-") || (lateCashier && paidBefore);
  const cancelled = cancelledByClinic || cancelledByPatient;
  const deskRequest = !automaticExpiry && !full && !paidBefore;
  const screenshot = cancelled ? mode : full ? "penuh-kedaluwarsa" : automaticExpiry ? "dp-otomatis"
    : checkedEarlier ? "dp-diperiksa" : "dp-kedaluwarsa";
  const cancellation = cancelledByClinic ? `clinic cancellation by ${practitioner ? "staff" : "owner"}` : "patient self-cancellation";
  const scenario = lateCashier && full ? `full Midtrans: ${cashierMethod} settled in full, online payment received ${paidBefore ? "before" : "after"} ${cancellation}`
    : lateCashier ? `late cashier DP: ${cashierMethod} settled in full, DP received ${paidBefore ? "before" : "after"} ${cancellation}`
    : racing ? "mixed payment: cashier settles while practitioner cancels"
    : mixed ? "mixed payment: patient cancels after cashier settlement"
    : cancelled ? `${cancellation} with deposit received ${paidBefore ? "before" : "after"} cancellation`
    : automaticExpiry ? `automatic expired Midtrans: ${full ? "full payment" : "deposit"} without a desk request`
    : checkedEarlier ? "two owner tabs close before the third missed check"
    : "owner discovers a paid deposit before closing after three missed checks";
  test(`${scenario} — refund and webhook replay leave the replacement patient undisturbed`,
    { timeout: 240_000 }, async t => {
    const { prisma, members, owner, provider, slot, startTime, original, read, available, url, browser, options, page, patient, login, visit, task,
      reconcileNextMidtransPayment, notify, charged } = await practiceClinic(t, { full, checkedEarlier });
    let cashierSettled = false;
    async function checkTask(open: boolean, remaining?: number, gross = cashierAmount + charged) {
      await page.goto(url + "/admin/today");
      await page.getByRole("heading", { name: "Tindak lanjut" }).waitFor();
      assert.equal(await task.count(), open ? 1 : 0);
      if (open) {
        const label = await task.innerText();
        assert.match(label, /Perlu pemeriksaan pemilik/);
        assert.ok(label.includes(original.patientName));
        if (cancelledByClinic) assert.match(label, /Dibatalkan oleh klinik/);
        if (automaticExpiry) {
          assert.ok(remaining !== undefined);
          assert.doesNotMatch(label, /Ditandai oleh|Dibatalkan oleh|kedua kuitansi/);
          const payment = full ? "Pembayaran penuh" : "DP Midtrans";
          const expected = `Reservasi kedaluwarsa · ${payment} Rp${charged.toLocaleString("id-ID")} · Sisa pengembalian Rp${remaining.toLocaleString("id-ID")}`;
          assert.ok(label.replace(/\s/g, "").includes(expected.replace(/\s/g, "")), label);
          if (remaining === 0) assert.match(label, /Cocokkan bukti pengembalian/);
        }
        if (cashierSettled && remaining !== undefined) {
          const text = label.replace(/\s/g, "");
          assert.ok(text.includes("BrutoRp" + gross.toLocaleString("id-ID")) &&
            text.includes("SisapengembalianRp" + remaining.toLocaleString("id-ID")), text);
        }
      }
    }
    if (deskRequest) {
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
    const portal = url + "/booking/manage/" + original.managementToken;
    const bookings = url + "/admin/bookings";
    const actor = practitioner ? provider : owner;
    const actorLabel = `Dibatalkan oleh ${actor.name} (${practitioner ? "Praktisi" : "Pemilik"})`;
    const cancellationReason = paidBefore ? "Praktisi berhalangan hadir." : null;
    async function checkPortalPrivacy(...notes: string[]) {
      const html = await patient.content();
      for (const privateValue of [owner.name, actor.id, actorLabel, "clinicCancelledBy", ...notes]) {
        assert.equal(html.includes(privateValue), false, "The patient portal must omit internal review details");
      }
    }
    async function settleCash(concurrent?: { tab: Page; cancel: Locator }) {
      await page.goto(bookings);
      await page.getByRole("button", { name: "Aksi reservasi " + original.patientName }).click();
      await page.getByRole("button", { name: /Catat pelunasan kasir\s*Rp\s*175\.000/ }).click();
      const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
      await cashier.getByRole("radio", { name: "Tunai" }).check();
      const save = cashier.getByRole("button", { name: "Simpan pelunasan" });
      if (concurrent) {
        const [payment] = await submitTogether([page, concurrent.tab], [save, concurrent.cancel], [original.id, original.id]);
        const response = await payment.response();
        assert.ok(response && response.ok());
        // Only a cancellation that committed first can reject the full balance.
        if ((await response.text()).includes("tidak dapat ditagih melalui kasir")) {
          t.diagnostic("Cancellation committed first. The cashier was refused.");
          return false;
        }
      } else await save.click();
      await cashier.waitFor({ state: "hidden" });
      return true;
    }
    await login(page, owner);
    if (cancelled) {
      if (lateCashier) {
        await settleInFull(page, bookings, original.patientName, cashierMethod);
        cashierSettled = true;
        const paid = await read();
        assert.deepEqual([paid.status, paid.paymentStatus], ["CONFIRMED", "PAID"]);
        assert.deepEqual(paid.receipts.map(r => [r.source, r.amount, r.cashierMethod]), [["MANUAL", cashierAmount, cashierMethod]]);
      }
      if (paidBefore) {
        await checkTask(false);
        await notify();
      }
      const active = await read();
      if (lateCashier) {
        assert.deepEqual([active.status, active.paymentStatus, active.midtransReviewReason],
          paidBefore ? ["CONFIRMED", "REVIEW", "OVERPAYMENT"] : ["CONFIRMED", "PAID", null]);
      } else assert.deepEqual([active.status, active.paymentStatus], paidBefore ? ["CONFIRMED", "PARTIAL"] : ["PENDING", "UNPAID"]);
      assert.deepEqual(active.receipts.map(r => [r.source, r.amount]), [
        ...(lateCashier ? [["MANUAL", cashierAmount]] : []), ...(paidBefore ? [["MIDTRANS", charged]] : []),
      ]);
      assert.deepEqual(await available(), ["09:30"]);
      if (cancelledByClinic) {
        const tab = practitioner ? await browser.newPage(options) : page;
        if (practitioner) {
          await ignoreDevReloads(tab);
          await login(tab, provider);
        }
        await tab.goto(bookings);
        const row = tab.getByRole("row").filter({ hasText: original.patientName });
        await row.getByRole("button", { name: "Aksi reservasi " + original.patientName }).click();
        const cancel = row.getByRole("button", { name: "Batalkan", exact: true });
        await cancel.click();
        const reason = row.getByLabel("Alasan pembatalan");
        assert.equal(await reason.inputValue(), "");
        if (cancellationReason) await reason.fill(cancellationReason);
        if (racing) cashierSettled = await settleCash({ tab, cancel });
        else await cancel.click();
        await row.getByText("Dibatalkan", { exact: true }).waitFor();
        if (practitioner) await tab.close();
        await patient.goto(portal);
      } else {
        if (mixed) {
          cashierSettled = await settleCash();
          const settled = await read();
          assert.deepEqual([settled.status, settled.paymentStatus], ["CONFIRMED", "PAID"]);
          assert.deepEqual(settled.receipts.map(r => [r.source, r.amount, r.cashierMethod]),
            [["MANUAL", 175000, "CASH"], ["MIDTRANS", 175000, null]]);
          await checkTask(false);
        }
        await patient.goto(portal);
        const details = patient.getByRole("region", { name: "Detail reservasi" });
        await details.getByRole("button", { name: "Batalkan reservasi", exact: true }).click();
        await details.getByRole("button", { name: "Ya, batalkan reservasi", exact: true }).click();
        await patient.getByRole("status").filter({ hasText: "Reservasi berhasil dibatalkan." }).waitFor();
      }
      await patient.getByText("Dibatalkan", { exact: true }).waitFor();
      const result = await read();
      assert.deepEqual([result.status, result.paymentExpiredAt, result.paymentUrl], ["CANCELLED", null, null]);
      if (cancelledByClinic) {
        assert.ok(result.clinicCancelledAt);
        assert.deepEqual([result.patientCancelledAt, result.clinicCancelledById, result.clinicCancelledByName,
          result.clinicCancelledByRole, result.cancelReason], [null, actor.id, actor.name, actor.role, cancellationReason]);
        await checkPortalPrivacy();
      } else {
        assert.ok(result.patientCancelledAt);
        assert.equal(result.clinicCancelledAt, null);
      }
      if (mixed && cashierSettled) {
        assert.deepEqual(result.receipts.map(r => [r.source, r.amount, r.cashierMethod]),
          [["MANUAL", 175000, "CASH"], ["MIDTRANS", 175000, null]]);
        assert.deepEqual(result.receipts[1], active.receipts[0]);
      } else assert.deepEqual(result.receipts, active.receipts);
      assert.equal(await patient.getByRole("link", { name: /Bayar/ }).count(), 0);
    } else {
      // Reading availability runs the real expiry sweep before the second patient books.
      const hour = 3600000;
      await prisma.booking.update({ where: { id: original.id }, data: {
        paymentDueAt: new Date(Date.now() - 30 * hour),
        midtransNextCheckAt: automaticExpiry ? null : new Date(Date.now() - 29 * hour),
      } });
    }
    assert.deepEqual(await available(), ["09:00", "09:30"]);
    const released = await read();
    if (!cancelled) {
      assert.deepEqual([released.status, released.paymentStatus, released.paymentUrl], ["CANCELLED", "FAILED", null]);
      assert.deepEqual(released.receipts, []);
    }
    assert.equal(!!released.depositReviewRequest, deskRequest);
    const replacement = await prisma.booking.create({ data: {
      ...slot, status: "CONFIRMED", patientName: "Bima Simulasi", patientPhone: "0000000001",
    } });
    async function checkSlot() {
      assert.deepEqual(await available(), ["09:30"]);
      assert.deepEqual(await prisma.booking.findMany({ where: { userId: provider.id, startTime, status: { not: "CANCELLED" } } }), [replacement]);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: replacement.id } }), 0);
    }
    await checkSlot();
    // Simulate a 30-hour outage. Only advance the worker's lease, preserving the booking revision.
    async function missedCheck(attempt: number, review: boolean) {
      if (attempt > 1) {
        const moved = await prisma.$executeRaw`UPDATE bookings SET midtrans_next_check_at = CURRENT_TIMESTAMP
          WHERE id = ${original.id} AND midtrans_next_check_at IS NOT NULL`;
        assert.equal(moved, 1);
      }
      const gateway = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
      try {
        assert.equal(await reconcileNextMidtransPayment(), true);
        assert.equal(gateway.mock.callCount(), 1);
      } finally { gateway.mock.restore(); }
      const check = await prisma.midtransRecoveryCheck.findUniqueOrThrow({
        where: { bookingId_attempt: { bookingId: original.id, attempt } },
      });
      assert.deepEqual([check.outcome, check.needsReview], ["NOT_FOUND", review], "missed check " + attempt);
    }
    if (deskRequest && !cancelled) {
      await missedCheck(1, false);
      if (!checkedEarlier) {
        await missedCheck(2, false);
        await missedCheck(3, true);
      }
    }
    const detail = page.getByRole("dialog", { name: "Detail reservasi" });
    let earlierNote = "Mutasi dan riwayat Midtrans belum menunjukkan pembayaran.";
    // An expired unpaid booking three days ahead requires an explicit request.
    if (cancelled) {
      // The late callback must find an already occupied slot. The earlier payment
      // must reach the owner's queue on cancellation alone, with no second callback.
      if (!paidBefore) {
        if (lateCashier) {
          assert.equal(released.paymentStatus, "REVIEW");
          await checkTask(true, cashierAmount, cashierAmount);
          await task.click();
          await detail.getByText(full ? /Pembayaran Midtrans belum tercatat/ : /DP Midtrans belum tercatat/).waitFor();
          await amount(detail.locator('dl[aria-label="Pengembalian kasir"]'), "Sisa pengembalian", cashierAmount);
          await capture(page, screenshot + (full ? "-sebelum-midtrans.png" : "-sebelum-dp.png"));
        } else {
          await checkTask(true);
          assert.match(await task.innerText(), cancelledByClinic ? /belum tercatat.*Dibatalkan oleh klinik/ : /belum tercatat.*Dibatalkan oleh pasien/);
        }
        await notify();
      }
    } else await checkTask(deskRequest);
    if (deskRequest && !cancelled) {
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
        const second = await page.context().newPage();
        await ignoreDevReloads(second);
        await second.setViewportSize({ width: 390, height: 844 });
        await second.goto(url + visit);
        earlierNote = await closeFromTwoTabs([page, second], [earlierNote, "Mutasi rekening dan DANA belum mencatat DP."]);
        await second.close();
        await checkTask(false);
        await missedCheck(2, false);
        await missedCheck(3, false);
        await checkTask(false);
        await page.goto(url + "/admin/dashboard");
        await page.getByRole("link", { name: "Tinjau pembayaran", exact: true }).click();
        await page.getByText("0 reservasi", { exact: true }).waitFor();
        await page.goto(url + visit);
        await detail.getByText(earlierNote, { exact: true }).waitFor();
        await detail.getByText("Permintaan cek DP ditutup", { exact: true }).waitFor();
        assert.equal(await detail.getByRole("button", { name: "Tutup tanpa penerimaan" }).count(), 0);
        await detail.getByText("Riwayat pemeriksaan otomatis", { exact: true }).click();
        await detail.getByText("Pemeriksaan 3 · Transaksi belum ditemukan", { exact: true }).scrollIntoViewIfNeeded();
        await capture(page, "dp-ditutup-cek-ketiga.png");
        await checkSlot();
        const checked = await read();
        assert.deepEqual(checked.receipts, []);
        assert.deepEqual(checked.depositReviewRequest?.decisions.map(d => [d.reviewedById, d.deadline, d.note]),
          [[owner.id, released.paymentDueAt, earlierNote]]);
        // The DANA transaction now arrives by ID despite the three missing order lookups.
        await notify();
      } else {
        // The server fixture now reports settlement. No notification or manual check has run.
        await detail.getByLabel("Catatan peninjauan").fill(earlierNote);
        await detail.getByRole("button", { name: "Tutup tanpa penerimaan" }).click();
        await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
        await detail.getByRole("alert").filter({ hasText: "DP tercatat" }).waitFor();
        assert.equal(await detail.getByRole("button", { name: "Tutup tanpa penerimaan" }).count(), 0);
        const paid = await read();
        assert.deepEqual(paid.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", charged]]);
        assert.deepEqual(paid.depositReviewRequest?.decisions, []);
        await detail.getByRole("heading", { name: "Peninjauan DP terlambat" }).waitFor();
        await detail.getByRole("heading", { name: original.patientName }).scrollIntoViewIfNeeded();
        await capture(page, "dp-ditemukan-sebelum-tutup.png");
      }
    } else if (automaticExpiry) {
      await page.bringToFront();
      await notify();
      // An idle visible tab polls automatically. A returning owner gets a refresh on focus.
      if (full) await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await task.waitFor({ timeout: 35_000 });
      assert.equal(await task.count(), 1);
      await page.getByRole("button", { name: "Serah terima", exact: true }).click();
      const handoff = page.getByRole("dialog", { name: "Serah terima" });
      await handoff.getByRole("heading", { name: "Mendatang" }).waitFor();
      const link = handoff.getByRole("link", { name: /Perlu pemeriksaan pemilik/ });
      assert.equal(await link.count(), 1);
      assert.equal(await link.getAttribute("href"), visit);
      await capture(page, screenshot + "-serah-terima.png");
    }
    const received = await read();
    if (automaticExpiry) assert.equal(received.depositReviewRequest, null);
    assert.deepEqual([received.status, received.paymentStatus, received.midtransReviewReason],
      ["CANCELLED", "REVIEW", cancelledByClinic ? "CLINIC_CANCELLED" : cancelledByPatient ? "PATIENT_CANCELLED" : "EXPIRED_DEPOSIT"]);
    const grossReceived = charged + (cashierSettled ? cashierAmount : 0);
    assert.deepEqual(received.receipts.map(r => [r.source, r.amount, r.refunds]), cashierSettled
      ? [["MANUAL", cashierAmount, []], ["MIDTRANS", charged, []]] : [["MIDTRANS", charged, []]]);
    if (lateCashier) {
      assert.deepEqual(received.receipts[0], released.receipts[0]);
      assert.notEqual(received.receipts[0].id, received.receipts[1].id);
    }
    await checkSlot();
    await checkTask(true, grossReceived);
    if (cancelledByClinic || mixed || lateCashier || automaticExpiry) await capture(page, screenshot + "-tugas.png");
    await Promise.all([notify(), notify()]);
    assert.deepEqual(await read(), received);
    await checkSlot();
    await checkTask(true, grossReceived);
    if (automaticExpiry) {
      await page.setViewportSize({ width: 390, height: 844 });
      await task.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await capture(page, screenshot + "-tugas-hp.png", true);
      await task.click();
      await detail.getByRole("heading", { name: original.patientName }).waitFor();
      await page.setViewportSize({ width: 1440, height: 960 });
    }
    await page.goto(url + "/admin/dashboard");
    await page.getByRole("link", { name: "Tinjau pembayaran (1)", exact: true }).waitFor();
    let patientLoads = 0;
    patient.on("load", () => { patientLoads++; });
    await patient.goto(portal);
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await summary.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    if (cancelledByClinic) {
      await patient.getByText("Jadwal ini sudah dibatalkan. Lihat rincian pembayaran di bawah.", { exact: true }).waitFor();
      await checkPortalPrivacy(replacement.patientName);
    }
    const queue = bookings + "?payment=REVIEW";
    const row = page.getByRole("button", { name: "Detail reservasi " + original.patientName });
    const close = detail.getByRole("button", { name: "Tutup peninjauan" });
    await page.goto(queue);
    await row.click();
    await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    const heading = cancelledByClinic ? "Pembayaran pada reservasi yang dibatalkan klinik"
      : cancelledByPatient ? "Pembayaran pada reservasi yang dibatalkan pasien"
      : full ? "Pembayaran penuh setelah batas waktu" : "Peninjauan DP terlambat";
    const reviewHeading = detail.getByRole("heading", { name: heading, exact: true });
    await reviewHeading.waitFor();
    if (cancelledByClinic) await reviewHeading.locator("..").getByText(actorLabel).waitFor();
    async function remainingByReceipt(midtrans: number, cash: number) {
      const review = detail.locator('dl[aria-label="Sisa pengembalian"]');
      await amount(review, full ? "Pembayaran Midtrans" : "DP Midtrans", midtrans);
      await amount(review, "Pelunasan kasir", cash);
    }
    if (cashierSettled) {
      await remainingByReceipt(charged, cashierAmount);
      await reviewHeading.scrollIntoViewIfNeeded();
    }
    if (cancelled) await capture(page, screenshot + "-tinjauan.png");
    assert.equal(await detail.getByRole("button", { name: "Tutup tanpa penerimaan" }).count(), 0);
    if (checkedEarlier) await detail.getByText(earlierNote, { exact: true }).waitFor();
    assert.equal(await close.count(), 0);
    await detail.getByRole("link", { name: "Penerimaan dan pengembalian" }).click();
    const report = page.getByRole("region", { name: "Saldo reservasi" });
    await amount(report, "Bruto", grossReceived);
    await amount(report, "Dikembalikan", 0);
    const reason = "Pengembalian dana untuk jadwal yang sudah terisi.";
    const cashReason = "Pelunasan kasir dikembalikan kepada pasien.";
    async function refund(source: "MIDTRANS" | "MANUAL", method: "CASH" | "BANK_TRANSFER", text: string, total: number) {
      const receipt = received.receipts.find(r => r.source === source)!;
      await report.getByText("Catat pengembalian dana", { exact: true }).click();
      const origin = report.getByLabel("Penerimaan asal");
      if (cashierSettled) {
        await origin.selectOption(receipt.id);
        assert.match(await origin.locator("option:checked").innerText(), source === "MIDTRANS" ? /^Midtrans · / : /^Kasir · /);
      }
      assert.equal(await origin.inputValue(), receipt.id);
      await report.getByLabel("Jumlah pengembalian").fill(String(receipt.amount));
      await report.getByLabel("Cara pengembalian").selectOption(method);
      await report.getByLabel("Alasan pengembalian").fill(text);
      await report.getByRole("button", { name: "Simpan pengembalian" }).click();
      await page.getByRole("region", { name: "Rincian pengembalian" }).getByText(text, { exact: true }).waitFor();
      await amount(report, "Dikembalikan", total);
      await amount(report, "Sisa sebelum biaya", grossReceived - total);
      const current = await read();
      assert.deepEqual([current.paymentStatus, current.expiredDepositReview], ["REVIEW", null]);
      assert.deepEqual(current.receipts.find(r => r.id === receipt.id)?.refunds.map(r => [r.receiptId, r.amount, r.method]),
        [[receipt.id, receipt.amount, method]]);
      await checkSlot();
      return current;
    }
    let refunded = await refund("MIDTRANS", "BANK_TRANSFER", reason, charged);
    if (cashierSettled) {
      assert.equal(refunded.receipts.flatMap(r => r.refunds).length, 1);
      await checkTask(true, cashierAmount);
      await task.click();
      await reviewHeading.waitFor();
      await remainingByReceipt(0, cashierAmount);
      assert.equal(await close.count(), 0);
      assert.equal(await detail.getByLabel("Catatan peninjauan").count(), 0);
      await page.setViewportSize({ width: 390, height: 844 });
      await reviewHeading.scrollIntoViewIfNeeded();
      await capture(page, screenshot + "-sisa-hp.png");
      await page.setViewportSize({ width: 1440, height: 960 });
      await detail.getByRole("link", { name: "Penerimaan dan pengembalian" }).click();
      await amount(report, "Sisa sebelum biaya", cashierAmount);
      const firstRefund = refunded.receipts.find(r => r.source === "MIDTRANS")!.refunds;
      refunded = await refund("MANUAL", cashierMethod, cashReason, grossReceived);
      assert.deepEqual(refunded.receipts.find(r => r.source === "MIDTRANS")!.refunds, firstRefund);
      assert.equal(refunded.receipts.flatMap(r => r.refunds).length, 2);
    }
    await checkTask(true, 0);
    if (automaticExpiry) await capture(page, screenshot + "-saldo-nol.png");

    await page.goto(queue);
    await row.click();
    const note = cashierSettled ? "Kedua pengembalian sudah sesuai dengan kuitansi asal."
      : "Bukti transfer sesuai dengan mutasi rekening klinik.";
    if (cashierSettled) {
      await reviewHeading.waitFor();
      await remainingByReceipt(0, 0);
    }
    assert.ok(await close.isDisabled());
    await detail.getByLabel("Catatan peninjauan").fill(note);
    await close.click();
    await checkReturned(detail, grossReceived);
    await detail.getByText(note, { exact: true }).scrollIntoViewIfNeeded();
    await capture(page, screenshot + "-ditutup.png");
    const closed = await read();
    assert.deepEqual([closed.status, closed.paymentStatus, closed.midtransReviewReason], ["CANCELLED", "REFUNDED", null]);
    if (cancelledByPatient) assert.deepEqual(closed.patientCancelledAt, released.patientCancelledAt);
    if (cancelledByClinic) {
      assert.deepEqual([closed.clinicCancelledAt, closed.clinicCancelledById, closed.clinicCancelledByName,
        closed.clinicCancelledByRole], [released.clinicCancelledAt, actor.id, actor.name, actor.role]);
    }
    assert.deepEqual(closed.receipts, refunded.receipts);
    assert.deepEqual(closed.depositReviewRequest, received.depositReviewRequest);
    assert.equal(closed.depositReviewRequest?.requestedById, released.depositReviewRequest?.requestedById);
    const review = closed.expiredDepositReview;
    assert.ok(review?.reviewedAt);
    assert.deepEqual([review.reviewedById, review.reviewedByName, review.note, review.amount], [owner.id, owner.name, note, BigInt(grossReceived)]);
    if (cashierSettled) assert.equal(await prisma.expiredDepositReview.count({ where: { bookingId: original.id } }), 1);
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
    if (deskRequest) await detail.getByText("Permintaan cek DP ditutup", { exact: true }).waitFor();
    assert.equal(await close.count(), 0);
    await checkReturned(detail, grossReceived);
    assert.equal(patientLoads, 1, "The patient portal must stay open throughout the refund and review");
    await patient.reload();
    await patient.getByText("Dibatalkan", { exact: true }).waitFor();
    await checkReturned(summary, grossReceived);
    if (lateCashier) await amount(summary, "Sisa pengembalian", 0);
    if (cancelledByClinic) {
      await patient.getByText("Dana Anda sudah dikembalikan. Reservasi ini tetap dibatalkan.", { exact: true }).waitFor();
    }
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    await checkPortalPrivacy(reason, cashReason, note, earlierNote, replacement.patientName);
    await capture(patient, screenshot + "-pasien-hp.png", true);
    await page.goto(url + "/admin/reports?booking=" + original.id);
    await amount(report, "Bruto", grossReceived);
    await amount(report, "Dikembalikan", grossReceived);
    await amount(report, "Sisa sebelum biaya", 0);
    await capture(page, screenshot + "-laporan.png", true);
  });
}

for (const [method, label, cancelledBy] of [
  ["CASH", "Tunai", "pasien"],
  ["BANK_TRANSFER", "Transfer bank", "klinik"],
] as const) {
  test("cashier only: " + method + " and cancellation by " + cancelledBy + " — two refunds and one owner decision",
    { timeout: 240_000 }, async t => {
    const { prisma, members, owner, provider, slot, startTime, original, read, available, url, browser, options,
      page, patient, login, visit, task } = await practiceClinic(t, { cashierOnly: true });
    const prefix = method === "CASH" ? "kasir-tunai" : "kasir-transfer";
    const bookings = url + "/admin/bookings";
    const portal = url + "/booking/manage/" + original.managementToken;
    const staff = await browser.newPage({ ...options, viewport: { width: 1280, height: 900 } });
    await ignoreDevReloads(staff);
    await login(page, owner);
    await login(staff, provider);
    const actions = (tab: Page) => tab.getByRole("button", { name: "Aksi reservasi " + original.patientName });
    const dialog = (tab: Page) => tab.getByRole("dialog", { name: "Detail reservasi" });
    const close = (tab: Page) => dialog(tab).getByRole("button", { name: "Tutup peninjauan" });
    const notes = (tab: Page) => dialog(tab).getByLabel("Catatan peninjauan");
    const details = dialog(page);
    async function checkTask(remaining: number | null) {
      await page.goto(url + "/admin/today");
      await page.getByRole("heading", { name: "Tindak lanjut" }).waitFor();
      assert.equal(await task.count(), remaining === null ? 0 : 1);
      if (remaining === null) return;
      const text = await task.innerText();
      assert.match(text, /Perlu pemeriksaan pemilik/);
      assert.ok(text.includes(original.patientName) && text.includes("Dibatalkan oleh " + cancelledBy), text);
      assert.ok(text.includes("Kasir") && text.includes(label), text);
      assert.doesNotMatch(text, /Midtrans|\bDP\b/i);
      const compact = text.replace(/\s/g, "");
      assert.ok(compact.includes("BrutoRp350.000") && compact.includes("SisapengembalianRp" + remaining.toLocaleString("id-ID")), text);
    }
    async function checkHealth(open: boolean) {
      await page.goto(url + "/admin/health");
      const row = (name: string) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
      const reviews = row("Peninjauan pembayaran");
      await reviews.getByText(open ? "1 pembayaran perlu ditinjau. Cocokkan dengan kuitansi asal."
        : "Tidak ada pembayaran yang perlu ditinjau.", { exact: true }).waitFor();
      assert.equal(await reviews.locator('a[href="/admin/bookings?payment=REVIEW"]').count(), open ? 1 : 0);
      assert.doesNotMatch(await row("Midtrans").innerText(), /Perlu ditinjau|Tinjau pembayaran/);
    }
    async function checkCashier(tab: Page, remaining: number) {
      const info = dialog(tab).locator('dl[aria-label="Pengembalian kasir"]');
      await info.waitFor();
      await info.getByText(label, { exact: true }).waitFor();
      await amount(info, "Bruto", 350000);
      await amount(info, "Sisa pengembalian", remaining);
      assert.doesNotMatch(await dialog(tab).innerText(), /Midtrans|Bayar dengan DANA|Tutup tanpa penerimaan/i);
    }

    // Public bookings keep the service's quoted deposit even without an online gateway.
    assert.deepEqual([original.status, original.paymentStatus, original.paymentGateway, original.paymentRefId,
      original.paymentDueAt, original.paymentUrl], ["PENDING", "UNPAID", null, null, null, null]);
    await settleInFull(page, bookings, original.patientName, method);
    const paid = await read();
    assert.deepEqual([paid.status, paid.paymentStatus], ["CONFIRMED", "PAID"]);
    assert.deepEqual(paid.receipts.map(r => [r.source, r.cashierMethod, r.amount]), [["MANUAL", method, 350000]]);
    const receipt = paid.receipts[0];
    assert.ok(receipt.receivedAt);
    await checkTask(null);
    if (cancelledBy === "pasien") {
      await patient.goto(portal);
      const region = patient.getByRole("region", { name: "Detail reservasi" });
      await region.getByRole("button", { name: "Batalkan reservasi", exact: true }).click();
      await region.getByRole("button", { name: "Ya, batalkan reservasi", exact: true }).click();
      await patient.getByRole("status").filter({ hasText: "Reservasi berhasil dibatalkan." }).waitFor();
    } else {
      await staff.goto(bookings);
      await actions(staff).click();
      const cancel = staff.getByRole("button", { name: "Batalkan", exact: true });
      await cancel.click();
      await staff.getByLabel("Alasan pembatalan").fill("Jadwal praktik berubah.");
      await cancel.click();
      await staff.getByRole("row").filter({ hasText: original.patientName }).getByText("Dibatalkan", { exact: true }).waitFor();
    }
    const cancelled = await read();
    assert.deepEqual([cancelled.status, cancelled.paymentStatus, cancelled.paymentGateway, cancelled.receipts],
      ["CANCELLED", "REVIEW", null, paid.receipts]);
    assert.equal(Boolean(cancelled.patientCancelledAt), cancelledBy === "pasien");
    assert.equal(cancelled.clinicCancelledById, cancelledBy === "klinik" ? provider.id : null);
    assert.deepEqual(await available(), ["09:00", "09:30"]);
    const replacement = await prisma.booking.create({ data: {
      ...slot, status: "CONFIRMED", patientName: "Bima Simulasi", patientPhone: "0000000001",
    } });
    async function checkSlot() {
      assert.deepEqual(await available(), ["09:30"]);
      assert.deepEqual(await prisma.booking.findMany({ where: { userId: provider.id, startTime, status: { not: "CANCELLED" } } }), [replacement]);
      assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: replacement.id } }), 0);
    }
    await checkSlot();
    await patient.goto(portal);
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await summary.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    await checkHealth(true);
    await checkTask(350000);
    await capture(page, prefix + "-tugas.png");
    const report = page.getByRole("region", { name: "Saldo reservasi" });
    const reasons = ["Bukti pengembalian pertama diperiksa", "Bukti pengembalian kedua diperiksa"];
    const parts = [125000, 225000];
    let remaining = 350000;
    for (const [index, part] of parts.entries()) {
      await task.click();
      await checkCashier(page, remaining);
      assert.equal(await close(page).count(), 0);
      assert.equal(await notes(page).count(), 0);
      if (index === 1) {
        await page.setViewportSize({ width: 390, height: 844 });
        await details.locator('dl[aria-label="Pengembalian kasir"]').scrollIntoViewIfNeeded();
        await capture(page, prefix + "-sisa-hp.png");
        await page.setViewportSize({ width: 1440, height: 960 });
      }
      await details.getByRole("link", { name: "Penerimaan dan pengembalian" }).click();
      await amount(report, "Bruto", 350000);
      await amount(report, "Sisa sebelum biaya", remaining);
      await report.getByText("Catat pengembalian dana", { exact: true }).click();
      assert.equal(await report.getByLabel("Penerimaan asal").inputValue(), receipt.id);
      await report.getByLabel("Jumlah pengembalian").fill(String(part));
      await report.getByLabel("Cara pengembalian").selectOption(method);
      await report.getByLabel("Alasan pengembalian").fill(reasons[index]);
      await report.getByRole("button", { name: "Simpan pengembalian" }).click();
      await page.getByRole("region", { name: "Rincian pengembalian" }).getByText(reasons[index], { exact: true }).waitFor();
      remaining -= part;
      await amount(report, "Dikembalikan", 350000 - remaining);
      await amount(report, "Sisa sebelum biaya", remaining);
      const state = await read();
      assert.deepEqual([state.paymentStatus, state.expiredDepositReview, state.receipts.length], ["REVIEW", null, 1]);
      const refunds = state.receipts[0].refunds.toSorted((a, b) => a.amount - b.amount);
      assert.deepEqual(refunds.map(r => [r.receiptId, r.amount, r.method, r.reason]),
        parts.slice(0, index + 1).map((n, i) => [receipt.id, n, method, reasons[i]]));
      await checkTask(remaining);
      await checkSlot();
    }

    // Once fully returned, only the owner can submit the decision.
    const desk = await browser.newPage({ ...options, viewport: { width: 390, height: 844 } });
    const receptionist = await prisma.user.create({ data: {
      ...members, role: "RECEPTIONIST", name: "Rani Melati", email: randomUUID() + "@example.invalid", hashedPassword: owner.hashedPassword,
    } });
    await ignoreDevReloads(desk);
    await login(desk, receptionist);
    for (const tab of [staff, desk]) {
      await tab.goto(url + visit);
      await dialog(tab).getByRole("heading", { name: original.patientName }).waitFor();
      assert.equal(await close(tab).count(), 0);
      assert.equal(await notes(tab).count(), 0);
    }
    const other = await browser.newPage({ ...options, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await ignoreDevReloads(other);
    await login(other, owner);
    await task.click();
    await other.goto(url + visit);
    const tabs = [page, other];
    const decisions = ["Bukti dan kedua pengembalian sudah dicocokkan.", "Saldo nol sesuai dua bukti pengembalian."];
    for (const [i, tab] of tabs.entries()) {
      await checkCashier(tab, 0);
      assert.ok(await close(tab).isDisabled());
      await notes(tab).fill(decisions[i]);
    }
    await submitTogether(tabs, tabs.map(close), decisions);
    const conflicts = await Promise.all(tabs.map(async (tab, i) => {
      const saved = dialog(tab).getByRole("status").getByText(decisions[i], { exact: true });
      const conflict = dialog(tab).getByRole("alert").filter({ hasText: "Data pembayaran berubah" });
      await saved.or(conflict).first().waitFor();
      return conflict.isVisible();
    }));
    assert.equal(conflicts.filter(Boolean).length, 1);
    const note = decisions[conflicts.indexOf(false)];
    const closed = await read();
    const review = closed.expiredDepositReview;
    assert.ok(review?.reviewedAt);
    assert.deepEqual([review.reviewedById, review.reviewedByName, review.note, review.amount], [owner.id, owner.name, note, BigInt(350000)]);
    assert.deepEqual([closed.status, closed.paymentStatus, closed.midtransReviewReason, closed.receipts.length],
      ["CANCELLED", "REFUNDED", null, 1]);
    assert.equal(closed.receipts[0].id, receipt.id);
    assert.equal(closed.receipts[0].refunds.length, 2);
    assert.equal(await prisma.expiredDepositReview.count({ where: { bookingId: original.id } }), 1);
    assert.equal(await prisma.midtransRecoveryCheck.count({ where: { bookingId: original.id } }), 0);
    await checkTask(null);
    await checkHealth(false);
    await page.goto(url + visit);
    await checkCashier(page, 0);
    await checkReturned(details, 350000);
    await details.getByText(note, { exact: true }).scrollIntoViewIfNeeded();
    assert.equal(await close(page).count(), 0);
    await capture(page, prefix + "-ditutup.png");
    await patient.reload();
    await patient.getByText("Dibatalkan", { exact: true }).waitFor();
    await checkReturned(summary, 350000);
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    const html = await patient.content();
    for (const internal of [...decisions, ...reasons, owner.name, replacement.patientName]) assert.ok(!html.includes(internal));
    await capture(patient, prefix + "-pasien-hp.png", true);
    await page.goto(url + "/admin/reports?booking=" + original.id);
    await amount(report, "Bruto", 350000);
    await amount(report, "Dikembalikan", 350000);
    await amount(report, "Sisa sebelum biaya", 0);
    const refunds = page.getByRole("region", { name: "Rincian pengembalian" });
    for (const reason of reasons) await refunds.getByText(reason, { exact: true }).waitFor();
    await capture(page, prefix + "-laporan.png", true);
    await checkSlot();
    assert.deepEqual(await read(), closed);
  });
}
