import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { clinicDocker } from "./fixtures/clinic-docker.mjs";
import { clinicHttps } from "./fixtures/clinic-https.mjs";
import { verifyPrivateVisit } from "./fixtures/https-first-booking.mjs";
import { prepareOverpayment, raceRefunds, closeOverpayment, verifyClosedOverpayment } from "./fixtures/upgrade-overpayment.mjs";
import { seriesId, seriesPatient, contactPatient, prepareWeeklyVisits, weeklyLedger, verifyRecoveredDesk } from "./fixtures/recovery-weekly.mjs";

const bookingId = "recovery-booking";
const patientName = "Pasien Simulasi";
const expiredId = "recovery-expired";
const expiredName = "Ayu Simulasi";
const expiredToken = randomUUID();
const expiredNote = "Bukti pengembalian DP sesuai mutasi rekening.";
const owner = { organization: "Klinik Pemulihan", name: "Kasir Simulasi", role: "OWNER",
  email: "owner@example.invalid", password: randomUUID() };
const desk = { role: "RECEPTIONIST", email: "desk@example.invalid", password: randomUUID() };

async function prepare(t, directory) {
  const https = await clinicHttps(t, directory);
  const options = { authSecret: randomUUID(), override: join(directory, "midtrans.json") };
  const mock = fileURLToPath(new URL("./fixtures/upgrade-midtrans.cjs", import.meta.url));
  await writeFile(options.override, JSON.stringify({
    services: { app: {
      configs: [{ source: "gateway", target: "/tmp/upgrade-midtrans.cjs" }],
      environment: { NODE_OPTIONS: "--require=/tmp/upgrade-midtrans.cjs", NEXCAL_TEST_MIDTRANS_BOOKING: bookingId,
        NEXCAL_TEST_MIDTRANS_OVERPAYMENT: expiredId, NEXCAL_TEST_MIDTRANS_SERIES: seriesId },
    } },
    configs: { gateway: { file: mock } },
  }));
  const source = await clinicDocker(t, directory, https.origin, options);
  const target = await clinicDocker(t, directory, https.origin, options);
  assert.equal(target.expectedImage, source.expectedImage);
  return { ...https, source, target };
}

