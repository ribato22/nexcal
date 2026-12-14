import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const reason = "DP Midtrans diterima setelah pelunasan tunai.";
const note = "Bukti transfer pengembalian sudah dicocokkan dengan mutasi bank.";

// Playwright includes navigation targets in errors, including private patient links.
function rehearsalStep(run) {
  return async fixture => {
    try {
      return await run(fixture);
    } catch (error) {
      let message = String(error.stack ?? error).replace(/https?:\/\/[^\s"'<>]+/g, "[private URL]");
      if (fixture.token) message = message.replaceAll(fixture.token, "[private]");
      throw new Error(message);
    }
  };
}

async function capture(page, name, fullPage = false) {
  const dir = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(dir, "upgrade-kelebihan-" + name + ".png"), fullPage, animations: "disabled" });
}

async function checkAmount(section, label, amount) {
  const value = section.getByText(label, { exact: true }).locator("..").locator("dd");
  assert.equal((await value.innerText()).replace(/\s/g, ""), "Rp" + amount.toLocaleString("id-ID"), label);
}

async function checkBalance(section, closed) {
  await section.getByText(closed ? "Lunas" : "Perlu rekonsiliasi", { exact: true }).waitFor();
  await checkAmount(section, "Total layanan", 350000);
  await checkAmount(section, "Penerimaan bruto", 525000);
  await checkAmount(section, "Pengembalian dana", 175000);
  await checkAmount(section, "Penerimaan bersih", 350000);
  await checkAmount(section, "Sisa kelebihan", 0);
  if (closed) await checkAmount(section, "Sisa pembayaran", 0);
}

async function checkPatient({ page, origin, token }, closed) {
  assert.ok(token, "A patient management token is required");
  const patient = await page.context().browser().newPage({
    timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce", viewport: { width: 390, height: 844 },
  });
  try {
    await patient.goto(origin + "/booking/manage/" + encodeURIComponent(token));
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await checkBalance(summary, closed);
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    const html = await patient.content();
    assert.equal(html.includes(reason), false);
    assert.equal(html.includes(note), false);
    assert.equal((await patient.locator("body").innerText()).includes(token), false);
    await capture(patient, closed ? "lunas-pasien-hp" : "tinjauan-pasien-hp", true);
  } finally { await patient.close(); }
}

async function openBooking({ page, origin, patientName }, reviewOnly) {
  const query = new URLSearchParams({ search: patientName });
  if (reviewOnly) query.set("payment", "REVIEW");
  await page.goto(origin + "/admin/bookings?" + query);
  const filter = page.getByRole("checkbox", { name: "Pembayaran perlu ditinjau" });
  assert.equal(await filter.isChecked(), reviewOnly);
  await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  await detail.getByText("Dikonfirmasi", { exact: true }).waitFor();
  return detail;
}

async function openReport({ page, origin, bookingId, refundDay }) {
  const query = new URLSearchParams({ booking: bookingId });
  if (refundDay) query.set("period", refundDay);
  await page.goto(origin + "/admin/reports?" + query);
  return page.getByRole("region", { name: "Saldo reservasi" });
}

