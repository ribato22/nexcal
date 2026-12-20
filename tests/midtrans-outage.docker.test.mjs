import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { clinicDocker } from "./fixtures/clinic-docker.mjs";

async function prepare(t, directory, paidAt, stall = false) {
  const override = join(directory, stall ? "stalled.json" : "outage.json");
  const mock = fileURLToPath(new URL("./fixtures/outage-midtrans.cjs", import.meta.url));
  const wib = new Date((paidAt + 7 * 3600) * 1000).toISOString().slice(0, 19).replace("T", " ");
  await writeFile(override, JSON.stringify({
    services: { app: {
      configs: [{ source: "gateway", target: "/tmp/outage-midtrans.cjs" }],
      environment: { NODE_OPTIONS: "--require=/tmp/outage-midtrans.cjs", NEXCAL_TEST_SETTLED_WIB: wib,
        NEXCAL_TEST_STALL_STATUS: String(stall),
        NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "false", NEXCAL_MIDTRANS_RECONCILIATION_DISABLED: "false" },
    } },
    configs: { gateway: { file: mock } },
  }));
  return clinicDocker(t, directory, "http://127.0.0.1:3000", { override });
}

function start(clinic) {
  clinic.up();
  const app = clinic.compose(["ps", "-q", "app"]);
  assert.equal(clinic.docker(["inspect", "-f", "{{.Image}}", app]), clinic.expectedImage);
}

function seed({ compose, sql }) {
  compose(["exec", "-T", "app", "node", "-"], `
    const { PrismaClient } = require("@prisma/client");
    const { PrismaPg } = require("@prisma/adapter-pg");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
    (async () => {
      const org = await db.organization.create({ data: { name: "Klinik Simulasi", slug: "outage",
        midtransServerKey: "SB-Mid-server-outage-fixture", midtransSignatureSecretKey: "outage-signature-fixture" } });
      const doctor = await db.user.create({ data: { organizationId: org.id, role: "STAFF", name: "Dr. Simulasi",
        email: "doctor@example.invalid", hashedPassword: "unused" } });
      const service = await db.serviceType.create({ data: { userId: doctor.id, name: "Konsultasi", duration: 30,
        price: 350000, dpPercentage: 50 } });
      const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      const startTime = new Date(date + "T09:00:00+07:00");
      const slot = { userId: doctor.id, serviceTypeId: service.id, date: new Date(date), startTime,
        endTime: new Date(+startTime + 1800000), totalPrice: 350000, dpAmount: 175000 };
      // The 30-minute hold just elapsed. The next 10-minute status poll is still queued.
      const due = Date.now() - 60000;
      const visit = await db.booking.create({ data: { ...slot, id: "outage-visit", patientName: "Ayu Simulasi",
        patientPhone: "0000000001", paymentGateway: "MIDTRANS", paymentRefId: "outage-checkout",
        createdAt: new Date(due - 1800000), paymentDueAt: new Date(due), midtransNextCheckAt: new Date(due + 600000) } });
      // Use NexCal's expiry path before assigning the same slot to a second patient.
      const response = await fetch("http://127.0.0.1:3000/booking/manage/" + visit.managementToken, { redirect: "error" });
      await response.text();
      if (!response.ok) throw Error("Expected the patient portal to open");
      await db.booking.create({ data: { ...slot, id: "outage-replacement", status: "CONFIRMED",
        patientName: "Budi Simulasi", patientPhone: "0000000002" } });
    })().finally(() => db.$disconnect());
  `);
  assert.equal(sql(`SELECT status, payment_status, payment_expired_at IS NOT NULL, midtrans_next_check_at > now()
    FROM bookings WHERE id = 'outage-visit'`), "CANCELLED|FAILED|t|t");
}

function simulateOutage(clinic) {
  const original = clinic.identifyDb();
  clinic.compose(["stop", "app", "db"]);
  assert.equal(clinic.compose(["ps", "-q"]), "");
  clinic.up("db");
  assert.deepEqual(clinic.identifyDb(), original);
  // Advance elapsed time on the isolated volume only. Keep the appointment
  // in the future and preserve the original retry interval and slot ownership.
  clinic.sql(`UPDATE bookings SET
    created_at = created_at - interval '30 hours', updated_at = updated_at - interval '30 hours',
    payment_due_at = payment_due_at - interval '30 hours', payment_expired_at = payment_expired_at - interval '30 hours',
    midtrans_next_check_at = midtrans_next_check_at - interval '30 hours'
    WHERE id IN ('outage-visit', 'outage-replacement')`);
  assert.equal(clinic.sql(`SELECT payment_due_at < now() - interval '30 hours',
      midtrans_next_check_at BETWEEN payment_due_at AND payment_due_at + interval '24 hours',
      (SELECT count(*) FROM payment_receipts)
    FROM bookings WHERE id = 'outage-visit'`), "t|t|0");
}

