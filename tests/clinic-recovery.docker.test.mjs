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

const bookingId = "recovery-booking";
const patientName = "Pasien Simulasi";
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
      environment: { NODE_OPTIONS: "--require=/tmp/upgrade-midtrans.cjs", NEXCAL_TEST_MIDTRANS_BOOKING: bookingId },
    } },
    configs: { gateway: { file: mock } },
  }));
  const source = await clinicDocker(t, directory, https.origin, options);
  const target = await clinicDocker(t, directory, https.origin, options);
  assert.equal(target.expectedImage, source.expectedImage);
  return { ...https, source, target };
}

// Only credentials, a service and one unpaid visit are seeded. All ledger entries
// must be made by the running application via its actual UI and callback.
function seed({ compose }, origin) {
  compose(["exec", "-T", "app", "node", "prisma/first-owner.mjs", "--stdin"], JSON.stringify(owner));
  const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const serviceName = "Konsultasi Simulasi";
  const providerName = "Dr. Simulasi";
  const data = JSON.stringify({ bookingId, patientName, date, desk, providerName, serviceName });
  const token = compose(["exec", "-T", "app", "node", "-"], `
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    const { bookingId, patientName, date, desk, providerName, serviceName } = ` + data + `;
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
      const visit = await db.booking.create({ data: { id: bookingId, userId: doctor.id, serviceTypeId: service.id,
        date: new Date(date), startTime, endTime: new Date(+startTime + 1800000), status: "CONFIRMED",
        patientName, patientPhone: "0000000000", totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" } });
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

function settlement(origin, ca) {
  const order = "NEXCAL-" + bookingId;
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
      (SELECT id, status, payment_status, midtrans_review_reason, total_price FROM bookings) b),
    'receipts', (SELECT json_agg(r ORDER BY source) FROM payment_receipts r),
    'refunds', (SELECT json_agg(f) FROM payment_refunds f),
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
  const digest = data => createHash("sha256").update(data).digest("hex");
  assert.deepEqual(manifest.trim().replaceAll(" *", "  ").split(/\r?\n/), [
    digest(dump) + "  clinic.dump", digest(started) + "  backup-started-at.utc",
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

test("a closed overpayment survives loss of the clinic server and two signed retries on a fresh HTTPS deployment",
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
    const notify = settlement(origin, await readFile(cert));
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
      assert.deepEqual(ledger(source), baseline);
      await verifyPrivateVisit(browser, origin, visit);
      await page.close();
      const archive = await backup(source, directory);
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
      startApp(target, setUpstream);
      assert.deepEqual(target.identifyDb(), fresh);
      t.diagnostic("PostgreSQL 16 baru dipulihkan dari arsip terverifikasi. ID kedua kuitansi, pengembalian dan riwayat penutupan sesuai.");
      const restored = await login(browser, origin, owner);
      const receptionist = await login(browser, origin, desk);
      await receptionist.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await receptionist.getByRole("dialog", { name: "Detail reservasi" }).getByText("Lunas", { exact: true }).waitFor();
      await receptionist.close();
      await verifyPrivateVisit(browser, origin, visit);
      assert.deepEqual(ledger(target), baseline);
      await Promise.all([notify(), notify()]);
      await restored.reload();
      await verifyDashboard(restored, baseline.receipts);
      await verifyClosedOverpayment({ ...fixture, page: restored });
      const final = ledger(target);
      assert.deepEqual(final, baseline);
      t.diagnostic("Login pemilik dan resepsionis, tautan pasien, dan dua webhook ulang berhasil.");
      t.diagnostic(JSON.stringify({ image: target.expectedImage, payment: final.booking.payment_status, closures: final.reviews.length,
        receipts: final.receipts.length, gross: final.gross, refunds: final.refunds.length,
        refunded: final.refunds[0].amount, net: final.net, excess: final.excess }));
    } catch (error) {
      let message = String(error.stack ?? error);
      for (const secret of [owner.password, desk.password, visit.token]) message = message.replaceAll(secret, "[private]");
      throw Error(message);
    }
  });