async function checkRefund({ page, patientName, concurrentRefund }, report) {
  const refunds = page.getByRole("region", { name: "Rincian pengembalian" });
  await refunds.getByText(reason, { exact: true }).waitFor();
  const row = refunds.getByRole("row").filter({ hasText: patientName });
  assert.equal(await row.count(), 1);
  await row.getByRole("cell", { name: concurrentRefund ? /^Kasir\s*#/ : /^Midtrans\s*#/ }).waitFor();
  assert.match(await row.innerText(), /Rp\s*175\.000/);
  await row.getByText("Transfer bank", { exact: true }).waitFor();
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 175000);
  await checkAmount(report, "Sisa sebelum biaya", 350000);
}

export const prepareOverpayment = rehearsalStep(async fixture => {
  const { page, origin, patientName, notify } = fixture;
  await page.goto(origin + "/admin/bookings?" + new URLSearchParams({ search: patientName }));
  await page.getByRole("button", { name: "Aksi reservasi " + patientName, exact: true }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir\s*Rp\s*350\.000/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Tunai" }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  const paid = page.getByRole("row").filter({ hasText: patientName });
  await paid.getByText("Lunas", { exact: true }).waitFor();
  await checkAmount(paid, "Sudah diterima", 350000);
  await notify();

  const detail = await openBooking(fixture, true);
  await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  if (fixture.concurrentRefund) {
    await checkAmount(detail, "Penerimaan bruto", 525000);
    await checkAmount(detail, "Pengembalian dana", 0);
    await checkAmount(detail, "Sisa kelebihan", 175000);
    return {};
  }
  // The v2.19.1 booking view shows gross excess. Its report already tracks refunds.
  await checkAmount(detail, "Penerimaan tercatat", 525000);
  await checkAmount(detail, "Kelebihan tercatat", 175000);
  const { report, refundDay, submit } = await fillRefund(fixture);
  await submit.click();
  await checkRefund(fixture, report);
  return { refundDay };
});

async function fillRefund(fixture) {
  const report = await openReport(fixture);
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 0);
  await report.getByText("Catat pengembalian dana", { exact: true }).click();
  const select = report.getByLabel("Penerimaan asal");
  const options = select.locator("option");
  assert.equal(await options.count(), 2);
  const cash = options.filter({ hasText: "Tunai" });
  assert.match(await cash.innerText(), /Rp\s*350\.000/);
  const online = options.filter({ hasText: /^Midtrans.*Rp\s*175\.000/ });
  const receiptId = await (fixture.concurrentRefund ? cash : online).getAttribute("value");
  assert.ok(receiptId);
  await select.selectOption(receiptId);
  await report.getByLabel("Jumlah pengembalian").fill("175000");
  await report.getByLabel("Cara pengembalian").selectOption("BANK_TRANSFER");
  await report.getByLabel("Alasan pengembalian").fill(reason);
  const refundDay = (await report.getByLabel(/Waktu pengembalian/).inputValue()).slice(0, 10);
  assert.match(refundDay, /^\d{4}-\d{2}-\d{2}$/);
  return { report, refundDay, submit: report.getByRole("button", { name: "Simpan pengembalian" }) };
}

export const raceRefunds = rehearsalStep(async fixture => {
  const pages = [fixture.page, fixture.secondPage];
  assert.notEqual(pages[0].context(), pages[1].context());
  const forms = await Promise.all(pages.map(page => fillRefund({ ...fixture, page })));

  // Each submission fits the Rp350,000 receipt, but only one covers the surplus.
  // Pause the real requests until both browsers have submitted their independent drafts.
  const isAction = request => request.method() === "POST" && request.headers()["next-action"] &&
    new URL(request.url()).pathname === "/admin/reports";
  const pending = pages.map(() => Promise.withResolvers());
  const handlers = pending.map(({ resolve }) => route => {
    if (!isAction(route.request())) return route.continue();
    resolve(route);
  });
  const pattern = "**/admin/reports*";
  await Promise.all(pages.map((page, i) => page.route(pattern, handlers[i])));
  let requestIds;
  const timeout = setTimeout(() => pending.forEach(item => item.reject(new Error("Both refund requests must reach the server"))), 30000);
  try {
    const [routes] = await Promise.all([
      Promise.all(pending.map(item => item.promise)),
      Promise.all(forms.map(form => form.submit.click())),
    ]);
    requestIds = routes.map(route => route.request().postData()?.match(/"requestId"\s*:\s*"([a-f0-9-]{36})"/i)?.[1]);
    await Promise.all(routes.map(route => route.continue()));
    assert.ok(requestIds.every(Boolean), "Expected a refund request ID");
    assert.equal(new Set(requestIds).size, 2);
  } finally {
    clearTimeout(timeout);
    await Promise.all(pages.map((page, i) => page.unroute(pattern, handlers[i])));
  }

  const conflicts = pages.map(page => page.getByRole("alert").filter({ hasText: /Saldo reservasi berubah/ }));
  await Promise.all(pages.map((page, i) => {
    const saved = page.getByRole("region", { name: "Rincian pengembalian" }).getByText(reason, { exact: true });
    return conflicts[i].or(saved).first().waitFor();
  }));
  const rejected = await Promise.all(conflicts.map(alert => alert.isVisible()));
  assert.equal(rejected.filter(Boolean).length, 1, "Exactly one session must see a stale balance");
  const winner = rejected.indexOf(false);
  const loser = rejected.indexOf(true);
  await checkRefund({ ...fixture, page: pages[winner] }, forms[winner].report);
  await capture(pages[loser], "saldo-berubah-desktop", true);
  await pages[loser].getByRole("button", { name: "Lihat saldo terbaru" }).click();
  await conflicts[loser].waitFor({ state: "hidden" });
  await checkRefund({ ...fixture, page: pages[loser] }, forms[loser].report);
  return { refundDay: forms[winner].refundDay, requestId: requestIds[winner] };
});

async function checkClosedDetail(detail) {
  await checkBalance(detail, true);
  const review = detail.getByRole("status").filter({ hasText: "Peninjauan ditutup" });
  await review.getByText(note, { exact: true }).scrollIntoViewIfNeeded();
  assert.match(await review.innerText(), /Kasir Simulasi/);
  assert.equal(await detail.getByRole("button", { name: "Tutup peninjauan" }).count(), 0);
}

export const closeOverpayment = rehearsalStep(async fixture => {
  const { page, notify, onClosed } = fixture;
  const detail = await openBooking(fixture, true);
  await checkBalance(detail, false);
  const close = detail.getByRole("button", { name: "Tutup peninjauan" });
  await checkPatient(fixture, false);
  if (!fixture.concurrentRefund) {
    const hint = detail.getByText("Periksa status Midtrans untuk memverifikasi pembayaran ini.", { exact: true });
    await hint.scrollIntoViewIfNeeded();
    assert.equal(await close.count(), 0);
    await capture(page, "periksa-midtrans-desktop");
    await detail.getByRole("button", { name: "Cek status Midtrans", exact: true }).click();
    await detail.getByText("Pembayaran Midtrans terverifikasi.", { exact: true }).waitFor();
    await checkBalance(detail, false);
  }
  assert.equal(await close.isDisabled(), true);
  await detail.getByLabel("Catatan peninjauan").fill(note);
  await close.click();
  await checkClosedDetail(detail);
  await capture(page, "ditutup-desktop");
  await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.getByText("0 reservasi", { exact: true }).waitFor();
  await onClosed();
  await Promise.all([notify(), notify(), notify()]);
  await page.reload();
  await page.getByText("0 reservasi", { exact: true }).waitFor();
  await checkClosedDetail(await openBooking(fixture, false));
});

export const verifyClosedOverpayment = rehearsalStep(async fixture => {
  await checkClosedDetail(await openBooking(fixture, false));
  await checkPatient(fixture, true);
  await checkRefund(fixture, await openReport(fixture));
  await capture(fixture.page, "laporan-desktop", true);
});