// Seed three unpaid visits and one person waiting for a slot that has just opened.
// All money and contact activity must come from the running application.
function seed({ compose }, origin) {
  compose(["exec", "-T", "app", "node", "prisma/first-owner.mjs", "--stdin"], JSON.stringify(owner));
  const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const serviceName = "Konsultasi Simulasi";
  const providerName = "Dr. Simulasi";
  const data = JSON.stringify({ bookingId, patientName, date, desk, providerName, serviceName, expiredId, expiredName,
    expiredToken, seriesId, seriesPatient, contactPatient });
  const token = compose(["exec", "-T", "app", "node", "-"], `
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    const { bookingId, patientName, date, desk, providerName, serviceName, expiredId, expiredName, expiredToken,
      seriesId, seriesPatient, contactPatient } = ` + data + `;
    (async () => {
      const org = await db.organization.findFirstOrThrow();
      await db.organization.update({ where: { id: org.id }, data: {
        midtransServerKey: "SB-Mid-server-upgrade-fixture", midtransSignatureSecretKey: "upgrade-signature-fixture",
      } });
      await db.user.create({ data: { organizationId: org.id, role: desk.role, email: desk.email, name: "Resepsionis Simulasi",
        hashedPassword: await require("bcryptjs").hash(desk.password, 4) } });
      const doctor = await db.user.create({ data: { organizationId: org.id, role: "STAFF", name: providerName,
        email: "doctor@example.invalid", hashedPassword: "unused" } });
      const service = await db.serviceType.create({ data: { userId: doctor.id, name: serviceName, duration: 30,
        price: 350000, dpPercentage: 50 } });
      const startTime = new Date(date + "T09:00:00+07:00");
      await db.schedule.createMany({ data: [0, 1].map(offset => ({
        userId: doctor.id, dayOfWeek: (startTime.getDay() + offset) % 7, startTime: "09:00", endTime: "12:00",
      })) });
      // The proposed day after week five is closed. Its existing appointment must stay put until cancellation.
      await db.dateOverride.create({ data: { userId: doctor.id, isBlocked: true,
        date: new Date(Date.parse(date) + 36 * 86400000) } });
      const slot = { userId: doctor.id, serviceTypeId: service.id, date: new Date(date), startTime,
        endTime: new Date(+startTime + 1800000), totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" };
      await db.booking.create({ data: { ...slot, id: expiredId, patientName: expiredName, patientPhone: "0000000001",
        managementToken: expiredToken, paymentDueAt: new Date(Date.now() - 60000) } });
      // Loading the private portal runs the real expiry sweep before the replacement takes the slot.
      const response = await fetch("http://127.0.0.1:3000/booking/manage/" + expiredToken, { redirect: "error" });
      await response.text();
      const expired = await db.booking.findUniqueOrThrow({ where: { id: expiredId } });
      if (!response.ok || expired.status !== "CANCELLED" || expired.paymentStatus !== "FAILED" || !expired.paymentExpiredAt) {
        throw Error("Expected the unpaid hold to expire");
      }
      const visit = await db.booking.create({ data: { ...slot, id: bookingId, status: "CONFIRMED",
        patientName, patientPhone: "0000000000" } });
      await db.booking.create({ data: { ...slot, id: seriesId, patientName: seriesPatient, patientPhone: "0000000002",
        startTime: new Date(+startTime + 3600000), endTime: new Date(+startTime + 5400000) } });
      await db.waitlistEntry.create({ data: { id: "recovery-contact", organizationId: org.id, serviceTypeId: service.id,
        patientName: contactPatient, patientPhone: "+6281200000122", startTime: new Date(date + "T11:30:00+07:00") } });
      console.log(visit.managementToken);
    })().finally(() => db.$disconnect());
  `);
  assert.ok(token);
  const dateLabel = new Intl.DateTimeFormat("id-ID", { dateStyle: "full", timeZone: "UTC" }).format(new Date(date));
  return { date, dateLabel, serviceName, providerName, patientName, time: "09:00", timezone: "Asia/Jakarta",
    token, manageUrl: origin + "/booking/manage/" + encodeURIComponent(token) };
}

