import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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
const recoveryDir = join(directory, "recovery-health");
const recoveryFile = join(recoveryDir, "recovery.json");
const followUpId = "upgrade-followup";
const lateBookingId = "upgrade-late-deposit";
const latePatient = "Simulasi Kelebihan Bayar";
writeFileSync(envFile, "", { mode: 0o600 });
writeFileSync(testConfig, JSON.stringify({ services: { app: {
  configs: [{ source: "upgrade_gateway", target: "/tmp/upgrade-midtrans.cjs" }],
  environment: { NODE_OPTIONS: "--require=/tmp/upgrade-midtrans.cjs", NEXCAL_TEST_MIDTRANS_DANA_BOOKING: followUpId,
    NEXCAL_TEST_MIDTRANS_BOOKING: "${NEXCAL_TEST_MIDTRANS_BOOKING:-upgrade-booking}",
    NEXCAL_TEST_MIDTRANS_OVERPAYMENT: lateBookingId,
    NEXCAL_TEST_MIDTRANS_CHECKOUT: "${NEXCAL_TEST_MIDTRANS_CHECKOUT:-0}",
    NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT: "${NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT:-}" },
} }, configs: { upgrade_gateway: { file: mock } } }));
const env = { ...process.env, POSTGRES_USER: "upgrade", POSTGRES_DB: "upgrade", POSTGRES_PASSWORD: randomUUID(),
  AUTH_SECRET: randomUUID(), APP_PORT: new URL(origin).port, APP_BIND_ADDRESS: "127.0.0.1",
  NEXT_PUBLIC_APP_URL: origin, NEXCAL_TIMEZONE: "Asia/Jakarta", NEXCAL_IMAGE: fromImage,
  NEXCAL_TEST_MIDTRANS_CHECKOUT: "0", NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT: "", NEXCAL_TEST_MIDTRANS_BOOKING: "upgrade-booking",
  NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true" };
const composeArgs = ["compose", "--project-name", project, "--env-file", envFile, "-f", "docker-compose.prod.yml",
  "-f", "docker-compose.image.yml", "-f", testConfig];
const docker = (args, input) => execFileSync("docker", args, { cwd: root, env, input, encoding: "utf8" }).trim();
const compose = (args, input) => docker([...composeArgs, ...args], input);
const sql = statement => compose(["exec", "-T", "db", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "upgrade", "-d", env.POSTGRES_DB], statement);
const appNode = (source, extra = []) => compose(["exec", "-T", ...extra, "app", "node", "-"], source);
const password = randomUUID();
const bookingId = "upgrade-booking";
const login = "owner@example.invalid";
const practitionerLogin = "practitioner@example.invalid";
const receptionistLogin = "receptionist@example.invalid";
const practitionerName = "Dr. Simulasi Upgrade";
const patient = "Pasien Simulasi Upgrade";
let browser;

function deployment() {
  const app = compose(["ps", "-q", "app"]);
  const db = compose(["ps", "-q", "db"]);
  return {
    dbContainer: db,
    imageId: docker(["inspect", "-f", "{{.Image}}", app]),
    version: appNode('console.log(require("./package.json").version)'),
    volume: docker(["inspect", "-f", '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}', db]),
    migrations: sql("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name").split(/\r?\n/),
  };
}

function bookingLedger(id, expectedStatus = "CONFIRMED", cashier = null) {
  const booking = JSON.parse(sql(`SELECT row_to_json(b) FROM (SELECT id,user_id,service_type_id,status,payment_status,total_price,dp_amount,date,start_time,end_time FROM bookings WHERE id = '${id}') b`));
  // cashier_method was added in v2.10.0. Historical archives return null for the absent field.
  const receipts = JSON.parse(sql(`SELECT json_agg(r ORDER BY r.source) FROM
    (SELECT id,booking_id,source,amount,received_at,to_jsonb(pr)->>'cashier_method' AS cashier_method
     FROM payment_receipts pr WHERE booking_id = '${id}') r`));
  assert.deepEqual([booking.id, booking.status, booking.total_price, booking.dp_amount], [id, expectedStatus, 350000, cashier?.dp ?? 175000]);
  if (cashier) {
    assert.deepEqual(receipts.map(r => [r.booking_id, r.source, r.cashier_method, r.amount]),
      [[id, "MANUAL", cashier.method, 350000], ...(cashier.onlineTiming ? [[id, "MIDTRANS", null, cashier.dp || 350000]] : [])]);
  } else {
    assert.deepEqual(receipts.map(r => [r.booking_id, r.source]), [[id, "MANUAL"], [id, "MIDTRANS"]]);
  }
  assert.equal(new Set(receipts.map(r => r.id)).size, receipts.length);
  assert.ok(receipts.every(r => r.id && r.received_at));
  const gross = receipts.reduce((sum, r) => sum + r.amount, 0);
  return { booking, receipts, gross };
}

function snapshot(expectedBookings = 1, id = bookingId) {
  assert.equal(sql("SELECT count(*) FROM bookings"), String(expectedBookings));
  const { booking, receipts, gross } = bookingLedger(id);
  assert.equal(booking.payment_status, "PAID");
  assert.deepEqual(receipts.map(r => r.amount), [175000, 175000]);
  assert.equal(gross, 350000);
  const balanceDue = booking.total_price - gross;
  assert.equal(balanceDue, 0);
  return { booking, receipts, gross, balanceDue };
}

function lateDepositLedger(refundSource) {
  const ledger = bookingLedger(lateBookingId);
  assert.deepEqual(ledger.receipts.map(r => [r.amount, r.cashier_method]), [[350000, "CASH"], [175000, null]]);
  checkReceiptAttribution(ledger);
  const refunds = JSON.parse(sql(`SELECT coalesce(json_agg(f), '[]'::json) FROM payment_refunds f
    JOIN payment_receipts r ON r.id = f.receipt_id WHERE r.booking_id = '${lateBookingId}'`));
  if (!refundSource) {
    assert.equal(refunds.length, 0);
    return { ...ledger, refund: null, net: ledger.gross };
  }
  assert.equal(refunds.length, 1);
  const [refund] = refunds;
  const original = ledger.receipts.find(receipt => receipt.source === refundSource);
  assert.deepEqual([refund.receipt_id, refund.amount, refund.method], [original.id, 175000, "BANK_TRANSFER"]);
  const net = ledger.gross - refund.amount;
  assert.deepEqual([ledger.gross, net, net - ledger.booking.total_price], [525000, 350000, 0]);
  return { ...ledger, refund, net };
}

function readOwnerReview(owner) {
  assert.equal(sql(`SELECT midtrans_review_reason IS NULL FROM bookings WHERE id = '${lateBookingId}'`), "t");
  const reviews = JSON.parse(sql("SELECT json_agg(r) FROM overpayment_reviews r"));
  assert.equal(reviews.length, 1);
  const [review] = reviews;
  assert.deepEqual([review.booking_id, review.reviewed_by_id, review.reviewed_by_name, review.gross, review.refunded],
    [lateBookingId, owner.id, owner.name, 525000, 175000]);
  assert.ok(review.reviewed_at && review.note.trim());
  return review;
}

// The desk may move this visit several times. Compare every other ledger field
// with the original paid visit and verify that only its current slot is held.
function checkReviewedVisit(baseline, hour, revision) {
  const current = snapshot();
  const { start_time: originalStart, end_time: originalEnd, ...originalVisit } = baseline.booking;
  const { start_time: start, end_time: end, ...currentVisit } = current.booking;
  assert.deepEqual(currentVisit, originalVisit);
  assert.deepEqual(current.receipts, baseline.receipts);
  const shift = (hour - 9) * 3_600_000;
  assert.equal(Date.parse(start + "Z"), Date.parse(originalStart + "Z") + shift);
  assert.equal(Date.parse(end + "Z"), Date.parse(originalEnd + "Z") + shift);
  const counts = sql("SELECT reschedule_count, desk_reschedule_count FROM bookings WHERE id = 'upgrade-booking'");
  assert.equal(counts, revision + "|" + revision, "desk moves must leave the patient change allowance intact");
  const occupied = sql(`SELECT s.h FROM (VALUES (9), (11), (13)) AS s(h)
    JOIN bookings b ON b.status IN ('PENDING','CONFIRMED')
    AND (b.start_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta') < b.date + make_interval(hours => s.h, mins => 30)
    AND (b.end_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Jakarta') > b.date + make_interval(hours => s.h)
    WHERE b.user_id = (SELECT user_id FROM bookings WHERE id = 'upgrade-booking') ORDER BY s.h`);
  assert.equal(occupied, String(hour), "only the booking's current half-hour is occupied");
}

function restoreFixtureBackup(expected) {
  const backups = join(directory, "backups");
  const operator = (script, args) => execFileSync("sh", ["scripts/" + script, ...args.map(arg => arg.replaceAll("\\", "/"))],
    { cwd: root, env: { ...env, MSYS_NO_PATHCONV: "1" }, encoding: "utf8" }).trim();
  try {
    const published = operator("backup.sh", [backups, ...composeArgs.slice(1)]);
    const archive = join(backups, basename(published));
    if (expected.includes("--require-operations-history")) {
      const operations = readFileSync(join(archive, "operations-history.v1"), "utf8");
      assert.match(operations, /^2 [0-9a-f]{64} 3 [0-9a-f]{64}\n$/);
    }
    const summary = operator("restore-drill.sh", [archive, ...expected]);
    if (expected.includes("--require-midtrans-history")) {
      assert.match(summary, /^Pemeriksaan Midtrans: 3 \(isi terverifikasi\)$/m);
    }
    console.log(summary);
    // Open the same archive with the candidate application in a separate database.
    const database = "upgrade_recovered";
    compose(["exec", "-T", "db", "createdb", "-U", "upgrade", database]);
    compose(["exec", "-T", "db", "pg_restore", "--exit-on-error", "--single-transaction", "--no-owner",
      "--no-privileges", "-U", "upgrade", "-d", database], readFileSync(join(archive, "clinic.dump")));
    return database;
  } finally { rmSync(backups, { recursive: true, force: true }); }
}

function readDepositRequest(id) {
  return JSON.parse(sql(`SELECT row_to_json(d) FROM deposit_review_requests d WHERE booking_id = '${id}'`));
}

// A prior outage exhausted the gateway retries without a receptionist request.
// The upgrade must neither resolve this case nor schedule another lookup.
function prepareOpenMidtransReview(issueOrder) {
  const id = "upgrade-no-receipt";
  issueOrder(id, "Simulasi tanpa penerimaan", "0000000004");
  sql(`UPDATE bookings SET status = 'CANCELLED', payment_status = 'FAILED',
      payment_due_at = CURRENT_TIMESTAMP - interval '30 hours', payment_expired_at = CURRENT_TIMESTAMP - interval '26 minutes',
      cancel_reason = 'Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.', midtrans_next_check_at = NULL
      WHERE id = '${id}';
    INSERT INTO midtrans_recovery_checks (booking_id, attempt, scheduled_for, started_at, finished_at, outcome, needs_review)
    SELECT '${id}', n, CURRENT_TIMESTAMP - scheduled, CURRENT_TIMESTAMP - started,
      CURRENT_TIMESTAMP - started + interval '1 second', 'NOT_FOUND', n = 3
    FROM (VALUES (1, interval '29 hours', interval '25 minutes'),
                 (2, interval '20 minutes', interval '20 minutes'),
                 (3, interval '5 minutes', interval '5 minutes')) AS checks(n, scheduled, started)`);
  const read = () => JSON.parse(sql(`SELECT json_agg(c ORDER BY attempt) FROM midtrans_recovery_checks c
    WHERE booking_id = '${id}'`));
  const checks = read();
  assert.deepEqual(checks.map(c => [c.attempt, c.outcome, c.needs_review]),
    [[1, "NOT_FOUND", false], [2, "NOT_FOUND", false], [3, "NOT_FOUND", true]]);
  return (version, phase) => {
    // Only upgrades into 2.36.0 add decision fields. Later upgrades must preserve the entire row.
    const undecided = { reviewed_at: null, reviewed_by_id: null, reviewed_by_name: null, review_note: null, review_deadline: null };
    assert.deepEqual(read(), version === "2.36.0" ? checks.map(c => ({ ...c, ...undecided })) : checks);
    assert.equal(sql(`SELECT status, payment_status, dp_amount, payment_expired_at IS NOT NULL, midtrans_next_check_at IS NULL,
      (SELECT count(*) FROM payment_receipts WHERE booking_id = b.id),
      (SELECT count(*) FROM deposit_review_requests WHERE booking_id = b.id)
      FROM bookings b WHERE id = '${id}'`), "CANCELLED|FAILED|175000|t|t|0|0");
    console.log(JSON.stringify({ phase, attempts: 3, open: 1, receipts: 0, deskRequests: 0, scheduled: false }));
  };
}

// Start with the untouched, restored review. Only the owner
// may close it. The first delivery after the restart is a real signed HTTP callback.
async function exerciseRecoveredMidtransReview(page, boot, replacementId, fullExpiryId) {
  const id = "upgrade-no-receipt";
  const note = "Transaksi dan mutasi sudah diperiksa. Dana belum diterima.";
  const holder = () => sql(`SELECT row_to_json(b) FROM bookings b WHERE id = '${replacementId}'`);
  const replacement = holder();
  assert.equal(JSON.parse(replacement).status, "CONFIRMED");
  await page.goto(origin + "/admin/bookings?visit=" + id);
  const dialog = page.getByRole("dialog", { name: "Detail reservasi" });
  await dialog.getByLabel("Catatan peninjauan").fill(note);
  await dialog.getByRole("button", { name: "Tutup tanpa penerimaan" }).click();
  await dialog.getByRole("status").getByText(note, { exact: true }).waitFor();
  const decision = () => sql(`SELECT row_to_json(c) FROM midtrans_recovery_checks c
    WHERE booking_id = '${id}' AND reviewed_at IS NOT NULL`);
  const saved = decision();
  const review = JSON.parse(saved);
  assert.deepEqual([review.attempt, review.outcome, review.needs_review, review.review_note], [3, "NOT_FOUND", false, note]);
  assert.ok(review.reviewed_at && review.reviewed_by_id && review.reviewed_by_name && review.review_deadline);
  const ledger = () => sql(`SELECT b.status, b.payment_status, b.midtrans_review_reason,
    (SELECT count(*) FROM deposit_review_requests WHERE booking_id = b.id),
    (SELECT count(*) FROM payment_receipts WHERE booking_id = b.id),
    (SELECT coalesce(sum(amount),0) FROM payment_receipts WHERE booking_id = b.id)
    FROM bookings b WHERE b.id = '${id}'`);
  assert.equal(ledger(), "CANCELLED|FAILED||0|0|0");
  assert.equal(holder(), replacement);
  // Restart the app with the simulated provider now reporting a settlement.
  env.NEXCAL_TEST_MIDTRANS_BOOKING = id;
  boot();
  await waitForPublicWebhook();
  assert.equal(decision(), saved);
  assert.equal(ledger(), "CANCELLED|FAILED||0|0|0");
  if (fullExpiryId) {
    await openTasks(page);
    for (const order of [id, fullExpiryId]) {
      assert.equal(await page.locator(`a[href="/admin/bookings?visit=${order}"]`).count(), 0);
    }
  }
  await Promise.all([callback(id), callback(id)]);
  const receipt = () => sql(`SELECT row_to_json(p) FROM payment_receipts p WHERE booking_id = '${id}'`);
  const first = receipt();
  assert.equal(JSON.parse(first).source, "MIDTRANS");
  await callback(id);
  assert.equal(ledger(), "CANCELLED|REVIEW|EXPIRED_DEPOSIT|0|1|175000");
  assert.equal(receipt(), first);
  assert.equal(decision(), saved);
  assert.equal(holder(), replacement);
  console.log(JSON.stringify({ phase: "owner-recovery-closed", receiptsAtClosure: 0, decisionPreserved: true,
    signedCallbacks: 3, receipts: 1, amount: 175000, review: "EXPIRED_DEPOSIT", replacementKeptSlot: true }));

  if (fullExpiryId) {
    await resolveExpiredPayment(page, id, 175000);
    assert.equal(decision(), saved);
    assert.equal(holder(), replacement);
    await Promise.all([callback(fullExpiryId, undefined, 350000), callback(fullExpiryId, undefined, 350000)]);
    await resolveExpiredPayment(page, fullExpiryId, 350000);
    assert.equal(holder(), replacement);
  }
}

// No desk request exists on either expired order. A verified receipt alone must
// create one owner task, even after a previous decision that no funds arrived.
async function resolveExpiredPayment(page, id, amount) {
  const task = page.locator(`a[href="/admin/bookings?visit=${id}"]`);
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  const checkTask = async remaining => {
    await openTasks(page);
    assert.equal(await task.count(), 1);
    const label = await task.innerText();
    assert.match(label, /Perlu pemeriksaan pemilik/);
    const payment = amount === 175000 ? "DP Midtrans" : "Pembayaran penuh";
    const expected = `Reservasi kedaluwarsa · ${payment} Rp${amount.toLocaleString("id-ID")} · Sisa pengembalian Rp${remaining.toLocaleString("id-ID")}`;
    assert.ok(label.replace(/\s/g, "").includes(expected.replace(/\s/g, "")), label);
  };
  await checkTask(amount);
  const receipt = JSON.parse(sql(`SELECT row_to_json(r) FROM payment_receipts r WHERE booking_id = '${id}'`));
  assert.deepEqual([receipt.source, receipt.amount], ["MIDTRANS", amount]);
  await recordFixtureRefund(page, receipt, amount, "Pengembalian pembayaran kedaluwarsa", "BANK_TRANSFER");
  await checkTask(0);
  await task.click();
  const note = "Pengembalian sesuai penerimaan Midtrans setelah kedaluwarsa.";
  await detail.getByLabel("Catatan peninjauan").fill(note);
  await detail.getByRole("button", { name: "Tutup peninjauan" }).click();
  // The controlled textarea can already match the note before the transaction commits.
  await detail.getByRole("status").getByText(note, { exact: true }).waitFor();
  const audit = () => JSON.parse(sql(`SELECT coalesce(json_agg(json_build_array(r, f, v)), '[]'::json)
    FROM bookings b JOIN payment_receipts r ON r.booking_id = b.id
    LEFT JOIN payment_refunds f ON f.receipt_id = r.id
    LEFT JOIN expired_deposit_reviews v ON v.booking_id = b.id
    WHERE b.id = '${id}' AND b.status = 'CANCELLED' AND b.payment_status = 'REFUNDED'
      AND b.payment_expired_at IS NOT NULL AND b.midtrans_review_reason IS NULL
      AND NOT EXISTS (SELECT FROM deposit_review_requests WHERE booking_id = b.id)`));
  const saved = audit();
  assert.equal(saved.length, 1);
  const [[paid, refund, review]] = saved;
  assert.deepEqual(paid, receipt);
  assert.deepEqual([refund.amount, review.amount, review.note], [amount, amount, note]);
  await Promise.all([callback(id, undefined, amount), callback(id, undefined, amount)]);
  assert.deepEqual(audit(), saved);
  await openTasks(page);
  assert.equal(await task.count(), 0);
  console.log(JSON.stringify({ phase: "recovered-expired-payment", amount, deskRequests: 0, ownerTasks: 1,
    receipts: 1, refunds: 1, reviews: 1, net: 0, replayed: 2, reopened: false }));
}

async function markDepositForOwner(id, patientName) {
  const desk = await browser.newContext({ timezoneId: "Asia/Jakarta", locale: "id-ID" });
  try {
    const page = await openAccount(desk, receptionistLogin);
    const actor = await account(desk);
    assert.equal(actor.role, "RECEPTIONIST");
    await page.goto(origin + "/admin/bookings?visit=" + id);
    const detail = page.getByRole("dialog", { name: "Detail reservasi" });
    await detail.getByRole("heading", { name: patientName, exact: true }).waitFor();
    await detail.getByRole("button", { name: "Tandai untuk pemilik", exact: true }).click();
    await detail.getByText(/Menunggu pemilik/).waitFor();
    const request = readDepositRequest(id);
    assert.deepEqual([request.booking_id, request.organization_id, request.requested_by_id, request.requested_by_name],
      [id, actor.organizationId, actor.id, actor.name]);
    assert.ok(request.requested_at);
    return request;
  } finally { await desk.close(); }
}

async function openTasks(page) {
  await page.goto(origin + "/admin/today");
  await page.getByRole("heading", { name: "Hari ini", exact: true }).waitFor();
}

async function requestDepositReview(ownerPage, id) {
  const request = await markDepositForOwner(id, "Simulasi otomatis");
  const tasks = ownerPage.getByRole("link", { name: /Permintaan cek DP|Periksa status DP/ });
  await openTasks(ownerPage);
  assert.equal(await tasks.count(), 1);
  assert.match(await tasks.innerText(), /Permintaan cek DP/);
  assert.equal(await tasks.getAttribute("href"), "/admin/bookings?visit=" + id);
  return async () => {
    assert.deepEqual(readDepositRequest(id), request);
    await openTasks(ownerPage);
    assert.equal(await tasks.count(), 0);
  };
}

async function verifyExpiredRequest(page, request, replacementId, phase) {
  const id = request.booking_id;
  assert.deepEqual(readDepositRequest(id), request);
  const slot = sql(`SELECT b.status, b.payment_status, b.payment_expired_at IS NOT NULL,
    (SELECT count(*) FROM payment_receipts WHERE booking_id = b.id),
    (SELECT count(*) FROM deposit_request_decisions WHERE booking_id = b.id),
    (SELECT string_agg(id, ',') FROM bookings WHERE user_id = b.user_id AND start_time = b.start_time
      AND end_time = b.end_time AND status IN ('PENDING', 'CONFIRMED'))
    FROM bookings b WHERE b.id = '${id}'`);
  assert.equal(slot, "CANCELLED|FAILED|t|0|0|" + replacementId);
  await openTasks(page);
  const task = page.locator(`a[href="/admin/bookings?visit=${id}"]`);
  assert.equal(await task.count(), 1);
  assert.match(await task.innerText(), /Perlu pemeriksaan pemilik/);
  console.log(JSON.stringify({ phase, open: 1, sameRequest: true, receipts: 0, decisions: 0, replacementKeptSlot: true }));
}

async function checkDailyDeposit(page, practitioner, id, pending) {
  const api = origin + "/api/admin/today";
  assert.equal((await practitioner.request.get(api)).status(), 403);
  const response = await page.request.get(api);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["cache-control"], /no-store/);
  const data = await response.json();
  assert.equal(data.timeZone, "Asia/Jakarta");
  const clinicDate = new Intl.DateTimeFormat("sv-SE", { timeZone: data.timeZone });
  const bookedDay = sql(`SELECT date FROM bookings WHERE id = '${id}'`);
  const visit = data.visits.find(row => row.id === id);
  // An upgrade that crosses local midnight must drop yesterday's visit from the agenda.
  if (bookedDay !== clinicDate.format(data.now)) {
    assert.equal(bookedDay, clinicDate.format(data.now - 86400000));
    assert.equal(visit, undefined);
    return;
  }
  assert.equal(visit.status, pending ? "PENDING" : "CONFIRMED");
  assert.equal(visit.pendingDeposit, pending);
  await page.goto(origin + "/admin/today");
  await page.getByRole("heading", { name: "Hari ini", exact: true }).waitFor();
  const task = page.getByRole("link", { name: /Periksa status DP/ });
  // The date can roll over during the page request itself.
  if (bookedDay !== clinicDate.format(Date.now())) return;
  if (pending) {
    await page.getByRole("button", { name: "Serah terima", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Serah terima" });
    await dialog.getByRole("link", { name: /Periksa status DP/ }).waitFor();
    await dialog.getByRole("button", { name: "Tutup", exact: true }).click();
    assert.equal(await task.getAttribute("href"), "/admin/bookings?visit=" + id);
    await task.click();
    await page.getByRole("dialog", { name: "Detail reservasi" })
      .getByRole("heading", { name: "Simulasi otomatis" }).waitFor();
  } else {
    assert.equal(await task.count(), 0);
    // A separate WhatsApp follow-up can share the same patient name.
    await page.getByRole("link", { name: /Simulasi otomatis/ })
      .and(page.locator(`a[href="/admin/bookings?visit=${id}"]`)).waitFor();
  }
  console.log(JSON.stringify({ phase: "daily-deposit", pending, status: visit.status, practitionerDenied: true }));
}

async function prepareWhatsAppHandoff(page, ownerId, checkCrossDayHandoff) {
  // The failed reminder enters the ordinary follow-up queue without sending a message.
  sql(`INSERT INTO booking_reminders (booking_id, status, scheduled_for, next_attempt_at, failure_reason)
    VALUES ('${bookingId}', 'FAILED', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 'restore_review')`);
  const url = origin + "/admin/notifications?filter=reminder";
  await page.goto(url);
  const issue = page.getByRole("article").filter({ has: page.getByRole("heading", { name: patient, exact: true }) });
  const action = name => issue.getByRole("button", { name, exact: true });
  await action("Saya tangani").click();
  await action("Tinjau").click();
  await action("Serahkan ke antrean").click();
  await action("Saya tangani").click();
  await action("Tinjau").waitFor();
  const read = () => JSON.parse(sql(`SELECT json_agg(e ORDER BY e.id)
    FROM whatsapp_handling_events e JOIN whatsapp_follow_ups f ON f.id = e.follow_up_id
    WHERE f.booking_id = '${bookingId}' AND f.kind = 'reminder' AND f.reviewed_at IS NULL`));
  const history = read();
  assert.deepEqual(history.map(event => event.action), ["claim", "release", "claim"]);
  assert.ok(history.every(event => event.actor_id === ownerId));
  return async () => {
    assert.deepEqual(read(), history);
    if (checkCrossDayHandoff) {
      // The original visit is three days ahead, outside today's agenda even after a midnight rollover.
      await openTasks(page);
      await page.getByRole("button", { name: "Serah terima", exact: true }).click();
      const handoff = page.getByRole("dialog", { name: "Serah terima" });
      await handoff.getByRole("heading", { name: "Mendatang", level: 3 }).waitFor();
      const caseId = history[0].follow_up_id;
      const task = handoff.locator(`a[href$="#case-${caseId}"]`);
      assert.ok((await task.innerText()).includes(patient));
      await task.click();
      await page.waitForURL(target => target.pathname === "/admin/notifications" &&
        target.searchParams.get("case") === caseId && target.hash === "#case-" + caseId);
    } else {
      await page.goto(url);
    }
    await action("Tinjau").waitFor();
    await issue.getByText("Riwayat penanganan", { exact: true }).click();
    assert.equal(await issue.getByRole("listitem").count(), history.length);
    assert.deepEqual(read(), history);
    console.log(JSON.stringify({ phase: "recovered-handoff", events: history.length, sameOwner: true, open: true,
      crossDay: checkCrossDayHandoff }));
  };
}

// Check both the migrated and existing tasks on the upgraded app, then
// compare each complete ledger and owner decision after disaster recovery.
async function resolveCancellation(page, { original, cashier }) {
  const { id } = original.booking;
  const count = original.receipts.length;
  const mixed = count === 2;
  const online = original.receipts.find(r => r.source === "MIDTRANS");
  const full = online?.amount === 350000;
  const kind = cashier?.onlineTiming ? (full ? "cashier-full-" : "cashier-dp-") + cashier.onlineTiming : mixed ? "mixed" : "cashier";
  assert.equal(original.gross, cashier?.onlineTiming ? (full ? 700000 : 525000) : 350000);
  const ledger = () => bookingLedger(id, "CANCELLED", cashier);
  assert.deepEqual(ledger(), { ...original, booking: { ...original.booking, payment_status: "REVIEW" } });
  const task = page.locator(`a[href="/admin/bookings?visit=${id}"]`);
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  const close = detail.getByRole("button", { name: "Tutup peninjauan" });
  await openTasks(page);
  assert.equal(await task.count(), 1);
  if (cashier?.onlineTiming) {
    const gross = full ? "Rp700.000" : "Rp525.000";
    const text = (await task.innerText()).replace(/\s/g, "");
    assert.ok(text.includes("Bruto" + gross) && text.includes("Sisapengembalian" + gross), text);
  }
  for (const receipt of original.receipts) {
    await recordFixtureRefund(page, receipt, receipt.amount, "Simulasi pengembalian " + receipt.source,
      receipt.cashier_method ?? "BANK_TRANSFER");
    await openTasks(page);
    assert.equal(await task.count(), 1);
    await task.click();
    const balances = detail.getByLabel(mixed ? "Sisa pengembalian" : "Pengembalian kasir", { exact: true });
    await balances.waitFor();
    if (mixed && receipt.source === "MANUAL") assert.equal(await close.count(), 0);
    if (cashier?.onlineTiming) {
      const amount = async label => (await balances.getByText(label, { exact: true }).locator("..").locator("dd").innerText()).replace(/\s/g, "");
      assert.equal(await amount("Pelunasan kasir"), "Rp0");
      const remaining = full ? "Rp350.000" : "Rp175.000";
      assert.equal(await amount(full ? "Pembayaran Midtrans" : "DP Midtrans"), receipt.source === "MANUAL" ? remaining : "Rp0");
    }
  }
  const note = mixed ? "Kedua kuitansi sudah dikembalikan." : "Pembayaran kasir sudah dikembalikan.";
  await detail.getByLabel("Catatan peninjauan").fill(note);
  await close.click();
  await detail.getByRole("status").getByText(note, { exact: true }).waitFor();
  const audit = () => sql(`SELECT to_jsonb(b), to_jsonb(v), jsonb_agg(f ORDER BY f.id)
    FROM expired_deposit_reviews v JOIN bookings b ON b.id = v.booking_id
    JOIN payment_receipts r ON r.booking_id = v.booking_id
    JOIN payment_refunds f ON f.receipt_id = r.id WHERE v.booking_id = '${id}'
      AND b.${cashier?.clinic ? "clinic_cancelled_at" : "patient_cancelled_at"} IS NOT NULL AND b.midtrans_review_reason IS NULL
    GROUP BY b.id, v.booking_id HAVING v.amount = ${original.gross} AND count(DISTINCT f.receipt_id) = ${count}
      AND count(*) = ${count} AND sum(f.amount) = ${original.gross} AND bool_and(r.amount = f.amount)`);
  const saved = audit();
  assert.ok(saved);
  const verify = async phase => {
    if (mixed) {
      const replay = () => callback(id, undefined, online.amount);
      await Promise.all([replay(), replay()]);
    }
    assert.deepEqual(ledger(), { ...original, booking: { ...original.booking, payment_status: "REFUNDED" } });
    assert.equal(audit(), saved);
    await openTasks(page);
    assert.equal(await task.count(), 0);
    console.log(JSON.stringify({ phase, method: cashier?.method, receipts: count, gross: original.gross,
      refunds: count, reviews: 1, net: 0, replayed: mixed ? 2 : 0, reopened: false }));
  };
  await verify("upgraded-" + kind + "-cancellation");
  return () => verify("recovered-" + kind + "-cancellation");
}

async function verifyUpgradedSeriesBackup(baseline, boot, bookingCount, checkOperationsHistory, checkMidtransHistory, cancellations) {
  const visits = weeklyVisits();
  const history = seriesAudit();
  assert.equal(visits.length, 2);
  assert.equal(history.length, 3);
  // Whole-clinic totals include the overpayment, missed deposit and any fully returned cancellation.
  // Compare the original booking independently, down to both receipt IDs and times.
  const returnedReceipts = cancellations.reduce((sum, c) => sum + c.original.receipts.length, 0);
  const returnedGross = cancellations.reduce((sum, c) => sum + c.original.gross, 0);
  const recovered = restoreFixtureBackup([String(bookingCount), String(1050000 + returnedGross),
    "--receipts", String(5 + returnedReceipts), "--refunds", String(1 + returnedReceipts),
    "--net", "875000", "--series-visits", "2", "--waitlist-entries", "2", "--require-series-history",
    ...(checkOperationsHistory ? ["--require-operations-history"] : []),
    ...(checkMidtransHistory ? ["--require-midtrans-history"] : [])]);
  env.POSTGRES_DB = recovered;
  boot();
  await waitForPublicWebhook();
  assert.equal(appNode('console.log(new URL(process.env.DATABASE_URL).pathname)'), "/" + recovered);
  const verify = () => {
    assert.deepEqual(weeklyVisits(), visits);
    assert.deepEqual(seriesAudit(), history);
    assert.deepEqual(snapshot(bookingCount), baseline);
  };
  verify();
  await callback();
  verify();
  console.log(JSON.stringify({ phase: "upgraded-series-recovered", booking: baseline.booking.id,
    visits: visits.length, auditRows: history.length, historyIdentical: true, receiptsIdentical: true,
    receipts: baseline.receipts.length, total: baseline.gross, balanceDue: baseline.balanceDue,
    status: baseline.booking.payment_status, verifiedAfterReplay: true }));
}

async function callback(id = bookingId, danaTransactionId, amount = 175000) {
  const order = "NEXCAL-" + id;
  const gross = amount.toFixed(2);
  const signature = createHash("sha512").update(order + "200" + gross + "upgrade-signature-fixture").digest("hex");
  // Each delivery opens a new connection, including the first notification after Docker restarts the app.
  const response = await fetch(origin + "/api/payment/callback", { method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: gross, signature_key: signature,
      ...(danaTransactionId && { payment_type: "dana", transaction_id: danaTransactionId }) }) });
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
    const query = new URLSearchParams({ period, booking: ledger.booking.id });
    const csv = await page.request.get(origin + "/api/reports/receipts?" + query, { maxRedirects: 0 });
    assert.equal(csv.status(), 200);
    const entries = (await csv.text()).trim().split(/\r?\n/).slice(1);
    result.push(...entries);
  }
  assert.equal(result.length, 2);
  for (const receipt of ledger.receipts) {
    assert.equal(result.filter(row => row.startsWith('"' + receipt.id + '","' + ledger.booking.id + '"') && row.endsWith("," + receipt.amount)).length, 1);
  }
  return result.sort();
}