function slotSnapshot({ sql }) {
  // Compare the entire replacement without including its management token in assertion output.
  const snapshot = sql(`SELECT md5(row_to_json(r)::text) FROM bookings r JOIN bookings b
    ON r.user_id = b.user_id AND r.start_time = b.start_time AND r.end_time = b.end_time
    WHERE b.id = 'outage-visit' AND r.id = 'outage-replacement' AND r.status = 'CONFIRMED'`);
  assert.ok(snapshot, "The replacement patient must retain the original appointment");
  return snapshot;
}

function ledger(clinic, { slot, paidAt, scheduledFor, resumedFor }) {
  assert.equal(slotSnapshot(clinic), slot);
  const state = JSON.parse(clinic.sql(`SELECT json_build_object(
    'booking', (SELECT json_build_array(status, payment_status, midtrans_review_reason, midtrans_next_check_at)
      FROM bookings WHERE id = 'outage-visit'),
    'receipts', (SELECT json_agg(r) FROM payment_receipts r),
    'refunds', (SELECT count(*) FROM payment_refunds),
    'checks', (SELECT json_agg(c ORDER BY attempt) FROM midtrans_recovery_checks c))`));
  const { booking, receipts, refunds, checks } = state;
  assert.deepEqual(booking, ["CANCELLED", "REVIEW", "EXPIRED_DEPOSIT", null]);
  assert.deepEqual(receipts.map(r => [r.booking_id, r.source, r.amount]), [["outage-visit", "MIDTRANS", 175000]]);
  assert.equal(Date.parse(receipts[0].received_at + "Z"), paidAt * 1000, "Use the settlement time during the outage");
  assert.equal(refunds, 0);
  assert.deepEqual(checks?.map(c => [c.booking_id, c.attempt, c.scheduled_for, c.outcome, c.needs_review]), resumedFor
    ? [["outage-visit", 1, scheduledFor, "INTERRUPTED", false], ["outage-visit", 2, resumedFor, "PAID", false]]
    : [["outage-visit", 1, scheduledFor, "PAID", false]]);
  assert.ok(checks.every(c => c.finished_at));
  return state;
}

async function callback(port) {
  const order = "NEXCAL-outage-visit";
  const signature = createHash("sha512").update(order + "200175000.00outage-signature-fixture").digest("hex");
  const response = await fetch("http://127.0.0.1:" + port + "/api/payment/callback", {
    method: "POST", headers: { "content-type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00", signature_key: signature }),
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "ok");
}

async function restoreInFlight(source, target, directory, expected) {
  start(source);
  const deadline = Date.now() + 45000;
  while (source.sql("SELECT count(*) FROM midtrans_recovery_checks WHERE outcome = 'CHECKING'") !== "1") {
    assert.ok(Date.now() < deadline, "The source worker must claim the missed checkout");
    await delay(1000);
  }
  const snapshot = ({ sql }) => JSON.parse(sql(`SELECT json_build_object(
    'check', (SELECT row_to_json(c) FROM midtrans_recovery_checks c),
    'retry', (SELECT midtrans_next_check_at FROM bookings WHERE id = 'outage-visit'),
    'receipts', (SELECT count(*) FROM payment_receipts))`));
  const pending = snapshot(source);
  assert.deepEqual([
    pending.check.booking_id, pending.check.attempt, pending.check.scheduled_for,
    pending.check.outcome, pending.check.finished_at, pending.receipts,
  ], ["outage-visit", 1, expected.scheduledFor, "CHECKING", null, 0]);
  assert.equal(Date.parse(pending.retry) - Date.parse(pending.check.started_at), 5 * 60000);
  const original = source.identifyDb();
  const root = join(directory, "copies");
  const run = args => execFileSync("sh", args.map(s => s.replaceAll("\\", "/")), {
    encoding: "utf8", env: { ...source.env, MSYS_NO_PATHCONV: "1" }, timeout: 150000,
  });
  run(["scripts/backup.sh", root, ...source.args.slice(1)]);
  const copies = await readdir(root);
  assert.equal(copies.length, 1);
  const archive = join(root, copies[0]);
  source.down();
  assert.equal(source.compose(["ps", "-a", "-q"]), "");
  const proof = await readFile(join(archive, "midtrans-history.v1"), "utf8");
  assert.match(proof, /^1 [0-9a-f]{64}\n$/);
  const report = run(["scripts/restore-drill.sh", archive, "2", "0", "--receipts", "0", "--require-midtrans-history"]);
  assert.match(report, /Pemeriksaan Midtrans: 1 \(isi terverifikasi\)/);

  target.up("db");
  assert.notEqual(target.identifyDb().volume, original.volume);
  assert.equal(target.sql("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'"), "0");
  const dump = await readFile(join(archive, "clinic.dump"));
  target.compose(["exec", "-T", "db", "pg_restore", "--exit-on-error", "--single-transaction",
    "--no-owner", "--no-privileges", "-U", "clinic", "-d", "clinic"], dump);
  assert.deepEqual(snapshot(target), pending);
  assert.equal(slotSnapshot(target), expected.slot);
  // Only after comparing the untouched archive, simulate the five-minute retry deadline.
  return JSON.parse(target.sql(`UPDATE bookings SET midtrans_next_check_at = now() - interval '1 second'
    WHERE id = 'outage-visit' RETURNING to_json(midtrans_next_check_at)`));
}