async function login(browser, origin, account) {
  const page = await browser.newPage({ locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
  await page.goto(origin + "/login");
  await page.getByLabel("Email", { exact: true }).fill(account.email);
  await page.getByLabel("Kata sandi", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  if (account.role === "OWNER") {
    await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  } else {
    await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).waitFor();
  }
  const user = await page.evaluate(async () => (await (await fetch("/api/auth/session")).json()).user);
  assert.deepEqual([user.email, user.role], [account.email, account.role]);
  return page;
}

function settlement(origin, ca, id) {
  const order = "NEXCAL-" + id;
  const signature = createHash("sha512").update(order + "200175000.00upgrade-signature-fixture").digest("hex");
  const body = JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00", signature_key: signature });
  return async () => {
    const response = await new Promise((resolve, reject) => {
      const client = request(origin + "/api/payment/callback", {
        method: "POST", ca, family: 4, agent: false, headers: { "content-type": "application/json" },
        lookup: (_, options, done) => done(null, "127.0.0.1", 4), signal: AbortSignal.timeout(15000),
      }, resolve);
      client.on("error", reject).end(body);
    });
    let result = "";
    for await (const chunk of response.setEncoding("utf8")) result += chunk;
    assert.equal(response.statusCode, 200, "Signed Midtrans settlement acknowledgement");
    assert.equal(JSON.parse(result).status, "ok");
  };
}

function ledger({ sql }) {
  const state = JSON.parse(sql(`SELECT json_build_object(
    'booking', (SELECT row_to_json(b) FROM
      (SELECT id, status, payment_status, midtrans_review_reason, total_price FROM bookings WHERE id = '${bookingId}') b),
    'receipts', (SELECT json_agg(r ORDER BY source) FROM payment_receipts r WHERE r.booking_id = '${bookingId}'),
    'refunds', (SELECT json_agg(f) FROM payment_refunds f JOIN payment_receipts r ON r.id = f.receipt_id WHERE r.booking_id = '${bookingId}'),
    'reviews', (SELECT json_agg(v) FROM overpayment_reviews v),
    'owner', (SELECT id FROM users WHERE role = 'OWNER'))`));
  const { booking, receipts, refunds, reviews } = state;
  assert.deepEqual(booking, { id: bookingId, status: "CONFIRMED", payment_status: "PAID",
    midtrans_review_reason: null, total_price: 350000 });
  assert.deepEqual(receipts.map(r => [r.booking_id, r.source, r.amount, r.cashier_method]),
    [[bookingId, "MANUAL", 350000, "CASH"], [bookingId, "MIDTRANS", 175000, null]]);
  assert.ok(receipts.every(r => r.received_at));
  assert.deepEqual(refunds.map(f => [f.receipt_id, f.amount, f.method]), [[receipts[0].id, 175000, "BANK_TRANSFER"]]);
  assert.deepEqual(reviews.map(v => [v.booking_id, v.reviewed_by_id, v.gross, v.refunded]), [[bookingId, state.owner, 525000, 175000]]);
  assert.ok(reviews[0].reviewed_at && reviews[0].note.trim());
  const gross = receipts.reduce((sum, r) => sum + r.amount, 0);
  const net = gross - refunds[0].amount;
  const excess = net - booking.total_price;
  assert.deepEqual([gross, net, excess], [525000, 350000, 0]);
  return { ...state, gross, net, excess };
}

function expiredLedger({ sql }) {
  const state = JSON.parse(sql(`SELECT json_build_object(
    'booking', (SELECT row_to_json(b) FROM
      (SELECT id, status, payment_status, midtrans_review_reason, payment_expired_at, total_price, dp_amount,
        user_id, service_type_id, start_time, end_time FROM bookings WHERE id = '${expiredId}') b),
    'occupants', (SELECT json_agg(b.id) FROM bookings b JOIN bookings e
      ON b.user_id = e.user_id AND b.start_time = e.start_time AND b.end_time = e.end_time
      WHERE e.id = '${expiredId}' AND b.status IN ('PENDING','CONFIRMED')),
    'receipts', (SELECT json_agg(r) FROM payment_receipts r WHERE r.booking_id = '${expiredId}'),
    'refunds', (SELECT json_agg(f) FROM payment_refunds f JOIN payment_receipts r ON r.id = f.receipt_id WHERE r.booking_id = '${expiredId}'),
    'reviews', (SELECT json_agg(v) FROM expired_deposit_reviews v),
    'owner', (SELECT id FROM users WHERE role = 'OWNER'),
    'visits', (SELECT count(*) FROM bookings))`));
  const { booking, receipts, refunds, reviews } = state;
  assert.equal(state.visits, 9); // Two reviewed visits, a paid source and six weekly appointments.
  assert.deepEqual(state.occupants, [bookingId]);
  assert.ok(booking.payment_expired_at);
  assert.deepEqual([booking.status, booking.payment_status, booking.midtrans_review_reason, booking.total_price, booking.dp_amount],
    ["CANCELLED", "REFUNDED", null, 350000, 175000]);
  assert.deepEqual(receipts.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  assert.ok(receipts[0].received_at);
  assert.deepEqual(refunds.map(f => [f.receipt_id, f.amount, f.method]), [[receipts[0].id, 175000, "BANK_TRANSFER"]]);
  assert.deepEqual(reviews.map(v => [v.booking_id, v.reviewed_by_id, v.reviewed_by_name, v.note, v.amount]),
    [[expiredId, state.owner, owner.name, expiredNote, 175000]]);
  assert.ok(reviews[0].reviewed_at);
  const net = receipts[0].amount - refunds[0].amount;
  assert.equal(net, 0);
  return { ...state, net };
}

async function closeExpiredVisit(page, origin) {
  await page.goto(origin + "/admin/reports?booking=" + expiredId);
  const report = page.getByRole("region", { name: "Saldo reservasi" });
  const reason = "DP masuk sesudah jadwal diberikan kepada pasien lain.";
  await report.getByText("Catat pengembalian dana", { exact: true }).click();
  await report.getByLabel("Jumlah pengembalian").fill("175000");
  await report.getByLabel("Cara pengembalian").selectOption("BANK_TRANSFER");
  await report.getByLabel("Alasan pengembalian").fill(reason);
  await report.getByRole("button", { name: "Simpan pengembalian" }).click();
  await page.getByRole("region", { name: "Rincian pengembalian" }).getByText(reason, { exact: true }).waitFor();
  await page.goto(origin + "/admin/bookings?payment=REVIEW");
  await page.getByRole("button", { name: "Detail reservasi " + expiredName, exact: true }).click();
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  await detail.getByLabel("Catatan peninjauan").fill(expiredNote);
  await detail.getByRole("button", { name: "Tutup peninjauan" }).click();
  await detail.getByText(expiredNote, { exact: true }).waitFor();
}

async function verifyExpiredVisit(browser, origin) {
  const patient = await browser.newPage({ locale: "id-ID", viewport: { width: 390, height: 844 } });
  try {
    await patient.goto(origin + "/booking/manage/" + expiredToken);
    await patient.getByText("Dibatalkan", { exact: true }).waitFor();
    const summary = patient.getByRole("complementary", { name: "Informasi pembayaran" });
    await summary.getByText("Dikembalikan", { exact: true }).waitFor();
    const net = summary.getByText("Penerimaan bersih", { exact: true }).locator("..").locator("dd");
    assert.equal((await net.innerText()).replace(/\s/g, ""), "Rp0");
    assert.equal(await summary.getByRole("link", { name: /Bayar/ }).count(), 0);
    const html = await patient.content();
    for (const privateValue of [patientName, expiredNote]) assert.equal(html.includes(privateValue), false);
  } finally { await patient.close(); }
}

function reminderState({ sql }) {
  return sql(`SELECT b.status, b.whatsapp_reminder_opt_in, r.status, r.failure_reason, r.attempts
    FROM bookings b JOIN booking_reminders r ON r.booking_id = b.id WHERE b.id = '${bookingId}'`);
}

function lifecycleJobs({ sql }) {
  return JSON.parse(sql("SELECT json_agg(j ORDER BY j.booking_id, j.channel) FROM booking_lifecycle_jobs j"));
}

function prepareMessages(source) {
  // Delivery stays disabled. Exercise the actual consent and scheduling triggers, with no live gateway.
  source.sql(`UPDATE organizations SET whatsapp_reminders_enabled = true, multiwa_url = 'http://127.0.0.1:1',
      multiwa_session_id = 'recovery', multiwa_api_key = 'recovery';
    UPDATE bookings SET whatsapp_reminder_opt_in = true WHERE id = '${bookingId}';
    UPDATE booking_lifecycle_jobs SET state = 'done' WHERE booking_id = '${seriesId}' AND channel = 'whatsapp'`);
  assert.equal(reminderState(source), "CONFIRMED|t|SCHEDULED||0");
  const jobs = lifecycleJobs(source);
  assert.ok(jobs.some(j => j.channel === "calendar"));
  assert.ok(jobs.some(j => j.channel === "whatsapp" && j.state === "done"));
  assert.ok(jobs.some(j => j.channel === "whatsapp" && j.state === "pending"));
  // A restore must leave completed deliveries and all calendar work untouched.
  return jobs.map(j => j.channel === "whatsapp" && j.kind !== "skip" && j.state === "pending"
    ? { ...j, state: "attention", reason: "restore_review" } : j);
}

async function backup(source, directory) {
  const root = join(directory, "copies");
  const args = ["scripts/backup.sh", root, ...source.args.slice(1)].map(s => s.replaceAll("\\", "/"));
  execFileSync("sh", args, { stdio: "pipe", env: { ...source.env, MSYS_NO_PATHCONV: "1" }, timeout: 90000 });
  const copies = await readdir(root);
  assert.equal(copies.length, 1);
  return join(root, copies[0]);
}

async function restore(target, archive) {
  const manifest = await readFile(join(archive, "SHA256SUMS"), "utf8");
  const dump = await readFile(join(archive, "clinic.dump"));
  const started = await readFile(join(archive, "backup-started-at.utc"));
  const history = await readFile(join(archive, "series-history.v1"), "utf8");
  assert.match(history, /^4 [0-9a-f]{64}\n$/);
  const operations = await readFile(join(archive, "operations-history.v1"), "utf8");
  const midtrans = await readFile(join(archive, "midtrans-history.v1"), "utf8");
  assert.match(midtrans, /^0 [0-9a-f]{64}\n$/);
  assert.match(operations, /^0 [0-9a-f]{64} 0 [0-9a-f]{64}\n$/);
  const digest = data => createHash("sha256").update(data).digest("hex");
  assert.deepEqual(manifest.trim().replaceAll(" *", "  ").split(/\r?\n/), [
    digest(dump) + "  clinic.dump", digest(started) + "  backup-started-at.utc", digest(history) + "  series-history.v1",
    digest(operations) + "  operations-history.v1",
    digest(midtrans) + "  midtrans-history.v1",
  ]);
  target.compose(["exec", "-T", "db", "pg_restore", "--exit-on-error", "--single-transaction",
    "--no-owner", "--no-privileges", "-U", "clinic", "-d", "clinic"], dump);
}

function startApp(clinic, setUpstream) {
  clinic.up();
  const app = clinic.compose(["ps", "-q", "app"]);
  assert.equal(clinic.docker(["inspect", "-f", "{{.Image}}", app]), clinic.expectedImage);
  setUpstream(clinic.locateUpstream());
}

async function verifyDashboard(page, receipts) {
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Penerimaan bruto", exact: true }) });
  // A rehearsal can cross midnight at the end of a month in Jakarta.
  const month = await card.locator("time").getAttribute("datetime");
  assert.match(month, /^\d{4}-\d{2}$/);
  const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit" });
  const gross = receipts.filter(r => calendar.format(new Date(r.received_at + "Z")) === month)
    .reduce((sum, r) => sum + r.amount, 0);
  assert.equal((await card.locator(":scope > strong").innerText()).replace(/\s/g, ""), "Rp" + gross.toLocaleString("id-ID"));
}

test("payment reviews, waitlist ownership and series change history survive clinic loss and signed retries on fresh HTTPS",
  { timeout: 360000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), "nexcal-recovery-"));
    let setup;
    try {
      setup = await prepare(t, directory);
    } finally {
      t.after(() => rm(directory, { recursive: true, force: true }));
    }
    const { browser, origin, setUpstream, cert, source, target } = setup;
    startApp(source, setUpstream);
    const original = source.identifyDb();
    const visit = seed(source, origin);
    const ca = await readFile(cert);
    const notify = settlement(origin, ca, bookingId);
    const notifyExpired = settlement(origin, ca, expiredId);
    const notifySeries = settlement(origin, ca, seriesId);
    const fixture = { origin, bookingId, patientName, token: visit.token, concurrentRefund: true, notify };
    try {
      const page = await login(browser, origin, owner);
      await prepareOverpayment({ ...fixture, page });
      const secondPage = await login(browser, origin, owner);
      const { refundDay } = await raceRefunds({ ...fixture, page, secondPage });
      await secondPage.close();
      fixture.refundDay = refundDay;
      let baseline;
      await closeOverpayment({ ...fixture, page, onClosed() { baseline = ledger(source); } });
      await notifyExpired();
      await closeExpiredVisit(page, origin);
      await notifySeries();
      const weekly = await prepareWeeklyVisits(page, origin, source, visit.date);
      const expired = expiredLedger(source);
      assert.deepEqual(ledger(source), baseline);
      await verifyPrivateVisit(browser, origin, visit);
      await verifyExpiredVisit(browser, origin);
      await page.close();
      const recoveredJobs = prepareMessages(source);
      const archive = await backup(source, directory);
      // The snapshot predates the patient's withdrawal and the final message acknowledgements.
      source.sql(`UPDATE bookings SET whatsapp_reminder_opt_in = false WHERE id = '${bookingId}';
        UPDATE booking_lifecycle_jobs SET state = 'done' WHERE channel = 'whatsapp' AND state = 'pending'`);
      assert.equal(reminderState(source), "CONFIRMED|f|CANCELLED||0");
      setUpstream(null);
      source.down();
      assert.equal(source.compose(["ps", "-a", "-q"]), "");
      t.diagnostic("Klinik asal dimatikan setelah cadangan dibuat. Kedua kontainer sudah dihapus.");

      target.up("db");
      const fresh = target.identifyDb();
      assert.notEqual(fresh.container, original.container);
      assert.notEqual(fresh.volume, original.volume);
      assert.equal(target.sql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"), "0");
      await restore(target, archive);
      assert.equal(target.sql("SELECT to_regclass('public.bookings') IS NOT NULL"), "t", "The backup must restore the booking table");
      assert.deepEqual(ledger(target), baseline);
      assert.deepEqual(expiredLedger(target), expired);
      assert.deepEqual(weeklyLedger(target), weekly);
      t.diagnostic("Dua pemindahan dan dua pembatalan seri dipulihkan dengan identitas, persetujuan dan alasan yang sama.");
      assert.equal(reminderState(target), "CONFIRMED|t|SCHEDULED||0");
      startApp(target, setUpstream);
      assert.equal(reminderState(target), "CONFIRMED|f|FAILED|restore_review|0");
      assert.deepEqual(lifecycleJobs(target), recoveredJobs);
      // A normal restart must not quarantine work created AFTER recovery.
      target.sql(`SELECT queue_booking_change('${bookingId}', 'whatsapp', 'confirmed')`);
      const restartedJobs = lifecycleJobs(target);
      assert.ok(restartedJobs.some(j => j.booking_id === bookingId && j.channel === "whatsapp" && j.state === "pending"));
      target.compose(["stop", "app"]);
      startApp(target, setUpstream);
      assert.deepEqual(lifecycleJobs(target), restartedJobs);
      assert.equal(reminderState(target), "CONFIRMED|f|FAILED|restore_review|0");
      t.diagnostic("Pengingat dan pesan WhatsApp lama ditahan. Pesan baru tetap terjadwal setelah aplikasi dimulai ulang.");
      assert.deepEqual(target.identifyDb(), fresh);
      t.diagnostic("PostgreSQL 16 baru dipulihkan dari arsip terverifikasi. Lima kuitansi, dua pengembalian dan kedua riwayat penutupan sesuai.");
      const restored = await login(browser, origin, owner);
      const receptionist = await login(browser, origin, desk);
      await receptionist.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await receptionist.getByRole("dialog", { name: "Detail reservasi" }).getByText("Lunas", { exact: true }).waitFor();
      await verifyPrivateVisit(browser, origin, visit);
      assert.deepEqual(ledger(target), baseline);
      assert.deepEqual(expiredLedger(target), expired);
      assert.deepEqual(weeklyLedger(target), weekly);
      await Promise.all([notify(), notify(), notifyExpired(), notifyExpired(), notifySeries(), notifySeries()]);
      await restored.reload();
      await verifyDashboard(restored, [...baseline.receipts, ...expired.receipts, ...weekly.receipts]);
      await verifyRecoveredDesk(receptionist, origin, visit.date, { page: restored, name: owner.name }, weekly);
      await verifyClosedOverpayment({ ...fixture, page: restored });
      await verifyExpiredVisit(browser, origin);
      await restored.goto(origin + "/admin/bookings?payment=REVIEW");
      await restored.getByText("0 reservasi", { exact: true }).waitFor();
      const final = ledger(target);
      const finalExpired = expiredLedger(target);
      assert.deepEqual(final, baseline);
      assert.deepEqual(finalExpired, expired);
      assert.deepEqual(weeklyLedger(target), weekly);
      assert.equal(reminderState(target), "CONFIRMED|f|FAILED|restore_review|0");
      assert.deepEqual(lifecycleJobs(target), restartedJobs);
      t.diagnostic("Riwayat seri terbaca oleh resepsionis. Setelah webhook ulang, dua kuitansi awal tetap sama dan lunas Rp350.000.");
      await restored.goto(origin + "/admin/waitlist");
      const originalDesk = restored.getByRole("region", { name: "Antrean pasien" })
        .getByRole("listitem").filter({ hasText: contactPatient });
      await originalDesk.getByRole("button", { name: "Telepon pasien", exact: true }).waitFor();
      // Advance only the synthetic contact's timeline. Recovery must not renew the lease.
      target.sql(`UPDATE waitlist_events SET created_at = created_at - interval '16 minutes',
        expires_at = expires_at - interval '16 minutes' WHERE entry_id = 'recovery-contact'`);
      await receptionist.goto(origin + "/admin/waitlist");
      const contact = receptionist.getByRole("region", { name: "Antrean pasien" })
        .getByRole("listitem").filter({ hasText: contactPatient });
      await contact.getByRole("button", { name: "Ambil alih", exact: true }).click();
      await contact.getByRole("button", { name: "Telepon pasien", exact: true }).waitFor();
      // Keep the original screen open. The production image must sync without a manual refresh.
      const handover = Date.now();
      await originalDesk.getByText("Ditangani Resepsionis Simulasi", { exact: true }).waitFor({ timeout: 30_000 });
      assert.equal(await originalDesk.locator("button, a[href^='tel:']").count(), 0);
      t.diagnostic(`Penanganan tersinkron otomatis setelah pemulihan dalam ${Date.now() - handover} ms.`);
      assert.equal(target.sql(`SELECT count(*) FROM waitlist_entries w
        JOIN waitlist_events e ON e.id = w.last_event_id AND e.entry_id = w.id
        JOIN users u ON e.actor_id = u.id WHERE w.id = 'recovery-contact' AND e.kind = 'TAKEN_OVER'
        AND u.role = 'RECEPTIONIST' AND e.expires_at = e.created_at + interval '15 minutes'`), "1");
      assert.equal(target.sql("SELECT count(*) FROM waitlist_events WHERE entry_id = 'recovery-contact'"), "3");
      assert.equal(target.sql("SELECT count(*) FROM waitlist_entries"), "3");
      assert.equal(target.sql("SELECT count(*) FROM payment_receipts"), "5");
      await receptionist.close();
      t.diagnostic("Setelah tenggat simulasi lewat, resepsionis mengambil alih sekali. Antrean dan kuitansi tetap utuh.");
      t.diagnostic("Login pemilik dan resepsionis, kedua tautan pasien, dan dua webhook ulang per pesanan berhasil.");
      t.diagnostic(JSON.stringify({ waitlist: weekly.queue.length, weeklyVisits: weekly.visits.length,
        openSlotContact: weekly.events.map(event => event.kind), otherDeskBlocked: true,
        seriesSource: seriesId, sourceReceipts: weekly.receipts.length, sourcePaid: weekly.source.total_price,
        patientMoved: 1, patientCancelled: 1, seriesMoves: weekly.changes.filter(c => c.action === "MOVE").length,
        seriesCancellations: weekly.changes.filter(c => c.action === "CANCEL").length, historyReadable: true, newReceipts: 0 }));
      t.diagnostic(JSON.stringify({ image: target.expectedImage, payment: final.booking.payment_status, closures: final.reviews.length,
        receipts: final.receipts.length, gross: final.gross, refunds: final.refunds.length,
        refunded: final.refunds[0].amount, net: final.net, excess: final.excess }));
      t.diagnostic(JSON.stringify({ expiredPayment: finalExpired.booking.payment_status, closures: finalExpired.reviews.length,
        receipts: finalExpired.receipts.length, gross: finalExpired.receipts[0].amount, refunds: finalExpired.refunds.length,
        refunded: finalExpired.refunds[0].amount, net: finalExpired.net, slotHolder: finalExpired.occupants[0] }));
    } catch (error) {
      let message = String(error.stack ?? error);
      for (const secret of [owner.password, desk.password, visit.token, expiredToken]) message = message.replaceAll(secret, "[private]");
      throw Error(message);
    }
  });