async function checkCashierReport(page, baseline) {
  const manual = baseline.receipts.find(receipt => receipt.source === "MANUAL");
  const methodRecorded = manual.cashier_method !== null;
  const methodLabel = { BANK_TRANSFER: "Transfer bank", CASH: "Tunai" }[manual.cashier_method] ?? "Metode belum tercatat";
  const dailyReceipts = baseline.receipts.filter(receipt => receiptDay(receipt) === receiptDay(manual));
  const query = new URLSearchParams({ booking: bookingId, period: receiptDay(manual) });
  await page.goto(origin + "/admin/reports?" + query);
  await page.getByRole("table", { name: /^Penerimaan / }).getByText(methodLabel, { exact: true }).first().waitFor();
  const displayedGross = await page.getByRole("heading", { name: "Total penerimaan bruto" })
    .locator("..").locator("strong").innerText();
  const grossForDay = dailyReceipts.reduce((sum, receipt) => sum + receipt.amount, 0);
  assert.equal(displayedGross.replace(/\s/g, ""), "Rp" + grossForDay.toLocaleString("id-ID"));
  const amount = async label => (await page.getByLabel("Rincian penerimaan bruto kasir")
    .locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd").innerText()).replace(/\s/g, "");
  if (methodRecorded) assert.equal(await page.getByText("Metode kasir belum tercatat", { exact: true }).count(), 0);
  const cashier = { unknown: methodRecorded ? "Rp0" : await amount("Metode kasir belum tercatat"), cash: await amount("Tunai masuk laci"),
    transfer: await amount("Transfer bank di kasir") };
  assert.deepEqual(cashier, { unknown: methodRecorded ? "Rp0" : "Rp175.000", cash: manual.cashier_method === "CASH" ? "Rp175.000" : "Rp0",
    transfer: manual.cashier_method === "BANK_TRANSFER" ? "Rp175.000" : "Rp0" });
  const download = await page.getByRole("link", { name: "Unduh CSV reservasi" }).getAttribute("href");
  assert.ok(download);
  const csv = await page.request.get(origin + download, { maxRedirects: 0 });
  assert.equal(csv.status(), 200);
  const [header, ...rows] = (await csv.text()).trim().split(/\r?\n/);
  assert.ok(header.endsWith(",Metode kasir"));
  assert.equal(rows.length, dailyReceipts.length);
  for (const receipt of dailyReceipts) {
    const sourceAndMethod = receipt.source === "MANUAL" ? `"Kasir",175000,"${methodLabel}"` : '"Midtrans",175000,""';
    assert.ok(rows.some(row => row.startsWith('"' + receipt.id + '","' + bookingId + '"') && row.endsWith(sourceAndMethod)));
  }
  const ready = await fetch(origin + "/api/health/ready", { signal: AbortSignal.timeout(4000) });
  assert.equal(ready.status, 200);
  assert.match(ready.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(await ready.text(), "");
  return { grossForDay, cashier, cashierReport: rows, readiness: ready.status };
}

async function checkDashboard(page, baseline) {
  await page.goto(origin + "/admin/dashboard");
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "Penerimaan bruto", exact: true }) });
  const period = await card.locator("time").getAttribute("datetime");
  assert.match(period || "", /^\d{4}-\d{2}$/);
  const monthlyReceipts = baseline.receipts.filter(receipt => receiptDay(receipt).slice(0, 7) === period);
  const total = receipts => receipts.reduce((sum, receipt) => sum + receipt.amount, 0);
  const gross = total(monthlyReceipts);
  const amounts = { Midtrans: total(monthlyReceipts.filter(receipt => receipt.source === "MIDTRANS")),
    Kasir: total(monthlyReceipts.filter(receipt => receipt.source === "MANUAL")) };
  const rupiah = amount => "Rp" + amount.toLocaleString("id-ID");
  assert.equal((await card.locator(":scope > strong").innerText()).replace(/\s/g, ""), rupiah(gross));
  for (const [label, amount] of Object.entries(amounts)) {
    const line = card.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
    assert.equal((await line.locator("dd").innerText()).replace(/\s/g, ""), rupiah(amount));
  }
  return { period, gross, ...amounts };
}

