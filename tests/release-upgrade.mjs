import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const [fromImage, toImage] = process.argv.slice(2);
if (!fromImage || !toImage || fromImage === toImage) throw Error("Usage: node tests/release-upgrade.mjs FROM_IMAGE TO_IMAGE");
const root = fileURLToPath(new URL("../", import.meta.url));
const mock = fileURLToPath(new URL("./fixtures/upgrade-midtrans.cjs", import.meta.url));
const project = "nexcal-upgrade-" + randomUUID().slice(0, 8);
const directory = mkdtempSync(join(tmpdir(), project));
const openPort = createServer();
await new Promise((resolve, reject) => openPort.once("error", reject).listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + openPort.address().port;
await new Promise(resolve => openPort.close(resolve));
const envFile = join(directory, "config.env");
const testConfig = join(directory, "simulation.json");
writeFileSync(envFile, "", { mode: 0o600 });
writeFileSync(testConfig, JSON.stringify({ services: { app: {
  configs: [{ source: "upgrade_gateway", target: "/tmp/upgrade-midtrans.cjs" }],
  environment: { NODE_OPTIONS: "--require=/tmp/upgrade-midtrans.cjs" },
} }, configs: { upgrade_gateway: { file: mock } } }));
const env = { ...process.env, POSTGRES_USER: "upgrade", POSTGRES_DB: "upgrade", POSTGRES_PASSWORD: randomUUID(),
  AUTH_SECRET: randomUUID(), APP_PORT: new URL(origin).port, APP_BIND_ADDRESS: "127.0.0.1",
  NEXT_PUBLIC_APP_URL: origin, NEXCAL_TIMEZONE: "Asia/Jakarta", NEXCAL_IMAGE: fromImage,
  NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true" };
const composeArgs = ["compose", "--project-name", project, "--env-file", envFile, "-f", "docker-compose.prod.yml",
  "-f", "docker-compose.image.yml", "-f", testConfig];
const docker = (args, input) => execFileSync("docker", args, { cwd: root, env, input, encoding: "utf8" }).trim();
const compose = (args, input) => docker([...composeArgs, ...args], input);
const sql = statement => compose(["exec", "-T", "db", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "upgrade", "-d", "upgrade"], statement);
const appNode = (source, extra = []) => compose(["exec", "-T", ...extra, "app", "node", "-"], source);
const password = randomUUID();
const bookingId = "upgrade-booking";
const login = "owner@example.invalid";
const patient = "Pasien Simulasi Upgrade";
let browser;

function deployment() {
  const app = compose(["ps", "-q", "app"]);
  const db = compose(["ps", "-q", "db"]);
  return {
    imageId: docker(["inspect", "-f", "{{.Image}}", app]),
    version: appNode('console.log(require("./package.json").version)'),
    volume: docker(["inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}', db]),
    migrations: sql("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name").split(/\r?\n/),
  };
}

function snapshot() {
  assert.equal(sql("SELECT count(*) FROM bookings"), "1");
  const booking = JSON.parse(sql("SELECT row_to_json(b) FROM (SELECT id,status,payment_status,total_price,dp_amount,date,start_time,end_time FROM bookings) b"));
  const receipts = JSON.parse(sql("SELECT json_agg(r ORDER BY r.source) FROM (SELECT id,booking_id,source,amount,received_at FROM payment_receipts) r"));
  assert.deepEqual([booking.id, booking.status, booking.payment_status, booking.total_price, booking.dp_amount],
    [bookingId, "CONFIRMED", "PAID", 350000, 175000]);
  assert.deepEqual(receipts.map(r => [r.booking_id, r.source, r.amount]),
    [[bookingId, "MANUAL", 175000], [bookingId, "MIDTRANS", 175000]]);
  assert.equal(new Set(receipts.map(r => r.id)).size, 2);
  assert.ok(receipts.every(r => r.id && r.received_at));
  const gross = receipts.reduce((sum, r) => sum + r.amount, 0);
  assert.equal(gross, 350000);
  return { booking, receipts, gross };
}

async function callback() {
  const order = "NEXCAL-" + bookingId;
  const signature = createHash("sha512").update(order + "200175000.00" + "upgrade-signature-fixture").digest("hex");
  // Each delivery opens a new connection, including the first notification after Docker restarts the app.
  const response = await fetch(origin + "/api/payment/callback", { method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00", signature_key: signature }) });
  assert.equal(response.status, 200, await response.text());
}

async function waitForPublicWebhook() {
  // Docker's in-container health check can pass before the host port forwards requests again.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(origin + "/api/payment/callback", {
        headers: { connection: "close" }, signal: AbortSignal.timeout(2000),
      });
      if (response.ok && (await response.json()).status === "active") return;
    } catch { /* The previous container's host port may still be closing. */ }
    await delay(300);
  }
  throw Error("The host could not reach the restarted webhook");
}

function receiptDay(receipt) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta", day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date(receipt.received_at + "Z"));
}

async function reports(page, ledger) {
  // Payments may cross midnight in Jakarta. Verify every affected day's actual export.
  const periods = [...new Set(ledger.receipts.map(receiptDay))];
  const result = [];
  for (const period of periods) {
    const query = new URLSearchParams({ period, booking: bookingId });
    const csv = await page.request.get(origin + "/api/reports/receipts?" + query, { maxRedirects: 0 });
    assert.equal(csv.status(), 200);
    const entries = (await csv.text()).trim().split(/\r?\n/).slice(1);
    result.push(...entries);
  }
  assert.equal(result.length, 2);
  for (const receipt of ledger.receipts) {
    assert.equal(result.filter(row => row.startsWith('"' + receipt.id + '","' + bookingId + '"') && row.endsWith(",175000")).length, 1);
  }
  return result.sort();
}

async function checkCashierMigration(page, baseline) {
  assert.equal(sql("SELECT count(*) FROM payment_receipts WHERE cashier_method IS NOT NULL"), "0");
  assert.equal(sql("SELECT desk_reschedule_count FROM bookings"), "0");
  const manual = baseline.receipts.find(receipt => receipt.source === "MANUAL");
  const query = new URLSearchParams({ booking: bookingId, period: receiptDay(manual) });
  await page.goto(origin + "/admin/reports?" + query);
  await page.getByText("Metode belum tercatat", { exact: true }).waitFor();
  const amount = async label => (await page.getByLabel("Rincian penerimaan bruto kasir")
    .locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd").innerText()).replace(/\s/g, "");
  const cashier = { unknown: await amount("Metode kasir belum tercatat"), cash: await amount("Tunai masuk laci"),
    transfer: await amount("Transfer bank di kasir") };
  assert.deepEqual(cashier, { unknown: "Rp175.000", cash: "Rp0", transfer: "Rp0" });
  const download = await page.getByRole("link", { name: "Unduh CSV reservasi" }).getAttribute("href");
  assert.ok(download);
  const csv = await page.request.get(origin + download, { maxRedirects: 0 });
  assert.equal(csv.status(), 200);
  const [header, ...rows] = (await csv.text()).trim().split(/\r?\n/);
  assert.ok(header.endsWith(",Metode kasir"));
  const dailyReceipts = baseline.receipts.filter(receipt => receiptDay(receipt) === receiptDay(manual));
  assert.equal(rows.length, dailyReceipts.length);
  for (const receipt of dailyReceipts) {
    const sourceAndMethod = receipt.source === "MANUAL" ? '"Kasir",175000,"Metode belum tercatat"' : '"Midtrans",175000,""';
    assert.ok(rows.some(row => row.startsWith('"' + receipt.id + '","' + bookingId + '"') && row.endsWith(sourceAndMethod)));
  }
  const ready = await fetch(origin + "/api/health/ready", { signal: AbortSignal.timeout(4000) });
  assert.equal(ready.status, 200);
  assert.match(ready.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(await ready.text(), "");
  return { cashier, cashierReport: rows, readiness: ready.status };
}

try {
  const fromId = docker(["image", "inspect", fromImage, "--format", "{{.Id}}"]);
  const toId = docker(["image", "inspect", toImage, "--format", "{{.Id}}"]);
  assert.notEqual(fromId, toId);
  const boot = () => compose(["up", "-d", "--no-build", "--pull", "never", "--wait"]);
  boot();
  const before = deployment();
  assert.ok(["2.8.0", "2.9.0"].includes(before.version), "Unsupported fixture release " + before.version);
  assert.equal(before.imageId, fromId);
  assert.ok(before.volume.startsWith(project));
  // Insert only an unpaid synthetic appointment. Both receipts must come from NexCal.
  appNode(`
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({adapter:new PrismaPg({connectionString:process.env.DATABASE_URL})});
    (async () => {
      const org = await db.organization.create({data:{name:"Simulasi Upgrade",slug:"upgrade",
        midtransServerKey:"SB-Mid-server-upgrade-fixture",midtransSignatureSecretKey:"upgrade-signature-fixture"}});
      const user = await db.user.create({data:{name:"Kasir Simulasi",email:${JSON.stringify(login)}, role:"OWNER",
        hashedPassword:await require("bcryptjs").hash(process.env.FIXTURE_PASSWORD,4),organizationId:org.id}});
      const svc = await db.serviceType.create({data:{userId:user.id,name:"Konsultasi Simulasi",price:350000,duration:30}});
      const start = new Date(); start.setDate(start.getDate()+3); start.setHours(9,0,0,0);
      await db.booking.create({data:{id:${JSON.stringify(bookingId)},userId:user.id,serviceTypeId:svc.id,
        patientName:${JSON.stringify(patient)},patientPhone:"0000000000",date:new Date(Date.UTC(start.getFullYear(),start.getMonth(),start.getDate())),
        startTime:start,endTime:new Date(+start+1800000),totalPrice:350000,dpAmount:175000,paymentGateway:"MIDTRANS"}});
    })().finally(()=>db.$disconnect());
  `, ["-e", "FIXTURE_PASSWORD=" + password]);
  await waitForPublicWebhook();
  await callback();
  assert.equal(sql("SELECT payment_status FROM bookings"), "PARTIAL");
  browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(origin + "/login");
  await page.getByLabel("Email", { exact: true }).fill(login);
  await page.getByLabel("Kata sandi", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  await page.goto(origin + "/admin/bookings");
  await page.getByRole("button", { name: "Aksi reservasi " + patient }).click();
  const settled = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/admin/bookings");
  await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
  assert.equal((await settled).status(), 200);
  const baseline = snapshot();
  const grossExport = await reports(page, baseline);
  // Keep the authenticated session, while releasing the old build's pending client navigations.
  await page.close();
  console.log(JSON.stringify({ phase: "before", ...before, ...baseline }));
  env.NEXCAL_IMAGE = toImage;
  boot();
  const after = deployment();
  const candidateVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  assert.equal(after.version, before.version === "2.8.0" ? "2.9.0" : candidateVersion);
  assert.notEqual(after.version, before.version);
  assert.equal(after.imageId, toId);
  assert.equal(after.volume, before.volume);
  assert.ok(before.migrations.every(m => after.migrations.includes(m)));
  const migrationsInImage = JSON.parse(appNode(`
    const dirs = require("node:fs").readdirSync("prisma/migrations", {withFileTypes: true});
    console.log(JSON.stringify(dirs.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()));
  `));
  assert.deepEqual(after.migrations, migrationsInImage);
  const added = after.migrations.filter(m => !before.migrations.includes(m));
  const expected = before.version === "2.8.0"
    ? ["20261202100000_booking_reminders", "20261202100000_payment_refunds"]
    : ["20261202120100_cashier_method", "20261203090000_receptionist_role"];
  for (const migration of expected) assert.ok(added.includes(migration), "Missing new migration: " + migration);
  const defaults = () => assert.equal(sql("SELECT (SELECT count(*) FROM booking_reminders),(SELECT count(*) FROM payment_refunds),(SELECT count(*) FROM bookings WHERE whatsapp_reminder_opt_in)"), "0|0|0");
  defaults();
  assert.deepEqual(snapshot(), baseline);
  await waitForPublicWebhook();
  const reportPage = await context.newPage();
  assert.deepEqual(await reports(reportPage, baseline), grossExport);
  if (before.version === "2.9.0") await checkCashierMigration(reportPage, baseline);
  console.log(JSON.stringify({ phase: "upgraded", ...after, ...snapshot() }));
  await Promise.all([callback(), callback()]);
  compose(["restart", "app"]);
  compose(["up", "-d", "--no-build", "--pull", "never", "--wait"]);
  await waitForPublicWebhook();
  await callback();
  defaults();
  assert.deepEqual(snapshot(), baseline);
  assert.deepEqual(await reports(reportPage, baseline), grossExport);
  const migrated = before.version === "2.9.0" ? await checkCashierMigration(reportPage, baseline) : {};
  console.log(JSON.stringify({ phase: "after-retries-and-restart", ...snapshot(), reports: grossExport, addedMigrations: added, ...migrated }));
} finally {
  try { await browser?.close(); }
  finally {
    try { compose(["down", "--volumes"]); }
    finally { rmSync(envFile); rmSync(testConfig); rmdirSync(directory); }
  }
}