async function exerciseOutage(t, restore) {
  const directory = await mkdtemp(join(tmpdir(), "nexcal-outage-"));
  const paidAt = Math.floor(Date.now() / 1000) - 29 * 3600; // One hour into the simulated outage.
  let source, clinic;
  try {
    source = await prepare(t, directory, paidAt, restore);
    clinic = restore ? await prepare(t, directory, paidAt) : source;
  } finally {
    t.after(() => rm(directory, { recursive: true, force: true }));
  }
  start(source);
  seed(source);
  simulateOutage(source);
  const scheduledFor = JSON.parse(source.sql("SELECT to_json(midtrans_next_check_at) FROM bookings WHERE id = 'outage-visit'"));
  const expected = { slot: slotSnapshot(source), paidAt, scheduledFor };
  if (restore) {
    expected.resumedFor = await restoreInFlight(source, clinic, directory, expected);
    t.diagnostic("Riwayat pemeriksaan yang terputus dan waktu percobaan berikutnya identik pada volume baru.");
  }
  start(clinic);
  // No request to NexCal between startup and this assertion. Only the production worker can collect the DP.
  const deadline = Date.now() + 45000;
  while (clinic.sql("SELECT count(*) FROM payment_receipts") === "0") {
    if (Date.now() > deadline) {
      const state = clinic.sql(`SELECT status, payment_status, midtrans_next_check_at IS NOT NULL AS scheduled
        FROM bookings WHERE id = 'outage-visit'`);
      assert.fail("No automatic receipt before webhook (status|payment|scheduled = " + state + ")");
    }
    await delay(1000);
  }
  const recovered = ledger(clinic, expected);
  t.diagnostic("Sebelum webhook, satu kuitansi Rp175.000 sesuai waktu pembayaran, DP ditinjau dan slot pasien pengganti tetap aman.");
  const port = clinic.locateUpstream();
  await Promise.all([callback(port), callback(port)]);
  assert.deepEqual(ledger(clinic, expected), recovered);
  clinic.compose(["stop", "app"]);
  start(clinic);
  assert.deepEqual(ledger(clinic, expected), recovered);
  await callback(clinic.locateUpstream());
  assert.deepEqual(ledger(clinic, expected), recovered);
  t.diagnostic("Tiga webhook bertanda tangan dan restart aplikasi mempertahankan satu kuitansi, riwayat pemeriksaan dan slot pengganti.");
  t.diagnostic(JSON.stringify({ image: clinic.expectedImage, offlineHours: 30, checks: recovered.checks.length,
    result: recovered.checks.at(-1).outcome, receipts: recovered.receipts.length, amount: recovered.receipts[0].amount,
    reason: recovered.booking[2], signedCallbacks: 3 }));
}

test("Midtrans recovers a missed deposit after 30 hours offline before any webhook",
  { timeout: 360_000 }, t => exerciseOutage(t, false));
test("a fresh volume resumes an interrupted Midtrans check after 30 hours offline before any webhook",
  { timeout: 360_000 }, t => exerciseOutage(t, true));