async function captureEvidence(page, name) {
  const output = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!output) return;
  mkdirSync(output, { recursive: true });
  const original = page.viewportSize();
  for (const [device, viewport] of Object.entries({ desktop: { width: 1440, height: 1000 }, hp: { width: 390, height: 844 } })) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(output, name + "-" + device + ".png"), fullPage: true, animations: "disabled" });
  }
  if (original) await page.setViewportSize(original);
}

async function createWeeklyVisits(page) {
  await page.goto(origin + "/admin/bookings");
  await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
  await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
  const series = page.getByRole("dialog", { name: "Kunjungan berulang" });
  await series.getByLabel("Jumlah minggu").selectOption("2");
  await series.getByRole("button", { name: "Periksa jadwal" }).click();
  await series.getByRole("checkbox", { name: /Pasien menyetujui/ }).check();
  await captureEvidence(page, "kunjungan-upgrade");
  await series.getByRole("button", { name: "Simpan 2 kunjungan" }).click();
  await page.getByText("2 kunjungan baru untuk " + patient + " tersimpan.", { exact: true }).waitFor();
}

function weeklyVisits() {
  // Keep private links out of test output, even on failure.
  return JSON.parse(sql(`SELECT json_agg(v ORDER BY v.series_scheduled_for) FROM (
    SELECT id, user_id, service_type_id, series_source_id, series_scheduled_for, desk_created_by_id, desk_agreed_at,
      date, start_time, end_time, status, cancel_reason, total_price, payment_status, dp_amount, payment_gateway,
      payment_due_at, reschedule_count, desk_reschedule_count, calendar_uid,
      encode(sha256(convert_to(management_token, 'UTF8')), 'hex') AS link_hash,
      (SELECT count(*) FROM payment_receipts WHERE booking_id = b.id) AS receipts
    FROM bookings b WHERE series_source_id = '${bookingId}') v`));
}

function seriesAudit() {
  return JSON.parse(sql(`SELECT coalesce(json_agg(c ORDER BY c.action = 'CANCEL', b.series_scheduled_for), '[]')
    FROM series_changes c JOIN bookings b ON b.id = c.booking_id`));
}

async function exerciseUpgradedSeries(page, original, owner, verifyLedger) {
  const { changeWeeklyVisits } = await import("./fixtures/recovery-weekly.mjs");
  const reason = "Pasien membatalkan kunjungan terakhir setelah perubahan jadwal.";
  const shifted = time => new Date(Date.parse(time + "Z") + 2 * 3600000).toISOString().slice(0, 19);
  const moved = original.map(visit => ({
    ...visit, start_time: shifted(visit.start_time), end_time: shifted(visit.end_time),
    reschedule_count: 1, desk_reschedule_count: 1,
  }));
  const expected = [...moved];
  expected[1] = { ...moved[1], status: "CANCELLED", cancel_reason: reason };
  function checkEvent(event, from, to) {
    assert.ok(event.id);
    assert.match(event.batch_id, /^[0-9a-f-]{36}$/);
    assert.ok(Date.parse(event.agreed_at) >= Date.parse(from.desk_agreed_at));
    assert.deepEqual(event, {
      id: event.id, batch_id: event.batch_id, booking_id: from.id, actor_id: owner.id, actor_name: owner.name,
      agreed_at: event.agreed_at, action: to ? "MOVE" : "CANCEL",
      from_start: from.start_time, from_end: from.end_time, to_start: to?.start_time ?? null, to_end: to?.end_time ?? null,
      reason: to ? null : reason,
    });
  }
  let moveEvents;
  await changeWeeklyVisits(page, origin, {
    patientName: patient, moveFrom: 1, time: "11:00", moveCount: 2, cancelFrom: 2, cancelCount: 1, reason,
    capture: captureEvidence,
    afterMove() {
      assert.deepEqual(weeklyVisits(), moved);
      moveEvents = seriesAudit();
      assert.equal(moveEvents.length, 2);
      moveEvents.forEach((event, index) => checkEvent(event, original[index], moved[index]));
      assert.equal(moveEvents[0].batch_id, moveEvents[1].batch_id);
      assert.equal(moveEvents[0].agreed_at, moveEvents[1].agreed_at);
      verifyLedger();
    },
  });
  const events = seriesAudit();
  assert.equal(events.length, 3);
  assert.equal(new Set(events.map(row => row.id)).size, 3);
  assert.deepEqual(events.slice(0, 2), moveEvents);
  checkEvent(events[2], moved[1], null);
  assert.notEqual(events[2].batch_id, events[0].batch_id);
  assert.ok(Date.parse(events[2].agreed_at) > Date.parse(events[0].agreed_at));
  return () => {
    assert.deepEqual(weeklyVisits(), expected);
    assert.deepEqual(seriesAudit(), events);
  };
}

