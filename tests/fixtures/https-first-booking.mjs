import assert from "node:assert/strict";

const serviceName = "Konsultasi pertama";
const patientName = "Pasien Simulasi";
const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

function detailValue(section, label) {
  return section.getByText(label, { exact: true }).locator("..").locator("dd");
}

function privateAddress(href, origin) {
  assert.ok(href && URL.canParse(href), "The confirmation must provide an absolute private URL");
  const link = new URL(href);
  assert.ok(link.protocol === "https:" && link.origin === origin && !link.username && !link.password &&
    /^\/booking\/manage\/[^/]+$/.test(link.pathname) && !link.search && !link.hash, "Expected a private link on the clinic's HTTPS origin");
  return link.href;
}

export async function bookFirstVisit(browser, origin, owner) {
  assert.ok(new URL(origin).protocol === "https:", "Use the HTTPS clinic origin");
  // A date two days ahead is still in the future on both sides of midnight.
  const target = new Date();
  target.setUTCDate(target.getUTCDate() + 2);
  const date = target.toISOString().slice(0, 10);
  const weekday = new Intl.DateTimeFormat("id-ID", { weekday: "long", timeZone: "UTC" }).format(target);
  const dateLabel = new Intl.DateTimeFormat("id-ID", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  }).format(target);
  const staff = await browser.newContext({ locale: "id-ID", viewport: { width: 1440, height: 960 } });
  try {
    const page = await staff.newPage();
    await page.goto(origin + "/login");
    assert.ok(await page.evaluate(expected => isSecureContext && location.origin === expected, origin), "Owner login must use the clinic HTTPS origin");
    await page.getByLabel("Email", { exact: true }).fill(owner.email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    const guide = page.getByRole("region", { name: "Siap menerima reservasi" });
    const dashboard = page.getByRole("navigation", { name: "Navigasi admin" }).getByRole("link", { name: "Dashboard" });
    await guide.getByRole("link", { name: "Tambah layanan" }).click();
    await page.getByRole("button", { name: /^Tambah layanan$/i }).click();
    const dialog = page.getByRole("dialog", { name: "Tambah layanan" });
    await dialog.getByRole("textbox", { name: /nama layanan/i }).fill(serviceName);
    await dialog.getByLabel("Durasi (menit)").fill("30");
    await dialog.getByRole("button", { name: /simpan layanan/i }).click();
    await dialog.waitFor({ state: "hidden" });
    await dashboard.click();
    await guide.getByRole("link", { name: "Atur jam praktik" }).click();
    await page.getByRole("button", { name: "Tambah sesi " + weekday }).click();
    await page.getByLabel(weekday + " mulai, sesi 1").fill("09:00");
    await page.getByLabel(weekday + " selesai, sesi 1").fill("11:00");
    await page.getByRole("button", { name: "Simpan Jadwal" }).click();
    await page.getByText("Jadwal berhasil disimpan!", { exact: true }).waitFor();
    await dashboard.click();
    const preview = guide.getByRole("link", { name: "Coba sebagai pasien" });
    await preview.waitFor();
    assert.equal(new URL(await preview.getAttribute("href"), origin).href, origin + "/");
  } finally { await staff.close(); }

  const patient = await browser.newContext({ ...mobile, locale: "id-ID" });
  try {
    const page = await patient.newPage();
    await page.goto(origin + "/");
    await page.getByRole("button", { name: /Konsultasi pertama/ }).click();
    await page.getByRole("button", { name: "Pilih jadwal", exact: true }).click();
    const slot = page.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button").first();
    const time = await slot.locator("strong").innerText();
    assert.equal(time, "09:00");
    await slot.click();
    await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
    assert.equal(await page.locator('input[name="date"]').inputValue(), date);
    const appointment = page.getByRole("region", { name: "Janji yang dipilih" });
    await appointment.getByText(owner.name, { exact: true }).waitFor();
    assert.equal(await detailValue(page.getByLabel("Rincian biaya sebelum konfirmasi"), "Total").innerText(), "Gratis");
    await page.getByLabel("Nama lengkap").fill(patientName);
    await page.getByLabel("Nomor WhatsApp").fill("080000000000");
    await page.getByRole("button", { name: "Konfirmasi reservasi" }).click();
    await page.getByRole("heading", { name: "Reservasi tercatat.", exact: true }).waitFor();
    const summary = page.getByRole("region", { name: "Ringkasan reservasi" });
    await summary.getByRole("heading", { name: serviceName, exact: true }).waitFor();
    assert.equal(await detailValue(summary, "Tanggal").innerText(), dateLabel);
    const [start, timezone] = (await detailValue(summary, "Waktu").innerText()).split(" ");
    assert.equal(start, time);
    assert.equal(timezone, "Asia/Jakarta");
    const href = await summary.getByRole("link", { name: "Kelola Reservasi Anda" }).getAttribute("href");
    const visit = { patientName, providerName: owner.name, serviceName, date, dateLabel, time, timezone };
    Object.defineProperty(visit, "manageUrl", { value: privateAddress(href, origin) });
    return visit;
  } finally { await patient.close(); }
}

export async function verifyPrivateVisit(browser, origin, visit) {
  const href = privateAddress(visit.manageUrl, origin);
  const context = await browser.newContext({ ...mobile, locale: "id-ID", serviceWorkers: "block" });
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    const response = await page.goto(href).catch(() => null);
    assert.ok(response?.status() === 200 && page.url() === href, "The private HTTPS link must open without a redirect or sign-in");
    assert.ok(await page.evaluate(() => isSecureContext), "Expected a trusted secure context");
    await page.getByRole("heading", { name: "Reservasi Anda.", exact: true }).waitFor();
    const detail = page.getByRole("region", { name: "Detail reservasi" });
    await detail.getByRole("heading", { name: visit.serviceName, exact: true }).waitFor();
    assert.equal(await detailValue(detail, "Nama pasien").innerText(), visit.patientName);
    assert.equal(await detailValue(detail, "Praktisi").innerText(), visit.providerName);
    assert.equal(await detail.locator("time").getAttribute("datetime"), visit.date);
    await detail.getByText(visit.dateLabel, { exact: true }).waitFor();
    await detail.getByText(visit.time + " – 09:30 " + visit.timezone, { exact: true }).waitFor();
    assert.equal(await detailValue(detail, "Durasi").innerText(), "30 menit");
  } finally { await context.close(); }
}
