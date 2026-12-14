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

async function checkRefund({ page, patientName }, report) {
  const refunds = page.getByRole("region", { name: "Rincian pengembalian" });
  await refunds.getByText(reason, { exact: true }).waitFor();
  const row = refunds.getByRole("row").filter({ hasText: patientName });
  assert.equal(await row.count(), 1);
  await row.getByRole("cell", { name: /^Midtrans\s*#/ }).waitFor();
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

  // The old booking view shows gross excess. Its report already tracks refunds.
  const detail = await openBooking(fixture, true);
  await detail.getByText("Perlu rekonsiliasi", { exact: true }).waitFor();
  await checkAmount(detail, "Penerimaan tercatat", 525000);
  await checkAmount(detail, "Kelebihan tercatat", 175000);
  const report = await openReport(fixture);
  await checkAmount(report, "Bruto", 525000);
  await checkAmount(report, "Dikembalikan", 0);
  await report.getByText("Catat pengembalian dana", { exact: true }).click();
  const select = report.getByLabel("Penerimaan asal");
  const options = select.locator("option");
  assert.equal(await options.count(), 2);
  assert.match(await options.filter({ hasText: "Tunai" }).innerText(), /Rp\s*350\.000/);
  const online = options.filter({ hasText: /^Midtrans.*Rp\s*175\.000/ });
  const receiptId = await online.getAttribute("value");
  assert.ok(receiptId);
  await select.selectOption(receiptId);
  await report.getByLabel("Jumlah pengembalian").fill("175000");
  await report.getByLabel("Cara pengembalian").selectOption("BANK_TRANSFER");
  await report.getByLabel("Alasan pengembalian").fill(reason);
  const refundDay = (await report.getByLabel(/Waktu pengembalian/).inputValue()).slice(0, 10);
  assert.match(refundDay, /^\d{4}-\d{2}-\d{2}$/);
  await report.getByRole("button", { name: "Simpan pengembalian" }).click();
  await checkRefund(fixture, report);
  return { refundDay };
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
  const hint = detail.getByText("Periksa status Midtrans untuk memverifikasi pembayaran ini.", { exact: true });
  await hint.scrollIntoViewIfNeeded();
  assert.equal(await close.count(), 0);
  await capture(page, "periksa-midtrans-desktop");
  await checkPatient(fixture, false);
  await detail.getByRole("button", { name: "Cek status Midtrans", exact: true }).click();
  await detail.getByText("Pembayaran Midtrans terverifikasi.", { exact: true }).waitFor();
  await checkBalance(detail, false);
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