async function verifyClinicOperations(page, baseline, count, owner, boot, version, existingQueue, previousSeries, carriedFrom) {
  await page.goto(origin + "/admin/health");
  if (["2.34.0", "2.35.0", "2.35.1", "2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(version)) {
    // The mounted directory starts empty. Missing evidence cannot imply a healthy archive or drill.
    const checks = ["Cadangan lokal", "Salinan di server pemulihan", "Uji pemulihan mingguan"];
    for (const name of checks) {
      const row = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });
      await row.getByText("Belum dipantau", { exact: true }).waitFor();
    }
    const app = compose(["ps", "-q", "app"]);
    const writable = docker(["inspect", "-f",
      '{{range .Mounts}}{{if eq .Destination "/run/nexcal-recovery-health"}}{{.RW}}{{end}}{{end}}', app]);
    assert.equal(writable, "false");
    const at = new Date(Date.now() - 60_000).toISOString();
    const copy = { state: "ok", startedAt: at };
    const weekly = { state: "failed", at, lastSuccessAt: null, operationsVerified: false };
    for (const success of [false, true]) {
      const result = success ? { state: "success", at, lastSuccessAt: at, operationsVerified: true } : weekly;
      if (["2.35.1", "2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(version)) result.midtransVerified = success;
      writeFileSync(recoveryFile, JSON.stringify({ checkedAt: at, copy, weekly: result }), { mode: 0o644 });
      await page.getByRole("button", { name: "Periksa lagi" }).click();
      await page.getByText("Salinan valid", { exact: true }).waitFor();
      await page.getByText(success ? "Lulus" : "Gagal", { exact: true }).waitFor();
      if (success) await page.getByText(/Riwayat DP dan WhatsApp terverifikasi/).waitFor();
      await page.getByText("Belum dipantau", { exact: true }).waitFor();
    }
    assert.equal(compose(["ps", "-q", "app"]), app);
    console.log(JSON.stringify({ phase: "recovery-health", readOnly: true, unmonitored: checks.length,
      failedThenVerified: true, sameContainer: true }));
  } else {
    await page.getByText("Belum dipantau", { exact: true }).waitFor();
  }
  await page.getByText("NexCal v" + version, { exact: true }).waitFor();
  await captureEvidence(page, "kesehatan-upgrade");

  // A paid appointment from the previous image can have a queue without being displaced.
  await page.goto(origin + "/admin/waitlist");
  await page.getByRole("button", { name: "Tambah pasien" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Nama pasien").fill("Pasien Antrean Simulasi");
  await form.getByLabel("Nomor telepon").fill("081200000123");
  await form.getByLabel("Praktisi dan layanan").selectOption(baseline.booking.service_type_id);
  await form.getByLabel("Tanggal").fill(baseline.booking.date);
  await form.getByLabel("Jam yang penuh").selectOption("09:00");
  await form.getByRole("button", { name: "Masukkan ke daftar" }).click();
  await page.getByText("Pasien Antrean Simulasi", { exact: true }).waitFor();
  const expectedQueue = existingQueue ? 2 : 1;
  assert.equal(await page.getByText("Masih penuh", { exact: true }).count(), expectedQueue);
  assert.equal(await page.getByRole("button", { name: "Buat reservasi" }).count(), 0);
  assert.deepEqual(snapshot(count), baseline);
  await captureEvidence(page, "antrean-upgrade");

  if (!previousSeries) await createWeeklyVisits(page);
  const verifyLedger = () => {
    assert.deepEqual(snapshot(previousSeries ? count : count + 2), baseline);
    assert.equal(sql(`SELECT count(*) FROM waitlist_entries w JOIN bookings b
      ON w.service_type_id = b.service_type_id AND w.start_time = b.start_time WHERE b.id = '${bookingId}'`), String(expectedQueue));
    if (existingQueue) {
      assert.equal(sql("SELECT id FROM waitlist_entries ORDER BY created_at, id LIMIT 1"), "upgrade-queue");
      const restored = JSON.parse(sql("SELECT to_jsonb(w) FROM waitlist_entries w WHERE id='upgrade-queue'"));
      const original = JSON.parse(existingQueue);
      assert.deepEqual(restored, version === "2.23.0" ? { ...original, last_event_id: null } : original);
    }
  };
  const verifyInitial = () => {
    assert.equal(sql(`SELECT string_agg((v.date - b.date)::text, ',' ORDER BY v.date)
      FROM bookings v JOIN bookings b ON b.id = v.series_source_id WHERE b.id = '${bookingId}'
      AND v.service_type_id = b.service_type_id AND v.user_id = b.user_id AND v.series_scheduled_for = v.date
      AND v.status = 'CONFIRMED' AND v.payment_status = 'UNPAID' AND v.total_price = 350000
      AND v.desk_created_by_id = '${owner.id}' AND v.desk_agreed_at IS NOT NULL
      AND v.dp_amount = 0 AND v.payment_gateway IS NULL AND v.payment_due_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM payment_receipts WHERE booking_id = v.id)`), "7,14");
  };
  verifyInitial();
  verifyLedger();
  const verifyChanges = previousSeries
    ? await exerciseUpgradedSeries(page, previousSeries, owner, verifyLedger) : verifyInitial;
  if (previousSeries) {
    verifyChanges();
    verifyLedger();
  }
  // Recreate the app with the simulator serving the original paid order again.
  // A plain restart would retain the missed-webhook order used by the worker test.
  env.NEXCAL_TEST_MIDTRANS_BOOKING = bookingId;
  env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED = "true";
  boot();
  await waitForPublicWebhook();
  await callback();
  verifyChanges();
  verifyLedger();
  if (previousSeries) console.log(JSON.stringify({ phase: "upgraded-series", version, carriedFrom,
    moved: 2, cancelled: 1, stillConfirmed: 1, auditRows: 3, batches: 2, preservedPatientLinks: 2,
    unchangedReceipts: baseline.receipts.length, paid: baseline.gross, balanceDue: baseline.balanceDue,
    verifiedAfterRestartAndReplay: true }));
  console.log(JSON.stringify({ phase: "clinic-operations", waitlist: expectedQueue, weeklyVisits: 2, newReceipts: 0,
    originalReceipts: baseline.receipts.length, originalPaid: baseline.gross, verifiedAfterRestart: true }));
}

async function openAccount(context, email, secret = password) {
  const page = await context.newPage();
  await page.goto(origin + "/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Kata sandi", { exact: true }).fill(secret);
  await page.getByRole("button", { name: "Masuk", exact: true }).click();
  const heading = email === receptionistLogin ? "Reservasi" : "Dashboard";
  await page.getByRole("heading", { name: heading, exact: true }).waitFor();
  return page;
}

function prepareReturnVisit() {
  appNode(`
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    (async () => {
      const original = await db.booking.findUniqueOrThrow({ where: { id: ${JSON.stringify(bookingId)} }, include: { user: true } });
      await db.user.create({ data: { name: "Resepsionis Simulasi", email: ${JSON.stringify(receptionistLogin)},
        role: "RECEPTIONIST", organizationId: original.user.organizationId, hashedPassword: original.user.hashedPassword } });
      const startTime = new Date(original.startTime);
      startTime.setHours(10, 30, 0, 0);
      await db.booking.create({ data: { id: "occupied-return-slot", userId: original.userId, serviceTypeId: original.serviceTypeId,
        patientName: "Pasien slot penuh", patientPhone: "0000000001", date: original.date, startTime,
        endTime: new Date(+startTime + 30 * 60_000), status: "CONFIRMED", totalPrice: 350000 } });
    })().finally(() => db.$disconnect());
  `);
  return occupiedReturnSlot();
}

function occupiedReturnSlot() {
  return sql("SELECT to_jsonb(b) FROM bookings b WHERE id = 'occupied-return-slot'");
}

async function checkReceptionistReturnVisit(baseline, occupiedBefore) {
  const context = await browser.newContext({ timezoneId: "Asia/Jakarta", locale: "id-ID" });
  try {
    const page = await context.newPage();
    await page.goto(origin + "/admin/bookings");
    await page.getByLabel("Email", { exact: true }).fill(receptionistLogin);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
    const link = page.getByRole("link", { name: "Pesan kunjungan berikutnya", exact: true });
    const url = new URL(await link.getAttribute("href"), origin);
    assert.deepEqual([...url.searchParams].sort(), [["practitioner", baseline.booking.user_id], ["service", baseline.booking.service_type_id]]);
    await link.click();
    const calendar = page.getByRole("region", { name: "Tanggal reservasi" });
    await calendar.waitFor();
    const date = new Date(baseline.booking.date + "T12:00:00Z");
    const day = calendar.getByRole("button", { name: new Intl.DateTimeFormat("id-ID", { dateStyle: "full", timeZone: "Asia/Jakarta" }).format(date), exact: true });
    if (!await day.count()) await calendar.getByRole("button", { name: "Bulan berikutnya" }).click();
    await day.click();
    const slots = page.getByRole("region", { name: "Pilih waktu" });
    const occupied = slots.getByRole("button", { name: "10:30 Tidak tersedia", exact: true });
    await occupied.waitFor();
    assert.ok(await occupied.isDisabled());
    await slots.getByRole("button", { name: "11:00", exact: true }).click();
    await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
    await page.getByLabel("Nama lengkap").fill(patient);
    await page.getByLabel("Nomor WhatsApp").fill("080000000000");
    await page.getByRole("button", { name: "Konfirmasi reservasi" }).click();
    await page.getByRole("heading", { name: "Reservasi tercatat.", exact: true }).waitFor();
    assert.deepEqual(snapshot(3), baseline);
    assert.equal(occupiedReturnSlot(), occupiedBefore);
    const created = JSON.parse(sql(`SELECT to_jsonb(r) FROM (SELECT id, user_id, service_type_id, patient_name, date, start_time,
      total_price, dp_amount, payment_status, management_token, payment_url FROM bookings WHERE id NOT IN ('upgrade-booking', 'occupied-return-slot')) r`));
    assert.deepEqual([created.user_id, created.service_type_id, created.patient_name, created.date, created.start_time, created.total_price, created.payment_status],
      [baseline.booking.user_id, baseline.booking.service_type_id, patient, baseline.booking.date, JSON.parse(occupiedBefore).end_time, 350000, "UNPAID"]);
    assert.equal(sql("SELECT count(*) FROM payment_receipts"), "2");
    assert.equal(created.dp_amount, 175000);
    assert.equal(created.payment_url, "https://app.sandbox.midtrans.com/snap/v4/redirection/upgrade-checkout-" + created.id);
    await checkCheckoutRedirect(page, page.getByRole("link", { name: /Bayar DP/ }), created);
    console.log(JSON.stringify({ phase: "receptionist-return-visit", original: bookingId, newBooking: created.id, occupied: "10:30", booked: "11:00",
      originalReceipts: baseline.receipts.length, originalGross: baseline.gross, newReceipts: 0 }));
  } finally { await context.close(); }
}

async function account(context) {
  const response = await context.request.get(origin + "/api/auth/session");
  assert.equal(response.status(), 200);
  return (await response.json())?.user ?? null;
}

function checkReceiptAttribution(baseline) {
  const rows = JSON.parse(sql(`SELECT json_agg(r ORDER BY r.source) FROM
    (SELECT id,source,provider_id,service_type_id FROM payment_receipts WHERE booking_id = '${baseline.booking.id}') r`));
  assert.deepEqual(rows, baseline.receipts.map(receipt => ({
    id: receipt.id, source: receipt.source, provider_id: baseline.booking.user_id, service_type_id: baseline.booking.service_type_id,
  })));
  return rows;
}

async function checkOwnerOperations(context, practitionerContext, originalOwner, originalPractitioner, baseline, grossExport) {
  assert.deepEqual(await account(context), originalOwner);
  const newPassword = randomUUID();
  compose(["exec", "-T", "app", "node", "prisma/recover-owner.mjs", "--stdin"], JSON.stringify({ email: login, password: newPassword }));
  assert.equal(await account(context), null);
  assert.deepEqual(await account(practitionerContext), originalPractitioner);
  const page = await openAccount(context, login, newPassword);
  assert.deepEqual(await account(context), originalOwner);
  assert.deepEqual(snapshot(), baseline);

  await page.goto(origin + "/admin/bookings");
  await page.getByRole("button", { name: "Jadwalkan ulang " + patient, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Detail reservasi" });
  await dialog.getByLabel("Jam baru").selectOption("11:00");
  await captureEvidence(page, "jadwal-pemilik");
  await dialog.getByRole("button", { name: "Simpan jadwal" }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("status").filter({ hasText: "Jadwal kunjungan " + patient + " telah diperbarui." }).waitFor();
  const moved = snapshot();
  const { start_time: oldStart, end_time: oldEnd, ...original } = baseline.booking;
  const { start_time: newStart, end_time: newEnd, ...current } = moved.booking;
  assert.deepEqual(current, original);
  // The clinic's original 09:00 visit moved to 11:00 on the same Jakarta date.
  assert.equal(Date.parse(newStart + "Z") - Date.parse(oldStart + "Z"), 2 * 3_600_000);
  assert.equal(Date.parse(newEnd + "Z") - Date.parse(oldEnd + "Z"), 2 * 3_600_000);
  assert.equal(sql("SELECT reschedule_count,desk_reschedule_count FROM bookings"), "1|1");
  assert.deepEqual(moved.receipts, baseline.receipts);
  const receiptAttribution = checkReceiptAttribution(baseline);
  assert.deepEqual(await reports(page, baseline), grossExport);
  const cashier = await checkCashierReport(page, baseline);
  const dashboard = await checkDashboard(page, baseline);
  console.log(JSON.stringify({ phase: "after-owner-recovery-and-reschedule", ownerSessionRevoked: true,
    practitionerSessionRetained: true, originalStart: oldStart, ...moved, receiptAttribution, ...cashier, dashboard }));
}

async function checkClinicFollowUp(page, baseline, grossExport) {
  await page.goto(origin + "/admin/bookings");
  const dialog = page.getByRole("dialog", { name: "Detail reservasi" });
  const check = dialog.getByRole("button", { name: "Cek status Midtrans", exact: true });
  await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
  await check.click();
  await dialog.getByRole("status").filter({ hasText: /terverifikasi/i }).waitFor();
  await dialog.getByText("Lunas", { exact: true }).waitFor();
  assert.deepEqual(snapshot(), baseline);

  // Keep the migrated patient intact while exercising a separate missing-webhook case.
  const followUpPatient = "Pasien Tindak Lanjut";
  sql(`UPDATE organizations SET whatsapp_reminders_enabled = true, multiwa_url = 'http://127.0.0.1:1',
       multiwa_session_id = 'upgrade-test', multiwa_api_key = 'upgrade-test' WHERE slug = 'upgrade';
    INSERT INTO bookings (id,user_id,service_type_id,date,start_time,end_time,patient_name,patient_phone,
      total_price,dp_amount,payment_gateway,payment_due_at,whatsapp_reminder_opt_in,management_token,updated_at)
    SELECT '${followUpId}',user_id,service_type_id,date,start_time + interval '1 hour',end_time + interval '1 hour',
      '${followUpPatient}','0000000000',total_price,dp_amount,'MIDTRANS',now() + interval '30 minutes',true,gen_random_uuid()::text,now()
    FROM bookings WHERE id = '${bookingId}'`);
  await page.goto(origin + "/admin/bookings");
  const visit = page.getByRole("button", { name: "Detail reservasi " + followUpPatient, exact: true });
  await visit.click();
  await dialog.getByText("Belum bayar", { exact: true }).waitFor();
  const receiptQuery = `SELECT id,source,amount,received_at FROM payment_receipts WHERE booking_id = '${followUpId}'`;
  assert.equal(sql(receiptQuery), "");
  await dialog.getByRole("button", { name: "Bayar dengan DANA?" }).click();
  const danaTransactionId = "DANA-STATUS-FIXTURE";
  await dialog.getByLabel("ID transaksi DANA (opsional)").fill(danaTransactionId);
  await check.click();
  await dialog.getByText("Dibayar sebagian", { exact: true }).waitFor();
  const recovered = sql(receiptQuery);
  assert.match(recovered, /^[^|]+\|MIDTRANS\|175000\|[^|\r\n]+$/);
  await captureEvidence(page, "cek-status-midtrans");
  await callback(followUpId, danaTransactionId);
  assert.equal(sql(receiptQuery), recovered);

  // An ambiguous gateway outcome is a review item. Browsing must not retry the reminder.
  sql(`UPDATE booking_reminders SET status = 'FAILED', failure_reason = 'delivery_unknown', attempts = 1
    WHERE booking_id = '${followUpId}'`);
  const reminderQuery = `SELECT status,failure_reason,attempts FROM booking_reminders WHERE booking_id = '${followUpId}'`;
  assert.equal(sql(reminderQuery), "FAILED|delivery_unknown|1");
  await page.goto(origin + "/admin/bookings");
  await page.getByLabel("Hari kunjungan").selectOption({ label: "Hari ini dan besok" });
  await page.getByRole("checkbox", { name: "Pengingat perlu diperiksa" }).check();
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("heading", { name: "Pengingat perlu diperiksa", exact: true }).waitFor();
  await visit.waitFor();
  await page.getByText("Periksa riwayat MultiWA sebelum menghubungi pasien.", { exact: true }).filter({ visible: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).count(), 0);
  await captureEvidence(page, "pengingat-perlu-diperiksa");
  assert.equal(sql(reminderQuery), "FAILED|delivery_unknown|1");
  assert.deepEqual(snapshot(2), baseline);
  assert.deepEqual(await reports(page, baseline), grossExport);
  console.log(JSON.stringify({ phase: "after-clinic-follow-up", ...baseline, receiptAttribution: checkReceiptAttribution(baseline),
    recoveredBeforeWebhook: true, followUpReceipt: recovered, reminder: sql(reminderQuery) }));
}

function checkoutBooking() {
  return JSON.parse(sql(`SELECT row_to_json(b) FROM
    (SELECT id, management_token, status, start_time, end_time, payment_status, total_price, dp_amount, payment_ref_id, payment_url,
      (SELECT count(*) FROM payment_receipts WHERE booking_id = bookings.id) AS receipt_count
     FROM bookings WHERE patient_name = 'Pasien Checkout') b`));
}

async function checkCheckoutRedirect(page, link, booking) {
  const href = new URL(await link.getAttribute("href"), origin).href;
  assert.equal(href, origin + "/booking/manage/" + booking.management_token + "/pay");
  const redirect = await page.request.get(href, { maxRedirects: 0 });
  assert.equal(redirect.status(), 303);
  assert.equal(redirect.headers().location, booking.payment_url);
}

async function checkPublicCheckout(baseline, expectMissing = false) {
  const context = await browser.newContext({ timezoneId: "Asia/Jakarta" });
  try {
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByRole("button", { name: /Konsultasi Simulasi/ }).click();
    await page.getByRole("button", { name: "Pilih jadwal" }).click();
    await page.getByRole("region", { name: "Jadwal terdekat" }).getByRole("button").first().click();
    await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
    await page.getByLabel("Nama lengkap").fill("Pasien Checkout");
    await page.getByLabel("Nomor WhatsApp").fill("080000000000");
    await page.getByRole("button", { name: "Konfirmasi reservasi" }).click();
    await page.getByRole("heading", { name: "Reservasi tercatat." }).waitFor();
    const booking = checkoutBooking();
    assert.deepEqual([booking.status, booking.payment_status, booking.total_price, booking.dp_amount, booking.receipt_count],
      ["PENDING", "UNPAID", 350000, 175000, 0]);
    assert.deepEqual(snapshot(2), baseline);
    const pay = page.getByRole("link", { name: /Bayar DP/ });
    if (expectMissing) {
      assert.equal(await pay.count(), 0);
      assert.deepEqual([booking.payment_ref_id, booking.payment_url], [null, null]);
      console.log(JSON.stringify({ phase: "before-checkout-retry", booking: booking.id, receipts: booking.receipt_count }));
      return booking;
    }
    assert.match(await pay.innerText(), /Rp\s*175\.000/);
    const token = "upgrade-checkout-" + booking.id;
    const destination = "https://app.sandbox.midtrans.com/snap/v4/redirection/" + token;
    assert.deepEqual([booking.payment_ref_id, booking.payment_url], [token, destination]);
    await checkCheckoutRedirect(page, pay, booking);
    console.log(JSON.stringify({ phase: "public-checkout", booking: booking.id, deposit: booking.dp_amount, redirect: 303 }));
  } finally { await context.close(); }
}

async function checkOwnerCheckoutRetry(page, missing, baseline, fromQueue) {
  assert.deepEqual(checkoutBooking(), missing);
  const marker = page.getByRole("link", { name: /Tautan pembayaran belum tersedia/ });
  if (fromQueue) {
    await page.goto(origin + "/admin/dashboard");
    assert.match(await marker.innerText(), /1\s+reservasi/);
    await marker.click();
    await page.getByRole("heading", { name: "Tautan pembayaran belum tersedia", exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("checkout"), "missing");
    await page.getByText("1 reservasi", { exact: true }).waitFor();
    await captureEvidence(page, "antrean-sebelum-pemulihan");
  } else {
    await page.goto(origin + "/admin/bookings?" + new URLSearchParams({ search: "Pasien Checkout" }));
  }
  await page.getByRole("button", { name: "Detail reservasi Pasien Checkout" }).click();
  const detail = page.getByRole("dialog", { name: "Detail reservasi" });
  await detail.getByRole("button", { name: "Buat ulang tautan pembayaran" }).click();
  const link = detail.getByRole("link", { name: "Buka tautan pembayaran" });
  await link.waitFor();
  const token = "upgrade-checkout-" + missing.id;
  const recovered = checkoutBooking();
  assert.deepEqual(recovered, { ...missing, payment_ref_id: token,
    payment_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/" + token });
  await checkCheckoutRedirect(page, link, recovered);
  assert.deepEqual(snapshot(2), baseline);
  assert.equal(sql("SELECT count(*) FROM payment_receipts"), "2");
  checkReceiptAttribution(baseline);
  console.log(JSON.stringify({ phase: "owner-checkout-retry", booking: recovered.id, bookings: 2, redirect: 303,
    recoveredBookingReceipts: recovered.receipt_count, settledBookingReceipts: baseline.receipts.length, gross: baseline.gross }));
  if (!fromQueue) return;
  await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
  await page.getByText("Tidak ada reservasi yang memerlukan tautan pembayaran untuk filter ini.").waitFor();
  await page.goto(origin + "/admin/dashboard");
  await page.getByRole("heading", { name: "Dashboard", exact: true }).waitFor();
  assert.equal(await marker.count(), 0);

  await callback(missing.id);
  assert.deepEqual(checkoutBooking(), { ...recovered, status: "CONFIRMED", payment_status: "PARTIAL", receipt_count: 1 });
  await page.goto(origin + "/admin/bookings?" + new URLSearchParams({ search: "Pasien Checkout" }));
  await page.getByRole("button", { name: "Aksi reservasi Pasien Checkout" }).click();
  await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
  const cashier = page.getByRole("dialog", { name: "Pelunasan kasir" });
  await cashier.getByRole("radio", { name: "Tunai", exact: true }).check();
  await cashier.getByRole("button", { name: "Simpan pelunasan" }).click();
  await cashier.waitFor({ state: "hidden" });
  assert.deepEqual(checkoutBooking(), { ...recovered, status: "CONFIRMED", payment_status: "PAID", receipt_count: 2 });
  const paid = snapshot(2, missing.id);
  assert.equal(paid.receipts.find(receipt => receipt.source === "MANUAL").cashier_method, "CASH");
  await callback(missing.id);
  assert.deepEqual(snapshot(2, missing.id), paid);
  assert.deepEqual(snapshot(2), baseline);
  await reports(page, paid);
  await checkDashboard(page, { receipts: [...baseline.receipts, ...paid.receipts] });
  console.log(JSON.stringify({ phase: "recovered-booking-paid", booking: missing.id, receipts: paid.receipts,
    gross: paid.gross, balanceDue: paid.balanceDue, queueRemaining: 0 }));
}

async function recordFixtureRefund(page, receipt, amount, reason, method, effectiveAt) {
  await page.goto(origin + "/admin/reports?" + new URLSearchParams({ booking: receipt.booking_id, period: receiptDay(receipt) }));
  await page.getByText("Catat pengembalian dana", { exact: true }).click();
  await page.getByLabel("Penerimaan asal").selectOption(receipt.id);
  if (method) await page.getByLabel("Cara pengembalian").selectOption(method);
  if (effectiveAt) await page.getByLabel(/Waktu pengembalian/).fill(effectiveAt);
  await page.getByLabel("Jumlah pengembalian").fill(String(amount));
  await page.getByLabel("Alasan pengembalian").fill(reason);
  await page.getByRole("button", { name: "Simpan pengembalian" }).click();
  await page.getByRole("region", { name: "Rincian pengembalian" }).getByText(reason, { exact: true }).waitFor();
}

async function closeFixtureDay(page, baseline, oldRefund, owner) {
  const period = sql("SELECT (refunded_at AT TIME ZONE 'Asia/Jakarta')::date FROM payment_refunds");
  await page.goto(origin + "/admin/reports?period=" + period);
  await page.getByText("Cocokkan kas fisik", { exact: true }).click();
  await page.getByLabel("Saldo awal laci (Rp)").fill("100.000");
  const cashForDay = baseline.receipts.some(row => row.cashier_method === "CASH" && receiptDay(row) === period) ? 175000 : 0;
  const expected = 100000 + cashForDay - oldRefund.amount;
  await page.getByLabel("Uang fisik terhitung (Rp)").fill(String(expected - 5000));
  await page.getByLabel("Catatan petugas (opsional)").fill("Serah terima klinik simulasi");
  await page.getByRole("button", { name: "Simpan tutup kas" }).click();
  await page.getByRole("region", { name: "Tutup kas tersimpan" }).waitFor();
  const saved = JSON.parse(sql("SELECT to_jsonb(c) FROM daily_cash_closings c"));
  assert.deepEqual([saved.period, saved.opening, saved.cash_in, saved.cash_out, saved.counted, saved.closed_by_id, saved.note],
    [period, 100000, cashForDay, oldRefund.amount, expected - 5000, owner.id, "Serah terima klinik simulasi"]);
  return saved;
}

async function reviewFixtureDay(page, baseline, deposit, original) {
  const dailyUrl = origin + "/admin/reports?period=" + original.period;
  const refundTime = sql("SELECT to_char(refunded_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD\"T\"HH24:MI') FROM payment_refunds");
  await recordFixtureRefund(page, deposit, 10000, "Pengembalian susulan klinik simulasi", "CASH", refundTime);
  await page.goto(dailyUrl);
  const record = page.getByRole("region", { name: "Tutup kas tersimpan" });
  const changes = record.getByRole("region", { name: "Transaksi susulan" });
  await changes.getByText(/Catatan lama/).waitFor();
  assert.equal(await changes.getByRole("listitem").count(), 0);
  assert.match(await changes.innerText(), /10\.000/);
  const note = "Bukti pengembalian Rp10.000 sudah diperiksa.";
  await record.getByLabel("Catatan pemeriksaan").fill(note);
  await record.getByRole("button", { name: "Tandai sudah diperiksa" }).click();
  await record.getByText("Sudah diperiksa", { exact: true }).waitFor();
  compose(["restart", "app"]);
  compose(["up", "-d", "--no-build", "--pull", "never", "--wait"]);
  await waitForPublicWebhook();
  await page.goto(dailyUrl);
  await record.getByText(note, { exact: true }).waitFor();
  await recordFixtureRefund(page, deposit, 5000, "Pengembalian kedua klinik simulasi", "CASH", refundTime);
  await page.goto(origin + "/admin/reports?period=" + original.period.slice(0, 7));
  const month = page.getByRole("region", { name: "Riwayat tutup kas" });
  await month.getByRole("listitem").filter({ hasText: "Perlu diperiksa" }).getByRole("link").click();
  const added = changes.getByRole("listitem");
  await added.first().waitFor();
  assert.equal(await added.count(), 1);
  assert.match(await added.innerText(), /5\.000/);
  await record.getByText(note, { exact: true }).waitFor();
  assert.match(await record.innerText(), /Kurang\s*Rp\s*5\.000/);
  assert.deepEqual(JSON.parse(sql("SELECT json_agg(c) FROM daily_cash_closings c")),
    [{ ...original, membership_token: null, entry_keys: [] }]);
  assert.equal(sql("SELECT count(*) FROM daily_cash_closing_reviews"), "1");
  assert.equal(sql("SELECT sum(amount), count(*) FROM payment_refunds"), "65000|3");
  assert.deepEqual(snapshot(), baseline);
  console.log(JSON.stringify({ phase: "reviewed-cash-closing", gross: baseline.gross, receipts: baseline.receipts.length,
    balanceDue: baseline.balanceDue, originalVariance: original.counted - (original.opening + original.cash_in - original.cash_out),
    reviews: 1, historicalCashChange: -10000, subsequentCashRefund: 5000, reopenedAfterRestart: true }));
}

try {
  const fromId = docker(["image", "inspect", fromImage, "--format", "{{.Id}}"]);
  const toId = docker(["image", "inspect", toImage, "--format", "{{.Id}}"]);
  assert.notEqual(fromId, toId);
  const boot = () => {
    try {
      compose(["up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "270"]);
    } catch (error) {
      // Collect only the service state before the temporary project is removed.
      try {
        execFileSync("sh", ["scripts/check-startup.sh", ...composeArgs.slice(1)], {
          cwd: root, env: { ...env, MSYS_NO_PATHCONV: "1" }, stdio: "inherit", timeout: 25_000,
        });
      } catch { /* A failing service also gives the diagnostic a non-zero exit code. */ }
      throw error;
    }
  };
  boot();
  const before = deployment();
  const versions = {
    "2.8.0": { next: "2.9.0", migrations: ["20261202100000_booking_reminders", "20261202100000_payment_refunds"] },
    "2.9.0": { next: "2.10.0", migrations: ["20261202120100_cashier_method", "20261203090000_receptionist_role"] },
    "2.10.0": { next: "2.11.0", migrations: ["20261203110000_staff_deactivation",
      "20261203141000_booking_transfers", "20261203150000_receipt_attribution"] },
    "2.11.0": { next: "2.12.0", migrations: ["20261203170000_account_session_version"] },
    "2.12.0": { next: "2.13.0", migrations: [] },
    "2.13.0": { next: "2.13.1", migrations: [] },
    "2.13.1": { next: "2.13.2", migrations: [] },
    "2.13.2": { next: "2.14.0", migrations: [] },
    "2.14.0": { next: "2.15.0", migrations: ["20261204090000_refund_method"] },
    "2.15.0": { next: "2.16.0", migrations: ["20261204100000_daily_cash_closings"] },
    "2.16.0": { next: "2.17.0", migrations: ["20261204110000_cash_closing_reviews"] },
    "2.17.0": { next: "2.18.0", migrations: [] },
    "2.18.0": { next: "2.19.0", migrations: [] },
    "2.19.0": { next: "2.19.1", migrations: [] },
    "2.19.1": { next: "2.20.0", migrations: ["20261214090000_overpayment_reviews"] },
    "2.20.0": { next: "2.20.1", migrations: [] },
    "2.20.1": { next: "2.21.0", migrations: [
      "20261214130000_expired_deposit_reviews", "20261214160000_midtrans_reconciliation",
    ] },
    "2.21.0": { next: "2.22.0", migrations: [
      "20261214170000_waitlist", "20261214173000_booking_series",
    ] },
    "2.22.0": { next: "2.22.1", migrations: [] },
    "2.22.1": { next: "2.23.0", migrations: ["20261214190000_waitlist_contact"] },
    "2.23.0": { next: "2.23.1", migrations: [] },
    "2.23.1": { next: "2.24.0", migrations: [] },
    "2.24.0": { next: "2.25.0", migrations: ["20261215090000_series_changes"] },
    "2.25.0": { next: "2.25.1", migrations: [] },
    "2.25.1": { next: "2.26.0", migrations: [] },
    "2.26.0": { next: "2.27.0", migrations: [] },
    "2.27.0": { next: "2.27.1", migrations: ["20261215170000_whatsapp_restore_guard"] },
    "2.27.1": { next: "2.28.0", migrations: ["20261215173000_whatsapp_follow_ups"] },
    "2.28.0": { next: "2.28.1", migrations: [] },
    "2.28.1": { next: "2.29.0", migrations: ["20261215210000_whatsapp_handling"] },
    "2.29.0": { next: "2.30.0", migrations: [] },
    "2.30.0": { next: "2.31.0", migrations: ["20261216010000_deposit_review_requests"] },
    "2.31.0": { next: "2.32.0", migrations: ["20261220010000_deposit_request_decisions"] },
    "2.32.0": { next: "2.32.1", migrations: [] },
    "2.32.1": { next: "2.33.0", migrations: [] },
    "2.33.0": { next: "2.34.0", migrations: [] },
    "2.34.0": { next: "2.35.0", migrations: ["20261220130000_midtrans_outage_recovery"] },
    "2.35.0": { next: "2.35.1", migrations: [] },
    "2.35.1": { next: "2.36.0", migrations: ["20261220150000_midtrans_no_receipt_decision"] },
    "2.36.0": { next: "2.36.1", migrations: [] },
    "2.36.1": { next: "2.37.0", migrations: ["20261221090000_patient_cancellation_review"] },
    "2.37.0": { next: "2.38.0", migrations: ["20261221130000_clinic_cancellation_review"] },
    "2.38.0": { next: "2.38.1", migrations: [] },
    "2.38.1": { next: "2.38.2", migrations: [] },
    "2.38.2": { next: "2.39.0", migrations: ["20261222100000_mixed_payment_cancellations"] },
    "2.39.0": { next: "2.40.0", migrations: ["20261222110000_cashier_cancellation_reviews"] },
    "2.40.0": { next: "2.41.0", migrations: ["20261223100000_cancelled_cashier_midtrans"] },
    "2.41.0": { next: "2.42.0", migrations: ["20261224100000_cancelled_full_midtrans"] },
    "2.42.0": { next: "2.43.0", migrations: [] },
    "2.43.0": { next: "2.43.1", migrations: [] },
  };
  assert.ok(versions[before.version], "Unsupported fixture release " + before.version);
  const checkDeactivation = before.version === "2.10.0";
  const checkRecovery = before.version === "2.11.0";
  const checkFollowUp = before.version === "2.12.0";
  const checkCheckout = before.version === "2.13.0";
  const checkCheckoutQueue = before.version === "2.13.2";
  const checkCheckoutRetry = before.version === "2.13.1" || checkCheckoutQueue;
  const checkRefundMethod = before.version === "2.14.0";
  const checkCashClosing = before.version === "2.15.0";
  const checkClosingReview = before.version === "2.16.0";
  const checkRestore = before.version === "2.17.0";
  const checkReturnVisit = before.version === "2.18.0";
  const checkStaleReview = before.version === "2.19.0";
  const checkMidtransHistory = ["2.35.0", "2.35.1", "2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version);
  const checkCrossDayHandoff = checkMidtransHistory || ["2.32.1", "2.33.0", "2.34.0"].includes(before.version);
  const checkOperationsHistory = before.version === "2.32.0" || checkCrossDayHandoff;
  const checkExpiredRequest = before.version === "2.31.0" || checkOperationsHistory;
  const checkDepositRequest = before.version === "2.30.0" || checkExpiredRequest;
  const checkToday = before.version === "2.29.0" || checkDepositRequest;
  const checkSeriesManagement = checkToday || ["2.24.0", "2.25.0", "2.25.1", "2.26.0", "2.27.0", "2.27.1", "2.28.0", "2.28.1"].includes(before.version);
  const hasWaitingList = checkSeriesManagement || ["2.22.0", "2.22.1", "2.23.0", "2.23.1"].includes(before.version);
  const checkClinicOperations = before.version === "2.21.0" || hasWaitingList;
  const closedBeforeUpgrade = before.version === "2.20.1" || checkClinicOperations;
  const concurrentRefund = before.version === "2.20.0" || closedBeforeUpgrade;
  const overpayment = before.version === "2.19.1" || concurrentRefund ? await import("./fixtures/upgrade-overpayment.mjs") : null;
  const refundSource = concurrentRefund ? "MANUAL" : "MIDTRANS";
  const simulateCheckout = checkCheckout || checkCheckoutRetry || checkReturnVisit;
  const needsCashRefund = checkCashClosing || checkClosingReview;
  const usesCashFixture = needsCashRefund || checkRestore || checkReturnVisit || checkStaleReview || Boolean(overpayment);
  const existingAttribution = checkRecovery || checkFollowUp || checkCheckout || checkCheckoutRetry || checkRefundMethod || usesCashFixture;
  const supportsCashierMethod = checkDeactivation || existingAttribution;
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
      const hashedPassword = await require("bcryptjs").hash(process.env.FIXTURE_PASSWORD,4);
      await db.user.create({data:{name:"Kasir Simulasi",email:${JSON.stringify(login)},role:"OWNER",hashedPassword,organizationId:org.id}});
      if (${checkDepositRequest}) await db.user.create({data:{name:"Resepsionis Simulasi",email:${JSON.stringify(receptionistLogin)},
        role:"RECEPTIONIST",hashedPassword,organizationId:org.id}});
      const user = await db.user.create({data:{name:${JSON.stringify(practitionerName)},email:${JSON.stringify(practitionerLogin)},
        role:"STAFF",hashedPassword,organizationId:org.id}});
      const svc = await db.serviceType.create({data:{userId:user.id,name:"Konsultasi Simulasi",price:350000,duration:30,dpPercentage:${simulateCheckout || overpayment ? 50 : 0}}});
      const start = new Date(); start.setDate(start.getDate()+${checkFollowUp ? 1 : 3}); start.setHours(9,0,0,0);
      await db.schedule.create({data:{userId:user.id,dayOfWeek:start.getDay(),startTime:"09:00",endTime:${JSON.stringify(checkStaleReview ? "14:00" : "12:00")}}});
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
  const page = await openAccount(context, login);
  let practitionerContext, originalOwner, originalPractitioner;
  if (supportsCashierMethod) {
    practitionerContext = await browser.newContext();
    const practitionerPage = await openAccount(practitionerContext, practitionerLogin);
    await practitionerPage.close();
    originalOwner = await account(context);
    originalPractitioner = await account(practitionerContext);
    assert.deepEqual([originalOwner.email, originalOwner.role, originalPractitioner.email, originalPractitioner.role],
      [login, "OWNER", practitionerLogin, "STAFF"]);
  }
  await page.goto(origin + "/admin/bookings");
  await page.getByRole("button", { name: "Aksi reservasi " + patient }).click();
  const settled = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/admin/bookings");
  await page.getByRole("button", { name: /Catat pelunasan kasir/ }).click();
  if (supportsCashierMethod) {
    const settlement = page.getByRole("dialog", { name: "Pelunasan kasir" });
    await settlement.getByRole("radio", { name: usesCashFixture ? "Tunai" : "Transfer bank" }).check();
    await settlement.getByRole("button", { name: "Simpan pelunasan" }).click();
  }
  assert.equal((await settled).status(), 200);
  const baseline = snapshot();
  const cashierMethod = usesCashFixture ? "CASH" : supportsCashierMethod ? "BANK_TRANSFER" : null;
  assert.deepEqual(baseline.receipts.map(receipt => receipt.cashier_method), [cashierMethod, null]);
  if (supportsCashierMethod) assert.equal(baseline.booking.user_id, originalPractitioner.id);
  if (existingAttribution) checkReceiptAttribution(baseline);
  const grossExport = await reports(page, baseline);
  const depositReceipt = baseline.receipts.find(row => row.source === "MIDTRANS");
  let oldRefund, savedClosing;
  if (checkRefundMethod || needsCashRefund) {
    const amount = usesCashFixture ? 50000 : 25000;
    await recordFixtureRefund(page, depositReceipt, amount, "Arsip simulasi sebelum upgrade", usesCashFixture ? "CASH" : undefined);
    oldRefund = JSON.parse(sql("SELECT to_jsonb(f) FROM payment_refunds f"));
    assert.equal(oldRefund.amount, amount);
    assert.equal(oldRefund.receipt_id, depositReceipt.id);
  }
  if (checkClosingReview) savedClosing = await closeFixtureDay(page, baseline, oldRefund, originalOwner);
  let lateVisit, lateBefore, lateExport, latePaid, closedReview;
  if (overpayment) {
    // v2.19.1 upgrades an open review, v2.20.0 races two refunds on the target
    // image, and v2.20.1 already has a closed review that must survive migration.
    const token = appNode(`
      const { PrismaClient } = require("@prisma/client");
      const { PrismaPg } = require("@prisma/adapter-pg");
      const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
      (async () => {
        const first = await db.booking.findUniqueOrThrow({ where: { id: ${JSON.stringify(bookingId)} } });
        const startTime = new Date(first.startTime);
        startTime.setHours(10, 0, 0, 0);
        const visit = await db.booking.create({ data: { id: ${JSON.stringify(lateBookingId)}, userId: first.userId,
          serviceTypeId: first.serviceTypeId, date: first.date, startTime, endTime: new Date(+startTime + 1800000),
          patientName: ${JSON.stringify(latePatient)}, patientPhone: "0000000001", status: "CONFIRMED",
          totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS" } });
        console.log(visit.managementToken);
      })().finally(() => db.$disconnect());
    `);
    lateVisit = { origin, bookingId: lateBookingId, patientName: latePatient, token, concurrentRefund, notify: () => callback(lateBookingId) };
    const { refundDay } = await overpayment.prepareOverpayment({ ...lateVisit, page });
    lateVisit.refundDay = refundDay;
    lateBefore = lateDepositLedger(concurrentRefund ? null : refundSource);
    assert.equal(lateBefore.booking.payment_status, "REVIEW");
    if (closedBeforeUpgrade) {
      await finishReview(page, before.version);
      lateBefore = latePaid;
    }
    lateExport = await reports(page, lateBefore);
    console.log(JSON.stringify({ phase: "late-deposit-before", version: before.version, ...lateBefore }));
  }
  const dashboardLedger = lateBefore ? { receipts: [...baseline.receipts, ...lateBefore.receipts] } : baseline;
  // Create the series on the previous release and preserve the original desk consent.
  if (checkSeriesManagement) await createWeeklyVisits(page);
  const previousSeries = checkSeriesManagement ? weeklyVisits() : null;
  if (checkSeriesManagement) {
    assert.equal(previousSeries.length, 2);
    for (const visit of previousSeries) {
      assert.deepEqual([visit.start_time, visit.end_time, visit.reschedule_count, visit.desk_reschedule_count, visit.receipts],
        [visit.date + "T02:00:00", visit.date + "T02:30:00", 0, 0, 0]);
    }
  }
  // Keep the authenticated session, while releasing the old build's pending client navigations.
  await page.close();
  let dashboardBefore;
  if (supportsCashierMethod) {
    const cashierReport = await context.newPage();
    await checkCashierReport(cashierReport, baseline);
    dashboardBefore = await checkDashboard(cashierReport, dashboardLedger);
    await cashierReport.close();
  }
  console.log(JSON.stringify({ phase: "before", ...before, ...baseline, dashboard: dashboardBefore }));
  const recoveredDatabase = checkRestore ? restoreFixtureBackup(["1", String(baseline.gross), "--paid-bookings", "1",
    "--receipts", String(baseline.receipts.length), "--refunds", "0", "--closings", "0", "--reviews", "0"]) : null;
  const missingCheckout = checkCheckoutRetry ? await checkPublicCheckout(baseline, true) : null;
  const occupiedBefore = checkReturnVisit ? prepareReturnVisit() : null;
  let verifyStaleReview;
  if (checkStaleReview) {
    const { prepareStaleReview } = await import("./fixtures/upgrade-schedule-review.mjs");
    checkReviewedVisit(baseline, 9, 0);
    verifyStaleReview = await prepareStaleReview({ browser, origin, password, practitionerLogin, patient, bookingId, baseline, sql, appNode });
  }
  const missedId = "upgrade-missed-webhook";
  const missedPhone = { "2.38.0": "447700900123", "2.38.1": "81 90-1234-5678", "2.38.2": "81 90-1234-5678", "2.39.0": "81 90-1234-5678", "2.40.0": "81 90-1234-5678", "2.41.0": "81 90-1234-5678", "2.42.0": "81 90-1234-5678", "2.43.0": "81 90-1234-5678" }[before.version] ?? "0000000002";
  const priorPortalId = ["2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version) ? "upgrade-patient-cancelled" : null;
  const mixedId = ["2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version) ? "upgrade-cancelled-paid" : null;
  const cashierCases = ["2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version) ? [
    { id: "upgrade-cash", method: "CASH", dp: 0, clinic: true },
    { id: "upgrade-transfer", method: "BANK_TRANSFER", dp: 175000, clinic: false },
  ] : [];
  if (["2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version)) cashierCases.push(
    { id: "upgrade-cash-before-dp", method: "CASH", dp: 175000, clinic: false, onlineTiming: "before" },
    { id: "upgrade-transfer-after-dp", method: "BANK_TRANSFER", dp: 175000, clinic: true, onlineTiming: "after" },
  );
  if (["2.41.0", "2.42.0", "2.43.0"].includes(before.version)) cashierCases.push(
    { id: "upgrade-cash-before-full", method: "CASH", dp: 350000, clinic: false, onlineTiming: "before" },
    // Legacy full checkouts kept a zero dp_amount. Their receipt and callback still carry the service price.
    { id: "upgrade-transfer-after-full", method: "BANK_TRANSFER", dp: 0, clinic: true, onlineTiming: "after" },
  );
  const fullExpiryId = ["2.42.0", "2.43.0"].includes(before.version) ? "upgrade-expired-full" : null;
  const cancellations = [];
  let expiredRequest;
  let verifyOpenMidtransReview;
  if (closedBeforeUpgrade) {
    // Use the same slot for all orders even if the rehearsal crosses local midnight.
    const fixtureDay = Date.now();
    const issueOrder = (id, name, phone) => appNode(`
      const { PrismaClient } = require("@prisma/client");
      const { PrismaPg } = require("@prisma/adapter-pg");
      const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
      (async () => {
        const first = await db.booking.findUniqueOrThrow({ where: { id: ${JSON.stringify(bookingId)} } });
        const startTime = new Date(+first.startTime + 7200000);
        if (${checkToday}) {
          const today = new Date(${fixtureDay});
          startTime.setFullYear(today.getFullYear(), today.getMonth(), today.getDate());
        }
        const date = new Date(Date.UTC(startTime.getFullYear(), startTime.getMonth(), startTime.getDate()));
        await db.booking.create({ data: { id: ${JSON.stringify(id)}, userId: first.userId,
          serviceTypeId: first.serviceTypeId, date, startTime, endTime: new Date(+startTime + 1800000),
          patientName: ${JSON.stringify(name)}, patientPhone: ${JSON.stringify(phone)}, paymentGateway: "MIDTRANS",
          paymentRefId: ${JSON.stringify("fixture-" + id)}, paymentDueAt: new Date(Date.now() + 1800000),
          ${checkClinicOperations ? "midtransNextCheckAt: new Date(Date.now() + 120000)," : ""}
          totalPrice: 350000, dpAmount: 175000 } });
      })().finally(() => db.$disconnect());
    `);
    if (checkExpiredRequest) {
      const expireOrder = (order, amount) => sql(`UPDATE bookings SET status = 'CANCELLED', payment_status = 'FAILED',
        dp_amount = ${amount}, payment_due_at = CURRENT_TIMESTAMP, payment_expired_at = CURRENT_TIMESTAMP,
        midtrans_next_check_at = NULL, cancel_reason = 'Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.'
        WHERE id = '${order}'`);
      // Keep one real receptionist request open across expiry, upgrade and recovery.
      const id = "upgrade-expired-request";
      issueOrder(id, "Simulasi kedaluwarsa", "0000000003");
      expiredRequest = await markDepositForOwner(id, "Simulasi kedaluwarsa");
      expireOrder(id, 175000);
      if (fullExpiryId) {
        issueOrder(fullExpiryId, "Simulasi kedaluwarsa penuh", "0000000013");
        expireOrder(fullExpiryId, 350000);
      }
    }
    if (checkMidtransHistory) verifyOpenMidtransReview = prepareOpenMidtransReview(issueOrder);
    if (priorPortalId) {
      // An unpaid portal cancellation already has an explicit origin in v2.37.0.
      issueOrder(priorPortalId, "Simulasi pembatalan pasien", "0000000005");
      sql(`UPDATE bookings SET status = 'CANCELLED', patient_cancelled_at = CURRENT_TIMESTAMP,
        cancel_reason = 'Dibatalkan oleh pasien melalui portal', midtrans_next_check_at = NULL
        WHERE id = '${priorPortalId}'`);
    }
    if (mixedId) {
      // A prior month's two receipts should never inflate this month's dashboard.
      issueOrder(mixedId, "Simulasi batal setelah lunas", "0000000006");
      sql(`UPDATE bookings SET status='CANCELLED', payment_status='PAID', patient_cancelled_at=CURRENT_TIMESTAMP,
        cancel_reason='Dibatalkan oleh pasien melalui portal', midtrans_next_check_at=NULL WHERE id='${mixedId}';
        INSERT INTO payment_receipts(id, booking_id, source, amount, cashier_method, received_at)
          VALUES ('old-dp','${mixedId}','MIDTRANS',175000,NULL,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '45 days'),
                 ('old-cash','${mixedId}','MANUAL',175000,'CASH',(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '45 days');`);
      // v2.39 already routed a mixed cancellation to the owner's queue.
      if (before.version !== "2.38.2") {
        sql(`UPDATE bookings SET payment_status='REVIEW', midtrans_review_reason='PATIENT_CANCELLED' WHERE id='${mixedId}'`);
      }
      const original = bookingLedger(mixedId, "CANCELLED");
      assert.equal(original.booking.payment_status, before.version === "2.38.2" ? "PAID" : "REVIEW");
      cancellations.push({ original });
    }
    for (const [index, cashier] of cashierCases.entries()) {
      const { id, method, dp, clinic, onlineTiming } = cashier;
      const full = onlineTiming && (dp === 0 || dp === 350000);
      const label = full ? "Simulasi kasir dan Midtrans " : onlineTiming ? "Simulasi kasir dan DP " : "Simulasi kasir ";
      issueOrder(id, label + method, String(index + 7).padStart(10, "0"));
      // Offline returns were queued in v2.40, deposits in v2.41 and duplicate full payments in v2.42.
      const status = before.version === "2.39.0" ? "PAID" : "REVIEW";
      const queued = onlineTiming && (["2.42.0", "2.43.0"].includes(before.version) || (before.version === "2.41.0" && !full));
      const reason = queued ? (clinic ? "'CLINIC_CANCELLED'" : "'PATIENT_CANCELLED'")
        : onlineTiming === "before" ? "'OVERPAYMENT'" : "NULL";
      const paidAt = "(date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '45 days')";
      const cancelledAt = onlineTiming ? `(${paidAt} + interval '2 hours') AT TIME ZONE 'UTC'` : "CURRENT_TIMESTAMP";
      const marker = clinic
        ? `clinic_cancelled_at=${cancelledAt}, clinic_cancelled_by_id=u.id,
           clinic_cancelled_by_name=u.name, clinic_cancelled_by_role=u.role`
        : `patient_cancelled_at=${cancelledAt}, cancel_reason='Dibatalkan oleh pasien melalui portal'`;
      const checkout = onlineTiming ? `midtrans_review_reason=${reason}`
        : "payment_gateway=NULL, payment_ref_id=NULL, payment_due_at=NULL";
      sql(`UPDATE bookings SET status='CANCELLED', payment_status='${status}', dp_amount=${dp}, ${marker},
          ${checkout}, midtrans_next_check_at=NULL
        FROM users u WHERE bookings.id='${id}' AND u.id='${originalOwner.id}';
        INSERT INTO payment_receipts(id, booking_id, source, amount, cashier_method, received_at)
          VALUES ('old-${id}','${id}','MANUAL',350000,'${method}',${paidAt})
          ${onlineTiming ? `, ('dp-${id}','${id}','MIDTRANS',${dp || 350000},NULL,${paidAt} + interval '${onlineTiming === "before" ? 1 : 3} hours')` : ""};`);
      const original = bookingLedger(id, "CANCELLED", cashier);
      assert.equal(original.booking.payment_status, status);
      cancellations.push({ original, cashier });
    }
    // The next patient's issued Snap order has no callback before the upgrade.
    issueOrder(missedId, "Simulasi otomatis", missedPhone);
  }
  const bookingCount = (closedBeforeUpgrade ? 3 : missingCheckout || occupiedBefore || overpayment ? 2 : 1)
    + (previousSeries?.length ?? 0) + (expiredRequest ? 1 : 0) + (verifyOpenMidtransReview ? 1 : 0)
    + (priorPortalId ? 1 : 0) + (fullExpiryId ? 1 : 0) + cancellations.length;
  if (hasWaitingList) {
    sql(`INSERT INTO waitlist_entries (id, organization_id, service_type_id, patient_name, patient_phone, start_time)
      SELECT 'upgrade-queue', u.organization_id, b.service_type_id, 'Pasien Antrean Awal', '+6281200000122', b.start_time
      FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.id='${bookingId}'`);
  }
  const existingQueue = hasWaitingList && sql("SELECT to_jsonb(w) FROM waitlist_entries w WHERE id='upgrade-queue'");
  if (hasWaitingList) assert.ok(existingQueue);
  const readBookings = () => JSON.parse(sql("SELECT json_agg(b ORDER BY b.id) FROM bookings b"));
  const legacyBookings = ["2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0"].includes(before.version) ? readBookings() : null;
  env.NEXCAL_IMAGE = toImage;
  if (checkCrossDayHandoff) {
    mkdirSync(recoveryDir, { mode: 0o755 });
    env.NEXCAL_RECOVERY_HEALTH_DIR = recoveryDir;
    composeArgs.push("-f", "docker-compose.recovery-health.yml");
  }
  env.NEXCAL_TEST_MIDTRANS_CHECKOUT = simulateCheckout ? "1" : "0";
  env.NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT = missingCheckout?.id ?? "";
  boot();
  const after = deployment();
  // These direct upgrades skip only releases without schema changes.
  const directUpgrades = {
    "2.22.0->2.23.0": "2.22.1",
    "2.23.0->2.24.0": "2.23.1",
    "2.32.1->2.34.0": "2.33.0",
    "2.35.0->2.36.0": "2.35.1",
    "2.36.0->2.37.0": "2.36.1",
  };
  const upgrade = versions[directUpgrades[before.version + "->" + after.version] ?? before.version];
  assert.equal(after.version, upgrade.next);
  assert.notEqual(after.version, before.version);
  assert.equal(after.imageId, toId);
  assert.equal(after.dbContainer, before.dbContainer);
  assert.equal(after.volume, before.volume);
  assert.ok(before.migrations.every(m => after.migrations.includes(m)));
  const migrationsInImage = JSON.parse(appNode(`
    const dirs = require("node:fs").readdirSync("prisma/migrations", {withFileTypes: true});
    console.log(JSON.stringify(dirs.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()));
  `));
  assert.deepEqual(after.migrations, migrationsInImage);
  const added = after.migrations.filter(m => !before.migrations.includes(m));
  assert.deepEqual(added, upgrade.migrations);
  let originalCancellations;
  if (["2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(after.version)) {
    assert.equal(legacyBookings.length, bookingCount);
    assert.ok(legacyBookings.find(row => row.id === priorPortalId)?.patient_cancelled_at);
    assert.ok(legacyBookings.some(row => row.payment_expired_at));
    const expected = after.version === "2.38.0" ? legacyBookings.map(row => ({
      ...row, clinic_cancelled_at: null, clinic_cancelled_by_id: null,
      clinic_cancelled_by_name: null, clinic_cancelled_by_role: null,
    })) : legacyBookings.map(row => {
      if (row.id === mixedId) return { ...row, payment_status: "REVIEW", midtrans_review_reason: "PATIENT_CANCELLED" };
      const cashier = cashierCases.find(c => c.id === row.id);
      if (cashier?.onlineTiming) {
        assert.equal(row.payment_gateway, "MIDTRANS");
        const target = cashier.clinic ? "CLINIC_CANCELLED" : "PATIENT_CANCELLED";
        const queued = ["2.42.0", "2.43.0"].includes(before.version) || (before.version === "2.41.0" && cashier.dp === 175000);
        assert.equal(row.midtrans_review_reason, queued ? target : cashier.onlineTiming === "before" ? "OVERPAYMENT" : null);
        return { ...row, midtrans_review_reason: target };
      }
      if (cashier) return { ...row, payment_status: "REVIEW" };
      return row;
    });
    assert.deepEqual(readBookings(), expected);
    assert.equal(sql(`SELECT 'CLINIC_CANCELLED'::"MidtransReviewReason"`), "CLINIC_CANCELLED");
    originalCancellations = expected.filter(row => row.status === "CANCELLED" &&
      !cancellations.some(c => c.original.booking.id === row.id));
  }
  if (after.version === "2.37.0") {
    // Even cancelled bookings with a reason string lack proof that the patient cancelled.
    assert.equal(legacyBookings.length, bookingCount);
    assert.ok(legacyBookings.some(row => row.status === "CANCELLED"));
    assert.deepEqual(readBookings(), legacyBookings.map(row => ({ ...row, patient_cancelled_at: null })));
    assert.equal(sql(`SELECT 'PATIENT_CANCELLED'::"MidtransReviewReason"`), "PATIENT_CANCELLED");
  }
  verifyOpenMidtransReview?.(after.version, "upgraded-midtrans-review");
  const checkHandling = ["2.29.0", "2.30.0", "2.31.0", "2.32.0", "2.32.1", "2.33.0", "2.34.0", "2.35.0", "2.35.1", "2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(after.version);
  if (checkDepositRequest) assert.equal(sql("SELECT count(*) FROM deposit_review_requests"), expiredRequest ? "1" : "0");
  if (checkHandling || ["2.27.1", "2.28.0", "2.28.1"].includes(after.version)) {
    assert.equal(sql("SELECT id FROM whatsapp_delivery_guard"), "1");
    assert.equal(sql("SELECT count(*) FROM whatsapp_restored_pending"), "0", "A live upgrade must keep pending messages active");
  }
  if (checkHandling) {
    assert.equal(sql("SELECT count(*) FROM whatsapp_handling_events"), "0", "Upgrades must not assign a case to a staff member");
  }
  if (checkHandling || ["2.28.0", "2.28.1"].includes(after.version)) {
    const issues = sql("SELECT count(*) FROM whatsapp_follow_ups WHERE reviewed_at IS NULL");
    assert.equal(issues, sql(`SELECT (SELECT count(*) FROM booking_reminders WHERE status = 'FAILED') +
      (SELECT count(*) FROM booking_lifecycle_jobs WHERE channel = 'whatsapp' AND kind <> 'skip'
        AND state IN ('attention', 'failed'))`));
  }
  if (after.version === "2.23.0") {
    assert.equal(sql("SELECT count(*) FROM waitlist_events"), "0");
    assert.equal(sql("SELECT count(*) FROM waitlist_entries WHERE last_event_id IS NOT NULL"), "0");
  }
  if (checkClinicOperations) {
    assert.equal(sql("SELECT count(*) FROM waitlist_entries"), hasWaitingList ? "1" : "0");
    assert.equal(sql("SELECT count(*) FROM bookings WHERE desk_agreed_at IS NOT NULL OR desk_created_by_id IS NOT NULL OR series_source_id IS NOT NULL OR series_scheduled_for IS NOT NULL"), String(previousSeries?.length ?? 0));
    if (previousSeries) {
      assert.deepEqual(weeklyVisits(), previousSeries);
      assert.deepEqual(seriesAudit(), [], "the migration must not invent historical consent");
    }
  }
  const defaults = () => {
    assert.equal(sql("SELECT (SELECT count(*) FROM booking_reminders),(SELECT count(*) FROM payment_refunds),(SELECT count(*) FROM bookings WHERE whatsapp_reminder_opt_in)"),
      oldRefund || lateBefore?.refund || latePaid ? "0|1|0" : "0|0|0");
    if (oldRefund) assert.deepEqual(JSON.parse(sql("SELECT to_jsonb(f) FROM payment_refunds f")), { ...oldRefund, method: oldRefund.method ?? null });
  };
  defaults();
  assert.deepEqual(snapshot(bookingCount), baseline);
  await waitForPublicWebhook();
  const reportPage = await context.newPage();
  if (expiredRequest) await verifyExpiredRequest(reportPage, expiredRequest, missedId, "upgraded-expired-request");
  assert.deepEqual(await reports(reportPage, baseline), grossExport);
  if (before.version !== "2.8.0") await checkCashierReport(reportPage, baseline);
  const dashboardAfter = supportsCashierMethod ? await checkDashboard(reportPage, dashboardLedger) : undefined;
  if (existingAttribution) {
    checkReceiptAttribution(baseline);
    assert.deepEqual(await account(context), originalOwner);
    assert.deepEqual(await account(practitionerContext), originalPractitioner);
  }
  console.log(JSON.stringify({ phase: "upgraded", ...after, ...snapshot(bookingCount), dashboard: dashboardAfter }));
  if (overpayment) {
    assert.deepEqual(lateDepositLedger(lateBefore.refund ? refundSource : null), lateBefore);
    assert.deepEqual(await reports(reportPage, lateBefore), lateExport);
    if (closedBeforeUpgrade) {
      assert.deepEqual(readOwnerReview(originalOwner), closedReview);
      assert.equal(sql("SELECT count(*) FROM expired_deposit_reviews"), "0");
      await Promise.all([lateVisit.notify(), lateVisit.notify()]);
      assert.deepEqual(lateDepositLedger(refundSource), latePaid);
      assert.deepEqual(readOwnerReview(originalOwner), closedReview);
      await overpayment.verifyClosedOverpayment({ ...lateVisit, page: reportPage });
    } else {
      await finishReview(reportPage, after.version);
    }
  }
  async function finishReview(page, version) {
    let settled = lateBefore;
    if (concurrentRefund) {
      const secondOwner = await browser.newContext();
      try {
        const secondPage = await openAccount(secondOwner, login);
        assert.deepEqual(await account(secondOwner), originalOwner);
        const { refundDay, requestId } = await overpayment.raceRefunds({ ...lateVisit, page, secondPage });
        lateVisit.refundDay = refundDay;
        settled = lateDepositLedger(refundSource);
        assert.deepEqual(settled.booking, lateBefore.booking);
        assert.deepEqual(settled.receipts, lateBefore.receipts);
        assert.equal(settled.refund.id, requestId);
        assert.equal(settled.refund.recorded_by_id, originalOwner.id);
        console.log(JSON.stringify({ phase: "concurrent-refund", version, sessions: 2,
          conflicts: 1, receipts: settled.receipts.length, refunds: 1, gross: settled.gross,
          refunded: settled.refund.amount, net: settled.net, excess: settled.net - settled.booking.total_price }));
      } finally { await secondOwner.close(); }
    } else {
      // Redelivery cannot classify an existing review in place of the owner's status check.
      await lateVisit.notify();
      assert.deepEqual(lateDepositLedger(refundSource), lateBefore);
      assert.equal(sql(`SELECT midtrans_review_reason IS NULL, (SELECT count(*) FROM overpayment_reviews)
        FROM bookings WHERE id = '${lateBookingId}'`), "t|0");
    }
    latePaid = { ...settled, booking: { ...settled.booking, payment_status: "PAID" } };
    await overpayment.closeOverpayment({ ...lateVisit, page, onClosed() {
      assert.deepEqual(lateDepositLedger(refundSource), latePaid);
      closedReview = readOwnerReview(originalOwner);
    } });
    assert.deepEqual(lateDepositLedger(refundSource), latePaid);
    assert.deepEqual(readOwnerReview(originalOwner), closedReview);
    console.log(JSON.stringify({ phase: "late-deposit-closed", version, ...latePaid,
      reviewedAt: closedReview.reviewed_at, concurrentRetries: 3 }));
  }
  if (checkCashClosing) savedClosing = await closeFixtureDay(reportPage, baseline, oldRefund, originalOwner);
  if (checkDeactivation) {
    checkReceiptAttribution(baseline);
    assert.equal(sql("SELECT count(*) FROM users WHERE deactivated_at IS NULL"), "2");
    assert.deepEqual(await account(context), originalOwner);
    assert.deepEqual(await account(practitionerContext), originalPractitioner);
    await reportPage.goto(origin + "/admin/staff");
    await reportPage.getByRole("button", { name: "Aksi staf " + practitionerName, exact: true }).click();
    await reportPage.getByRole("button", { name: "Nonaktifkan staf", exact: true }).click();
    const confirmation = reportPage.getByRole("dialog", { name: "Nonaktifkan staf?" });
    await confirmation.getByRole("button", { name: "Nonaktifkan", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    await reportPage.getByRole("listitem").filter({ has: reportPage.getByRole("heading", { name: practitionerName }) })
      .getByText("Nonaktif", { exact: true }).waitFor();
    assert.equal(await account(practitionerContext), null);
    assert.deepEqual(await account(context), originalOwner);
    assert.deepEqual(snapshot(), baseline);
    assert.deepEqual(await reports(reportPage, baseline), grossExport);
    console.log(JSON.stringify({ phase: "practitioner-deactivated", existingAccountsActiveAfterUpgrade: true,
      receiptAttribution: checkReceiptAttribution(baseline), ...snapshot() }));
  }
  await Promise.all([callback(), callback()]);
  compose(["restart", "app"]);
  compose(["up", "-d", "--no-build", "--pull", "never", "--wait"]);
  await waitForPublicWebhook();
  await callback();
  defaults();
  if (overpayment) {
    await lateVisit.notify();
    const final = lateDepositLedger(refundSource);
    assert.deepEqual(final, latePaid);
    assert.deepEqual(readOwnerReview(originalOwner), closedReview);
    assert.deepEqual(await reports(reportPage, final), lateExport);
    await overpayment.verifyClosedOverpayment({ ...lateVisit, page: reportPage });
    console.log(JSON.stringify({ phase: "late-deposit-after-restart", version: after.version, ...final,
      reviewedAt: closedReview.reviewed_at, reviews: 1, additionalRetries: 1 }));
  }
  assert.deepEqual(snapshot(bookingCount), baseline);
  assert.deepEqual(await reports(reportPage, baseline), grossExport);
  const migrated = before.version !== "2.8.0" ? await checkCashierReport(reportPage, baseline) : {};
  if (supportsCashierMethod) {
    await captureEvidence(reportPage, "laporan");
    migrated.dashboard = await checkDashboard(reportPage, dashboardLedger);
    await captureEvidence(reportPage, "dashboard");
    checkReceiptAttribution(baseline);
    assert.deepEqual(await account(context), originalOwner);
  }
  if (before.version !== "2.8.0") assert.equal(sql("SELECT count(*) FROM bookings WHERE desk_reschedule_count IS DISTINCT FROM 0"), "0");
  if (checkDeactivation) {
    assert.equal(await account(practitionerContext), null);
    assert.equal(sql("SELECT count(*) FROM users WHERE role = 'STAFF' AND deactivated_at IS NOT NULL"), "1");
  }
  console.log(JSON.stringify({ phase: "after-retries-and-restart", ...snapshot(bookingCount), reports: grossExport, addedMigrations: added, ...migrated }));
  let verifyRestoredRequest;
  if (closedBeforeUpgrade) {
    if (checkToday) await checkDailyDeposit(reportPage, practitionerContext, missedId, true);
    const verifyClosedRequest = checkDepositRequest && await requestDepositReview(reportPage, missedId);
    // Speed up the persisted retry, then enable the production worker on restart.
    // No callback or owner status check is allowed before the receipt appears.
    assert.equal(sql(`SELECT payment_status, midtrans_next_check_at IS NOT NULL,
      (SELECT count(*) FROM payment_receipts WHERE booking_id = b.id) FROM bookings b WHERE id = '${missedId}'`), "UNPAID|t|0");
    sql(`UPDATE bookings SET midtrans_next_check_at = CURRENT_TIMESTAMP WHERE id = '${missedId}'`);
    env.NEXCAL_TEST_MIDTRANS_BOOKING = missedId;
    env.NEXCAL_LIFECYCLE_DELIVERY_DISABLED = "false";
    env.NEXCAL_MIDTRANS_RECONCILIATION_DISABLED = "false";
    boot();
    const result = () => sql(`SELECT b.status, b.payment_status, b.midtrans_next_check_at IS NULL,
      count(r.id), min(r.id), min(r.source), sum(r.amount) FROM bookings b
      LEFT JOIN payment_receipts r ON r.booking_id = b.id WHERE b.id = '${missedId}' GROUP BY b.id`);
    for (let attempt = 0; attempt < 40 && !result().startsWith("CONFIRMED|PARTIAL|"); attempt++) await delay(1000);
    const recovered = result();
    assert.match(recovered, /^CONFIRMED\|PARTIAL\|t\|1\|[^|]+\|MIDTRANS\|175000$/);
    await waitForPublicWebhook();
    await Promise.all([callback(missedId), callback(missedId)]);
    assert.equal(result(), recovered);
    const heldConfirmation = () => sql(`SELECT j.state, j.reason, j.attempts, j.sending_revision IS NULL, f.id
      FROM booking_lifecycle_jobs j JOIN whatsapp_follow_ups f
        ON f.booking_id = j.booking_id AND f.kind = j.kind AND f.reviewed_at IS NULL AND f.reason = j.reason
      WHERE j.booking_id = '${missedId}' AND j.channel = 'whatsapp' AND j.kind = 'confirmed'`);
    let held;
    if (["2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(after.version)) {
      // A legacy international number without "+" must stay in review, even after a webhook replay.
      for (let attempt = 0; attempt < 30 && !heldConfirmation(); attempt++) await delay(1000);
      held = heldConfirmation();
      assert.match(held, /^attention\|invalid_phone\|1\|t\|[a-f0-9-]{36}$/);
    }
    if (checkToday) await checkDailyDeposit(reportPage, practitionerContext, missedId, false);
    if (verifyClosedRequest) {
      await verifyClosedRequest();
      verifyRestoredRequest = async () => {
        assert.equal(result(), recovered);
        if (held) {
          assert.equal(heldConfirmation(), held);
          assert.equal(sql(`SELECT b.patient_phone, count(f.id) FROM bookings b LEFT JOIN whatsapp_follow_ups f
            ON f.booking_id = b.id AND f.reviewed_at IS NULL WHERE b.id = '${missedId}' GROUP BY b.id`), missedPhone + "|1");
          console.log(JSON.stringify({ phase: "recovered-whatsapp-destination", openCases: 1,
            sameIncident: true, automaticRetry: false }));
        }
        await verifyClosedRequest();
        console.log(JSON.stringify({ phase: "recovered-deposit-request", requests: 1, open: 0, receipts: 1,
          amount: 175000, sameReceipt: true, sameRequest: true }));
      };
    }
    assert.deepEqual(snapshot(bookingCount), baseline);
    assert.deepEqual(lateDepositLedger(refundSource), latePaid);
    assert.deepEqual(readOwnerReview(originalOwner), closedReview);
    console.log(JSON.stringify({ phase: "automatic-midtrans-reconciliation", amount: 175000, receipts: 1, retries: 2 }));
  }
  if (checkClinicOperations) {
    await verifyClinicOperations(reportPage, baseline, bookingCount, originalOwner, boot, after.version, existingQueue, previousSeries, before.version);
    assert.deepEqual(lateDepositLedger(refundSource), latePaid);
    assert.deepEqual(readOwnerReview(originalOwner), closedReview);
  }
  if (recoveredDatabase) {
    env.POSTGRES_DB = recoveredDatabase;
    boot();
    await waitForPublicWebhook();
    assert.equal(appNode('console.log(new URL(process.env.DATABASE_URL).pathname)'), "/" + recoveredDatabase);
    assert.deepEqual(snapshot(), baseline);
    await callback();
    assert.deepEqual(snapshot(), baseline);
    assert.deepEqual(await reports(reportPage, baseline), grossExport);
    const dashboard = await checkDashboard(reportPage, baseline);
    console.log(JSON.stringify({ phase: "restored-from-previous-release", version: after.version, ...baseline, dashboard }));
  }
  if (checkCashClosing) {
    await reportPage.goto(origin + "/admin/reports?period=" + savedClosing.period.slice(0, 7));
    await reportPage.getByRole("region", { name: "Riwayat tutup kas" }).getByRole("link").click();
    const record = reportPage.getByRole("region", { name: "Tutup kas tersimpan" });
    await record.getByText(savedClosing.note, { exact: true }).waitFor();
    assert.match(await record.innerText(), /Kurang\s*Rp\s*5\.000/);
    assert.equal(await record.getByText("Perlu diperiksa", { exact: true }).count(), 0);
    const closingRows = JSON.parse(sql("SELECT json_agg(c) FROM daily_cash_closings c"));
    assert.deepEqual(closingRows, [savedClosing]);
    console.log(JSON.stringify({ phase: "saved-cash-closing", gross: baseline.gross, receipts: baseline.receipts.length,
      refund: oldRefund.amount, refundMethod: oldRefund.method, closings: closingRows.length, opening: savedClosing.opening,
      expected: savedClosing.opening + savedClosing.cash_in - savedClosing.cash_out, counted: savedClosing.counted,
      variance: -5000, verifiedAfterRestart: true }));
  }
  if (checkClosingReview) await reviewFixtureDay(reportPage, baseline, depositReceipt, savedClosing);
  if (checkRecovery) await checkOwnerOperations(context, practitionerContext, originalOwner, originalPractitioner, baseline, grossExport);
  if (checkFollowUp) await checkClinicFollowUp(reportPage, baseline, grossExport);
  if (checkReturnVisit) await checkReceptionistReturnVisit(baseline, occupiedBefore);
  if (verifyStaleReview) {
    await verifyStaleReview((hour, revision) => checkReviewedVisit(baseline, hour, revision));
    assert.deepEqual(await reports(reportPage, baseline), grossExport);
    await checkDashboard(reportPage, baseline);
  }
  if (checkCheckout) await checkPublicCheckout(baseline);
  if (missingCheckout) await checkOwnerCheckoutRetry(reportPage, missingCheckout, baseline, checkCheckoutQueue);
  if (checkRefundMethod) {
    await recordFixtureRefund(reportPage, depositReceipt, 50000, "Pengembalian tunai sesudah upgrade", "CASH");
    const ledger = reportPage.getByRole("region", { name: "Rincian pengembalian" });
    await ledger.getByRole("row").filter({ hasText: "Pengembalian tunai sesudah upgrade" }).getByText("Tunai", { exact: true }).waitFor();
    const entries = JSON.parse(sql("SELECT json_agg(f ORDER BY amount) FROM payment_refunds f"));
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0], { ...oldRefund, method: null });
    assert.equal(entries[1].method, "CASH");
    assert.equal(entries[1].amount, 50000);
    assert.equal(entries[1].receipt_id, depositReceipt.id);
    assert.deepEqual(snapshot(), baseline);
    console.log(JSON.stringify({ phase: "refund-method", gross: baseline.gross, receipts: baseline.receipts.length,
      legacyRefund: entries[0].amount, method: entries[0].method, cashRefund: entries[1].amount, net: baseline.gross - 75000 }));
  }
  if (checkSeriesManagement) {
    const checkHandoff = checkHandling && await prepareWhatsAppHandoff(reportPage, originalOwner.id, checkCrossDayHandoff);
    const verifyCancellations = [];
    for (const c of cancellations) verifyCancellations.push(await resolveCancellation(reportPage, c));
    await verifyUpgradedSeriesBackup(baseline, boot, bookingCount, checkOperationsHistory, checkMidtransHistory, cancellations);
    for (const verify of verifyCancellations) await verify();
    verifyOpenMidtransReview?.(after.version, "recovered-midtrans-review");
    if (originalCancellations) {
      const restored = readBookings();
      for (const original of originalCancellations) {
        assert.deepEqual(restored.find(row => row.id === original.id), original);
      }
      console.log(JSON.stringify({ phase: "recovered-cancellations", preserved: originalCancellations.length,
        patientMarkerPreserved: true, clinicMarkersAdded: 0 }));
    }
    if (after.version === "2.37.0") {
      assert.equal(sql("SELECT count(*) FROM bookings WHERE patient_cancelled_at IS NOT NULL OR midtrans_review_reason = 'PATIENT_CANCELLED'"), "0");
    }
    if (checkHandoff) await checkHandoff();
    if (verifyRestoredRequest) await verifyRestoredRequest();
    if (expiredRequest) await verifyExpiredRequest(reportPage, expiredRequest, missedId, "recovered-expired-request");
    if (verifyOpenMidtransReview && ["2.36.0", "2.36.1", "2.37.0", "2.38.0", "2.38.1", "2.38.2", "2.39.0", "2.40.0", "2.41.0", "2.42.0", "2.43.0", "2.43.1"].includes(after.version)) {
      await exerciseRecoveredMidtransReview(reportPage, boot, missedId, fullExpiryId);
    }
  }
} finally {
  try { await browser?.close(); }
  finally {
    try { compose(["down", "--volumes"]); }
    finally {
      rmSync(envFile);
      rmSync(testConfig);
      if (env.NEXCAL_RECOVERY_HEALTH_DIR === recoveryDir) {
        rmSync(recoveryFile, { force: true });
        rmdirSync(recoveryDir);
      }
      rmdirSync(directory);
    }
  }
}
