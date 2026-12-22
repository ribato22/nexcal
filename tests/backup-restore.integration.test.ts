import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { freshDatabase, migrate } from "./fixtures/backup-postgres";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const loader = createRequire(__filename);

function runDrill(directory: string, ...args: string[]) {
  return spawnSync("sh", ["scripts/restore-drill.sh", directory.replaceAll("\\", "/"), ...args],
    { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
}

function snapshots(root: string, source: ReturnType<typeof freshDatabase>) {
  return (name: string, ...args: string[]) => {
    const directory = join(root, name);
    mkdirSync(directory);
    const dump = execFileSync("docker", ["exec", source.name, "pg_dump", "-Fc", "-U", source.role, "-d", source.role, ...args]);
    writeFileSync(join(directory, "clinic.dump"), dump);
    writeFileSync(join(directory, "SHA256SUMS"), createHash("sha256").update(dump).digest("hex") + "  clinic.dump\n");
    return directory;
  };
}

const hasShell = process.platform !== "win32" || !spawnSync("sh", ["-c", "exit 0"]).error;
const weekly = (...args: string[]) => spawnSync("python3", ["scripts/weekly-restore.py", ...args], { encoding: "utf8" });

test("a custom backup restores a paid booking, receipt protections and staff report access on another PostgreSQL server", async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  const paidAt = new Date("2020-06-10T09:00:00Z");
  let originalReceiptIds: string[];
  try {
    const clinic = await db.organization.create({ data: { name: "Drill", slug: "fixture" } });
    const other = await db.organization.create({ data: { name: "Other drill", slug: "other-fixture" } });
    for (const id of ["owner", "provider", "colleague", "other-owner"]) {
      await db.user.create({ data: {
        id, name: id, email: `${id}@example.invalid`, hashedPassword: "unused",
        role: id.endsWith("owner") ? "OWNER" : "STAFF", organizationId: id === "other-owner" ? other.id : clinic.id,
      } });
    }
    const service = await db.serviceType.create({ data: { userId: "provider", name: "Drill session", duration: 30 } });
    const booking = await db.booking.create({ data: {
      id: "paid-booking", userId: "provider", serviceTypeId: service.id,
      date: paidAt, startTime: paidAt, endTime: new Date(+paidAt + 1800000),
      patientName: "Synthetic", patientPhone: "000", status: "COMPLETED",
      totalPrice: 350000, dpAmount: 175000, paymentStatus: "PAID", paymentGateway: "MIDTRANS",
      receipts: { create: [
        { source: "MIDTRANS", amount: 175000, receivedAt: paidAt },
        { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date(+paidAt + 600000) },
      ] },
    }, select: { receipts: { orderBy: { receivedAt: "desc" }, select: { id: true } } } });
    originalReceiptIds = booking.receipts.map(receipt => receipt.id);
    execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/close-before-backup.ts"], {
      env: { ...process.env, DATABASE_URL: source.url },
    });
  } finally {
    await db.$disconnect();
  }

  const backupRoot = join(root, "clinic backups");
  const backupScript = resolve("scripts/backup.sh").replaceAll("\\", "/");
  const backup = (options: string[], cwd = process.cwd()) => spawnSync("sh",
    [backupScript, backupRoot.replaceAll("\\", "/"), ...options], { cwd, encoding: "utf8", env: source.env });
  let dir = root;
  if (hasShell) {
    const first = backup(source.options);
    assert.equal(first.status, 0, first.stderr);
    const published = readdirSync(backupRoot);
    const printed = first.stdout.trim();
    assert.doesNotMatch(printed, /[\r\n]/);
    assert.deepEqual(published, [basename(printed)]);
    dir = join(backupRoot, published[0]);
    execFileSync("sh", ["-c", 'test "$1" -ef "$2"', "sh", printed, dir.replaceAll("\\", "/")]);
  } else {
    // Keep exercising the database restore and its authorization checks on Windows without sh.
    execFileSync("docker", ["exec", source.name, "pg_dump", "-Fc", "-U", source.role, "-d", source.role, "-f", "/tmp/clinic.dump"]);
    execFileSync("docker", ["cp", `${source.name}:/tmp/clinic.dump`, join(dir, "clinic.dump")]);
  }
  const archive = join(dir, "clinic.dump");
  await t.test("retries preserve previous backups and a stopped project leaves no partial archive", { skip: !hasShell }, () => {
    const manifest = readFileSync(join(dir, "SHA256SUMS"), "utf8");
    const second = backup([], dirname(source.file));
    assert.equal(second.status, 0, second.stderr);
    const secondName = basename(second.stdout.trim());
    assert.notEqual(secondName, basename(dir));
    const successful = [basename(dir), secondName].sort();
    assert.deepEqual(readdirSync(backupRoot).sort(), successful);
    const health = execFileSync("sh", ["scripts/check-backup.sh", backupRoot.replaceAll("\\", "/")], { encoding: "utf8" });
    assert.ok(health.includes(successful[1]));
    assert.equal(readFileSync(join(dir, "SHA256SUMS"), "utf8"), manifest);
    const failed = backup(["-p", `nexcal-drill-absent-${randomUUID()}`, "-f", source.file]);
    assert.ok(failed.status !== null && failed.status !== 0, failed.stderr);
    assert.equal(failed.stdout.trim(), "");
    assert.deepEqual(readdirSync(backupRoot).sort(), successful);
  });
  await t.test("weekly drill rejects a checksum-valid unreadable archive and recovers on the next copy",
    { skip: process.platform !== "linux" }, () => {
      const copies = join(root, "recovery copies");
      const state = join(root, "weekly state");
      const broken = join(copies, "nexcal-20240101T010000Z-broken00");
      const latest = join(copies, "nexcal-20240101T010001Z-healthy0");
      mkdirSync(broken, { recursive: true });
      const stamp = readFileSync(join(dir, "backup-started-at.utc"), "utf8");
      const files = { "clinic.dump": "unreadable PostgreSQL archive", "backup-started-at.utc": stamp };
      const entries = Object.entries(files).map(([file, contents]) => {
        writeFileSync(join(broken, file), contents);
        return `${createHash("sha256").update(contents).digest("hex")}  ${file}\n`;
      });
      writeFileSync(join(broken, "SHA256SUMS"), entries.join(""));
      assert.ok(execFileSync("sh", ["scripts/check-backup.sh", copies], { encoding: "utf8" }).includes(basename(broken)));
      const rejected = weekly("run", copies, state);
      assert.equal(rejected.status, 1, rejected.stderr);
      assert.match(rejected.stderr, /pg_restore:/);
      assert.equal(weekly("check", state).status, 1);
      cpSync(dir, latest, { recursive: true });
      const result = weekly("run", copies, state, "1", "350000", "--paid-bookings", "1", "--receipts", "2");
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Jumlah kuitansi: 2\b/);
      assert.match(result.stdout, /Penerimaan bruto bertanggal \(IDR\): 350000\b/);
      const health = weekly("check", state);
      assert.equal(health.status, 0, health.stderr);
      assert.ok(health.stdout.includes(basename(latest)), health.stdout);
    });
  await t.test("operator drill validates the snapshot, totals and expected counts", { skip: !hasShell }, () => {
    const manifest = join(dir, "SHA256SUMS");
    const metadata = join(dir, "backup-started-at.utc");
    const digest = (contents: Buffer | string) => createHash("sha256").update(contents).digest("hex");
    const archiveEntry = digest(readFileSync(archive)) + "  clinic.dump\n";
    const startTime = readFileSync(metadata, "utf8");
    assert.match(startTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/);
    // sha256sum prefixes binary filenames with "*" on Git for Windows.
    const proof = join(dir, "series-history.v1");
    const emptyHistory = "0 " + digest("") + "\n";
    assert.equal(readFileSync(proof, "utf8"), emptyHistory);
    const operations = join(dir, "operations-history.v1");
    const emptyOperations = `0 ${digest("")} 0 ${digest("")}\n`;
    assert.equal(readFileSync(operations, "utf8"), emptyOperations);
    const midtrans = join(dir, "midtrans-history.v1");
    assert.equal(readFileSync(midtrans, "utf8"), emptyHistory);
    assert.equal(readFileSync(manifest, "utf8").replaceAll(" *", "  "),
      archiveEntry + digest(startTime) + "  backup-started-at.utc\n" + digest(emptyHistory) + "  series-history.v1\n" +
      digest(emptyOperations) + "  operations-history.v1\n" + digest(emptyHistory) + "  midtrans-history.v1\n");
    const run = (...args: string[]) => runDrill(dir, ...args);
    try {
      const restored = run("1", "350000", "--paid-bookings", "1", "--receipts", "2", "--refunds", "1",
        "--refund-total", "175000", "--closings", "1", "--closing-variance", "-5000", "--reviews", "1",
        "--overpayment-reviews", "0", "--closed-overpayments", "0", "--net", "175000",
        "--expired-payment-reviews", "0", "--closed-expired-payments", "0", "--waitlist-entries", "0", "--series-visits", "0",
        "--require-series-history", "--require-operations-history", "--require-midtrans-history");
      assert.equal(restored.status, 0, restored.stderr);
      assert.ok(restored.stdout.includes(startTime.trim()));
      assert.match(restored.stdout, /Jumlah reservasi: 1\b/);
      assert.match(restored.stdout, /Penerimaan bruto bertanggal \(IDR\): 350000\b/);
      for (const line of ["Reservasi lunas: 1", "Jumlah kuitansi: 2", "Jumlah pengembalian: 1",
        "Total pengembalian (IDR): 175000", "Jumlah tutup kas: 1", "Total selisih asli tutup kas (IDR): -5000",
        "Jumlah catatan pemeriksaan: 1", "Permintaan cek DP: 0 (isi terverifikasi)", "Serah terima WhatsApp: 0 (isi terverifikasi)"]) {
        assert.ok(restored.stdout.split(/\r?\n/).includes(line), restored.stdout);
      }

      const validManifest = readFileSync(manifest, "utf8");
      writeFileSync(midtrans, emptyHistory + "0\n");
      assert.match(run().stderr, /Format pembanding riwayat Midtrans/);
      writeFileSync(midtrans, "0 " + "0".repeat(64) + "\n");
      assert.match(run().stderr, /Checksum riwayat Midtrans tidak cocok/);
      rmSync(midtrans);
      assert.match(run().stderr, /Berkas pembanding riwayat Midtrans tidak tersedia/);
      writeFileSync(midtrans, emptyHistory);
      const withoutOperations = validManifest.split("\n").filter(line => !line.endsWith("operations-history.v1")).join("\n");
      const extraLine = emptyOperations + "0\n";
      writeFileSync(operations, extraLine);
      writeFileSync(manifest, withoutOperations + digest(extraLine) + "  operations-history.v1\n");
      assert.match(run().stderr, /Format pembanding riwayat DP dan WhatsApp/);
      writeFileSync(operations, emptyOperations);
      assert.match(run().stderr, /Checksum riwayat DP dan WhatsApp tidak cocok/);
      writeFileSync(manifest, withoutOperations);
      assert.match(run().stderr, /Checksum riwayat DP dan WhatsApp tidak valid/);
      writeFileSync(manifest, validManifest);
      rmSync(operations);
      assert.match(run().stderr, /Berkas pembanding riwayat DP dan WhatsApp tidak tersedia/);
      rmSync(metadata);
      rmSync(proof);
      rmSync(midtrans);
      writeFileSync(manifest, archiveEntry);
      assert.equal(run("--require-midtrans-history").status, 1);
      assert.equal(run("--require-operations-history").status, 1);
      // Gross still matches. The operator needs each difference, including the shortage's sign.
      const mismatched = run("1", "350000", "--receipts", "1", "--closing-variance", "5000", "--reviews", "2");
      assert.equal(mismatched.status, 1, mismatched.stderr);
      assert.match(mismatched.stdout, /Waktu modifikasi clinic.dump/);
      assert.match(mismatched.stdout, /Permintaan cek DP: 0 \(tanpa pembanding\)/);
      assert.match(mismatched.stdout, /Pemeriksaan Midtrans: 0 \(tanpa pembanding\)/);
      assert.match(mismatched.stdout, /Serah terima WhatsApp: 0 \(tanpa pembanding\)/);
      assert.match(mismatched.stderr, /Jumlah kuitansi berbeda dari pembanding 1.*hasil pemulihan: 2/);
      assert.match(mismatched.stderr, /Total selisih asli tutup kas \(IDR\) berbeda dari pembanding 5000.*hasil pemulihan: -5000/);
      assert.match(mismatched.stderr, /Jumlah catatan pemeriksaan berbeda dari pembanding 2.*hasil pemulihan: 1/);
      assert.doesNotMatch(mismatched.stdout, /Latihan pemulihan berhasil/);

      writeFileSync(manifest, "0".repeat(64) + "  clinic.dump\n");
      const corrupted = run();
      assert.equal(corrupted.status, 1, corrupted.stderr);
      assert.match(corrupted.stderr, /Checksum clinic.dump tidak cocok/);
    } finally {
      rmSync(manifest, { force: true });
      rmSync(metadata, { force: true });
    }
  });
  await t.test("old archives distinguish unavailable audit data from a verified zero", { skip: !hasShell }, () => {
    const legacy = "drill_history";
    execFileSync("docker", ["exec", source.name, "createdb", "-U", source.role, legacy]);
    function applyMigration(name: string) {
      execFileSync("docker", ["exec", "-i", source.name, "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-U", source.role, "-d", legacy],
        { input: readFileSync(join("prisma/migrations", name, "migration.sql")) });
    }
    function dump() {
      const directory = mkdtempSync(join(root, "old-schema-"));
      const contents = execFileSync("docker", ["exec", source.name, "pg_dump", "-Fc", "-U", source.role, "-d", legacy]);
      writeFileSync(join(directory, "clinic.dump"), contents);
      writeFileSync(join(directory, "SHA256SUMS"), createHash("sha256").update(contents).digest("hex") + "  clinic.dump\n");
      return directory;
    }
    const initial = "20260225032719_init";
    applyMigration(initial);
    const beforePayments = dump();
    const available = runDrill(beforePayments, "0");
    assert.equal(available.status, 0, available.stderr);
    assert.match(available.stdout, /Jumlah reservasi: 0\b/);
    assert.match(available.stdout, /Riwayat perubahan seri: tidak tersedia/);
    assert.match(available.stdout, /Permintaan cek DP: tidak tersedia/);
    assert.match(available.stdout, /Serah terima WhatsApp: tidak tersedia/);
    const missing = runDrill(beforePayments, "--paid-bookings", "0", "--receipts", "0", "--refunds", "0",
      "--refund-total", "0", "--closings", "0", "--closing-variance", "0", "--reviews", "0",
      "--overpayment-reviews", "0", "--closed-overpayments", "0", "--net", "0",
      "--expired-payment-reviews", "0", "--closed-expired-payments", "0", "--waitlist-entries", "0", "--series-visits", "0");
    assert.equal(missing.status, 1, missing.stderr);
    for (const label of ["Reservasi lunas", "Jumlah kuitansi", "Jumlah pengembalian", "Total pengembalian (IDR)",
      "Jumlah tutup kas", "Total selisih asli tutup kas (IDR)", "Jumlah catatan pemeriksaan",
      "Riwayat penutupan kelebihan bayar", "Kasus kelebihan bayar tetap ditutup", "Penerimaan neto (IDR)",
      "Riwayat penutupan pembayaran terlambat", "Kasus pembayaran terlambat tetap ditutup",
      "Entri daftar tunggu", "Kunjungan berulang"]) {
      assert.ok(missing.stdout.split(/\r?\n/).includes(label + ": tidak tersedia"), missing.stdout);
      assert.ok(missing.stderr.split(/\r?\n/).some(line => line.startsWith(label + " ") && line.includes("tidak tersedia")), missing.stderr);
    }

    for (const name of readdirSync("prisma/migrations").sort()) {
      if (name > initial && name <= "20261202010000_payment_receipts") applyMigration(name);
    }
    const receiptsOnly = runDrill(dump(), "--receipts", "0", "--paid-bookings", "0");
    assert.equal(receiptsOnly.status, 0, receiptsOnly.stderr);
    assert.match(receiptsOnly.stdout, /Jumlah kuitansi: 0\b/);
    assert.match(receiptsOnly.stdout, /Jumlah pengembalian: tidak tersedia/);
    assert.match(receiptsOnly.stdout, /Jumlah tutup kas: tidak tersedia/);

    for (const name of readdirSync("prisma/migrations").sort()) {
      if (name > "20261202010000_payment_receipts" && name <= "20261214090000_overpayment_reviews") applyMigration(name);
    }
    const beforeExpiry = runDrill(dump(), "--overpayment-reviews", "0");
    assert.equal(beforeExpiry.status, 0, beforeExpiry.stderr);
    assert.match(beforeExpiry.stdout, /Riwayat penutupan pembayaran terlambat: tidak tersedia/);
    for (const name of readdirSync("prisma/migrations").sort()) {
      if (name > "20261214090000_overpayment_reviews" && name < "20261214170000_waitlist") applyMigration(name);
    }
    const beforeSeries = runDrill(dump());
    assert.equal(beforeSeries.status, 0, beforeSeries.stderr);
    assert.match(beforeSeries.stdout, /Riwayat penutupan pembatalan pasien: tidak tersedia/);
    assert.match(beforeSeries.stdout, /Riwayat penutupan pembatalan klinik: tidak tersedia/);
    assert.match(beforeSeries.stdout, /Entri daftar tunggu: tidak tersedia/);
    assert.match(beforeSeries.stdout, /Kunjungan berulang: tidak tersedia/);
    applyMigration("20261214170000_waitlist");
    applyMigration("20261214173000_booking_series");
    const beforeContact = runDrill(dump(), "--waitlist-entries", "0");
    assert.equal(beforeContact.status, 0, beforeContact.stderr);
    assert.match(beforeContact.stdout, /Riwayat penanganan daftar tunggu: tidak tersedia/);
  });
  const target = freshDatabase(t, "restored");
  execFileSync("docker", ["cp", archive, `${target.name}:/tmp/clinic.dump`]);
  execFileSync("docker", ["exec", target.name, "pg_restore", "--exit-on-error", "--single-transaction", "--no-owner",
    "--no-privileges", "-U", target.role, "-d", target.role, "/tmp/clinic.dump"]);
  migrate(target.url, "status");

  process.env.DATABASE_URL = target.url;
  const { prisma } = await import("../src/lib/prisma");
  try {
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: "paid-booking" } });
    assert.deepEqual([booking.totalPrice, booking.dpAmount, booking.paymentStatus], [350000, 175000, "PAID"]);
    const closing = await prisma.dailyCashClosing.findFirstOrThrow({ include: { reviews: true } });
    assert.deepEqual([closing.opening, closing.cashIn, closing.cashOut, closing.counted].map(String), ["50000", "175000", "0", "220000"]);
    assert.equal(closing.counted - (closing.opening + closing.cashIn - closing.cashOut), BigInt(-5000));
    assert.equal(closing.reviews.length, 1);
    assert.deepEqual([closing.reviews[0].reviewedById, closing.reviews[0].note, closing.reviews[0].revision],
      ["owner", "Bukti pengembalian sudah diperiksa.", 1]);
    await assert.rejects(prisma.paymentReceipt.create({ data: {
      bookingId: booking.id, source: "MIDTRANS", amount: 175000, receivedAt: paidAt,
    } }), (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002");
    await assert.rejects(prisma.booking.delete({ where: { id: booking.id } }),
      (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003");

    const userSelect = { id: true, organizationId: true, role: true } as const;
    let sessionUser = await prisma.user.findUniqueOrThrow({ where: { id: "owner" }, select: userSelect });
    // Substitute only the login boundary. Membership, roles, and report queries use the restored database.
    const authPath = loader.resolve("../src/lib/auth");
    const previous = loader.cache[authPath];
    const authModule = new Module(authPath);
    authModule.exports = { auth: async () => ({ user: sessionUser }) };
    loader.cache[authPath] = authModule;
    t.after(() => {
      if (previous) loader.cache[authPath] = previous;
      else delete loader.cache[authPath];
    });
    const { getReceiptReport } = await import("../src/actions/analytics");
    for (const id of ["owner", "provider", "colleague", "other-owner"]) {
      sessionUser = await prisma.user.findUniqueOrThrow({ where: { id }, select: userSelect });
      const report = await getReceiptReport("2020-06", booking.id);
      if (id === "owner" || id === "provider") {
        assert.equal(report.total, 350000);
        assert.equal(report.count, 2);
        assert.deepEqual(report.rows.map(row => row.id), originalReceiptIds);
        assert.ok(report.rows.every(row => row.bookingId === booking.id));
        assert.deepEqual([report.refundCount, report.refundTotal, report.net], [1, 175000, 175000]);
        assert.equal(report.refundRows[0].reason, "Pembatalan simulasi");
        assert.deepEqual(report.rows.map(r => [r.source, r.amount, r.receivedAt?.getTime()]), [
          ["MANUAL", 175000, +paidAt + 600000], ["MIDTRANS", 175000, +paidAt],
        ]);
      } else {
        assert.deepEqual([report.total, report.count, report.rows, report.refundCount, report.refundRows], [0, 0, [], 0, []]);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
});

test("series history survives backups and weekly monitoring detects omissions and equal-count edits",
  { skip: !hasShell }, async t => {
    const root = mkdtempSync(join(tmpdir(), "nexcal-history-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = freshDatabase(t, "original");
    migrate(source.url, "deploy");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
    t.after(() => db.$disconnect());
    const org = await db.organization.create({ data: { name: "Clinic", slug: "clinic" } });
    const actor = await db.user.create({ data: {
      name: "Petugas Uji", email: "desk@example.invalid", hashedPassword: "unused", role: "OWNER", organizationId: org.id,
    } });
    const service = await db.serviceType.create({ data: { userId: actor.id, name: "Follow-up", duration: 30 } });
    const booking = { patientName: "Pasien Uji", patientPhone: "000", userId: actor.id, serviceTypeId: service.id,
      totalPrice: 350000, status: "CONFIRMED" as const };
    const at = (day: number, hour: number) => new Date(Date.UTC(2026, 11, day, hour));
    const original = await db.booking.create({ data: {
      ...booking, date: at(1, 0), startTime: at(1, 8), endTime: at(1, 9),
      paymentStatus: "PAID", dpAmount: 175000, paymentGateway: "MIDTRANS",
      receipts: { create: [{ source: "MIDTRANS", amount: 175000, receivedAt: at(1, 7) },
        { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: at(1, 8) }] },
    } });
    const batchId = randomUUID();
    for (const day of [8, 15]) {
      const audit = { actorName: actor.name, actorId: actor.id, agreedAt: at(2, 9) };
      await db.booking.create({ data: {
        ...booking, date: at(day, 0), startTime: at(day, 10), endTime: at(day, 11), status: "CANCELLED",
        deskCreatedById: actor.id, deskAgreedAt: at(1, 9), seriesSourceId: original.id,
        seriesScheduledFor: at(day, 0), rescheduleCount: 1, deskRescheduleCount: 1,
        seriesChanges: { create: [
          { ...audit, batchId, action: "MOVE", fromStart: at(day, 8), fromEnd: at(day, 9), toStart: at(day, 10), toEnd: at(day, 11) },
          { ...audit, id: "cancel" + day, batchId: randomUUID(), action: "CANCEL", agreedAt: at(3, 9),
            fromStart: at(day, 10), fromEnd: at(day, 11), reason: "Alasan privat" },
        ] },
      } });
    }

    const published = execFileSync("sh", ["scripts/backup.sh", root.replaceAll("\\", "/"), ...source.options],
      { encoding: "utf8", env: source.env }).trim();
    const good = join(root, basename(published));
    const history = "series-history.v1";
    assert.match(readFileSync(join(good, history), "utf8"), /^4 [a-f0-9]{64}\n$/);
    const snapshot = snapshots(root, source);
    const malformed = (name: string) => {
      // Simulate an internally valid dump that no longer matches the clinic's independent evidence.
      const dir = snapshot(name);
      cpSync(join(good, history), join(dir, history));
      const entry = readFileSync(join(good, "SHA256SUMS"), "utf8").split("\n").find(line => line.endsWith(history));
      writeFileSync(join(dir, "SHA256SUMS"), readFileSync(join(dir, "SHA256SUMS"), "utf8") + entry + "\n");
      return dir;
    };
    await db.seriesChange.update({ where: { id: "cancel8" }, data: { actorName: "Different" } });
    const renamed = malformed("renamed");
    await db.seriesChange.update({ where: { id: "cancel8" }, data: { actorName: actor.name, reason: "Changed" } });
    const changed = malformed("changed");
    await db.seriesChange.delete({ where: { id: "cancel8" } });
    const removed = malformed("missing");
    const old = snapshot("old-format");
    await db.$disconnect();
    execFileSync("docker", ["stop", "--timeout", "5", source.name]);
    const expected = ["3", "350000", "--receipts", "2", "--paid-bookings", "1", "--net", "350000", "--series-visits", "2"];
    const strict = [...expected, "--require-series-history"];
    const copies = join(root, "copies");
    const state = join(root, "state");
    let index = 0;
    for (const dir of [renamed, changed, removed, good]) {
      let result;
      if (process.platform === "linux") {
        cpSync(dir, join(copies, "nexcal-20261201T01000" + index++ + "Z-snapshot"), { recursive: true });
        result = weekly("run", copies, state, ...strict);
        assert.equal(weekly("check", state).status, dir === good ? 0 : 1);
      } else {
        result = runDrill(dir, ...strict);
      }
      assert.equal(result.status, dir === good ? 0 : 1, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /Alasan privat|Petugas Uji|Pasien Uji|cancel8/);
      if (dir === good) {
        assert.match(result.stdout, /Riwayat perubahan seri: 4\b/);
        assert.match(result.stdout, /Jumlah kuitansi: 2\b/);
        assert.match(result.stdout, /Penerimaan neto \(IDR\): 350000\b/);
      } else {
        assert.match(result.stderr, /riwayat perubahan seri/i);
      }
    }
    assert.equal(runDrill(old, ...strict).status, 1);
    const compatible = runDrill(old, ...expected);
    assert.equal(compatible.status, 0, compatible.stderr);
    assert.match(compatible.stdout, /tanpa pembanding/);
  });

test("weekly restore detects missing or edited Midtrans checks, deposit reviews and WhatsApp handovers and recovers on a valid copy",
  { skip: !hasShell }, async t => {
    const root = mkdtempSync(join(tmpdir(), "nexcal-operations-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = freshDatabase(t, "original");
    migrate(source.url, "deploy");
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
    t.after(() => db.$disconnect());
    const clinic = await db.organization.create({ data: { name: "Clinic", slug: "clinic" } });
    const member = (role: "OWNER" | "RECEPTIONIST", name: string) => db.user.create({ data: {
      role, name, organizationId: clinic.id, email: role + "@example.invalid", hashedPassword: "unused",
    } });
    const owner = await member("OWNER", "Pemilik Privat");
    const desk = await member("RECEPTIONIST", "Petugas Privat");
    const service = await db.serviceType.create({ data: { userId: owner.id, name: "Kontrol", duration: 30 } });
    const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 8, minute));
    const deadline = at(15);
    const note = "Mutasi privat sudah diperiksa.";
    const booking = await db.booking.create({ data: {
      id: "booking-privat", userId: owner.id, serviceTypeId: service.id, date: at(60), startTime: at(60), endTime: at(90),
      patientName: "Pasien Privat", patientPhone: "080000000000", status: "CANCELLED", paymentStatus: "FAILED",
      totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS", paymentDueAt: deadline, paymentExpiredAt: at(16),
      paymentRefId: "checkout-privat", midtransNextCheckAt: at(1820),
      midtransRecoveryChecks: { create: [
        { attempt: 1, scheduledFor: at(25), startedAt: at(1800), finishedAt: at(1801), outcome: "UNAVAILABLE" },
        { attempt: 2, scheduledFor: at(1805), startedAt: at(1805), outcome: "CHECKING" },
      ] },
      depositReviewRequest: { create: {
        organizationId: clinic.id, requestedById: desk.id, requestedByName: desk.name, requestedAt: at(5),
        decisions: { create: { deadline, reviewedById: owner.id, reviewedByName: owner.name, reviewedAt: at(20), note } },
      } },
    } });
    const followUp = await db.whatsAppFollowUp.create({ data: {
      bookingId: booking.id, kind: "cancelled", openedAt: at(17), reason: "provider_rejected",
      actorId: owner.id, actorName: owner.name, reviewedAt: at(36), reviewedVisitAt: booking.startTime,
      reviewedPractitioner: owner.name, outcome: "manual",
    } });
    const task = { followUpId: followUp.id, bookingId: booking.id, kind: followUp.kind };
    await db.whatsAppHandlingEvent.create({ data: {
      ...task, actorId: desk.id, actorName: desk.name, action: "claim", at: at(18), expiresAt: at(33),
    } });
    const takeover = await db.whatsAppHandlingEvent.create({ data: {
      ...task, actorId: owner.id, actorName: owner.name, action: "takeover", at: at(34), expiresAt: at(49),
    } });
    // A review opened by the recovery worker can have no receptionist request.
    const decision = {
      reviewedAt: at(1830), reviewedById: owner.id, reviewedByName: owner.name,
      reviewNote: "Mutasi Midtrans privat sudah diperiksa.", reviewDeadline: deadline,
    };
    const reviewed = await db.booking.create({ data: {
      id: "midtrans-privat", userId: owner.id, serviceTypeId: service.id, date: at(90), startTime: at(90), endTime: at(120),
      patientName: "Pasien Privat", patientPhone: "080000000000", status: "CANCELLED", paymentStatus: "FAILED",
      totalPrice: 350000, dpAmount: 175000, paymentGateway: "MIDTRANS", paymentDueAt: deadline, paymentExpiredAt: at(16),
      paymentRefId: "checkout-lain-privat", midtransRecoveryChecks: { create: [1800, 1805, 1820].map((minute, index) => ({
        attempt: index + 1, scheduledFor: index ? at(minute) : at(25), startedAt: at(minute), finishedAt: at(minute + 1),
        outcome: "NOT_FOUND", ...(index === 2 && decision),
      })) },
    } });

    const published = execFileSync("sh", ["scripts/backup.sh", root.replaceAll("\\", "/"), ...source.options],
      { encoding: "utf8", env: source.env }).trim();
    const good = join(root, basename(published));
    const proof = "operations-history.v1";
    const recovery = "midtrans-history.v1";
    assert.match(readFileSync(join(good, recovery), "utf8"), /^5 [a-f0-9]{64}\n$/);
    assert.match(readFileSync(join(good, proof), "utf8"), /^1 [a-f0-9]{64} 2 [a-f0-9]{64}\n$/);
    const snapshot = snapshots(root, source);
    const altered = (name: string, ...args: string[]) => {
      // A readable dump and matching archive checksum, with the clinic's original independent proofs.
      const dir = snapshot(name, "--exclude-table-data=public.whatsapp_delivery_guard", ...args);
      for (const file of ["backup-started-at.utc", "series-history.v1", proof, recovery]) cpSync(join(good, file), join(dir, file));
      const metadata = readFileSync(join(good, "SHA256SUMS"), "utf8").split("\n").filter(line => !line.endsWith("clinic.dump"));
      writeFileSync(join(dir, "SHA256SUMS"), readFileSync(join(dir, "SHA256SUMS"), "utf8") + metadata.join("\n"));
      return dir;
    };
    const missingTable = altered("missing-checks-table", "--exclude-table=public.midtrans_recovery_checks");
    const missingChecks = altered("missing-checks", "--exclude-table-data=public.midtrans_recovery_checks");
    const finalCheck = { bookingId_attempt: { bookingId: reviewed.id, attempt: 3 } };
    await db.midtransRecoveryCheck.update({ where: finalCheck, data: { reviewNote: "Catatan privat diganti." } });
    const changedRecoveryNote = altered("changed-recovery-note");
    await db.midtransRecoveryCheck.update({ where: finalCheck, data: { reviewNote: decision.reviewNote, reviewedById: null } });
    const changedRecoveryActor = altered("changed-recovery-actor");
    await db.midtransRecoveryCheck.update({ where: finalCheck, data: {
      reviewedAt: null, reviewedById: null, reviewedByName: null, reviewNote: null, reviewDeadline: null,
    } });
    const missingRecoveryDecision = altered("missing-recovery-decision");
    // The same five attempts without decisions must yield the same proof on the v2.35.1 schema.
    const sql = readFileSync("scripts/midtrans-history.sql", "utf8");
    const proofs = execFileSync("docker", ["exec", "-i", source.name, "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
      "-U", source.role, "-d", source.role], { encoding: "utf8", input: `BEGIN;
${sql}
\\echo :midtrans
ALTER TABLE public.midtrans_recovery_checks DROP COLUMN reviewed_at, DROP COLUMN reviewed_by_id,
  DROP COLUMN reviewed_by_name, DROP COLUMN review_note, DROP COLUMN review_deadline;
${sql}
\\echo :midtrans
ROLLBACK;
` }).trim().split(/\r?\n/);
    assert.equal(proofs.length, 2);
    assert.match(proofs[0], /^5 [a-f0-9]{64}$/);
    assert.equal(proofs[0], proofs[1]);
    assert.notEqual(proofs[0], readFileSync(join(good, recovery), "utf8").trim());
    await db.midtransRecoveryCheck.update({ where: finalCheck, data: decision });
    const attempt = { bookingId_attempt: { bookingId: booking.id, attempt: 1 } };
    await db.midtransRecoveryCheck.update({ where: attempt, data: { outcome: "PAID" } });
    const changedResult = altered("changed-result");
    await db.midtransRecoveryCheck.update({ where: attempt, data: { outcome: "UNAVAILABLE", needsReview: true } });
    const changedReview = altered("changed-review");
    await db.midtransRecoveryCheck.update({ where: attempt, data: { needsReview: false } });
    await db.booking.update({ where: { id: booking.id }, data: { midtransNextCheckAt: null } });
    const lostRetry = altered("lost-retry");
    await db.booking.update({ where: { id: booking.id }, data: { midtransNextCheckAt: at(1820) } });
    const missingRequest = altered("missing-request", "--exclude-table-data=public.deposit_request_decisions",
      "--exclude-table-data=public.deposit_review_requests");
    const missingDecision = altered("missing-decision", "--exclude-table-data=public.deposit_request_decisions");
    await db.depositReviewRequest.update({ where: { bookingId: booking.id }, data: { requestedAt: at(6) } });
    const changedRequest = altered("changed-request");
    await db.depositReviewRequest.update({ where: { bookingId: booking.id }, data: { requestedAt: at(5) } });
    await db.booking.update({ where: { id: booking.id }, data: { legacyPaymentReview: true } });
    const changedEligibility = altered("changed-eligibility");
    await db.booking.update({ where: { id: booking.id }, data: { legacyPaymentReview: false } });
    const where = { bookingId_deadline: { bookingId: booking.id, deadline } };
    await db.depositRequestDecision.update({ where, data: { note: "Catatan privat diubah." } });
    const changedDecision = altered("changed-decision");
    await db.depositRequestDecision.update({ where, data: { note } });
    await db.whatsAppFollowUp.update({ where: { id: followUp.id }, data: { outcome: "skip" } });
    const changedOutcome = altered("changed-outcome");
    await db.whatsAppFollowUp.update({ where: { id: followUp.id }, data: { outcome: followUp.outcome } });
    await db.whatsAppHandlingEvent.update({ where: { id: takeover.id }, data: { actorName: "Nama privat diubah" } });
    const changedEvent = altered("changed-handover");
    await db.whatsAppHandlingEvent.delete({ where: { id: takeover.id } });
    const missingEvent = altered("missing-handover");
    await db.$disconnect();
    execFileSync("docker", ["stop", "--timeout", "5", source.name]);

    const strict = ["2", "0", "--receipts", "0", "--require-series-history", "--require-operations-history", "--require-midtrans-history"];
    const mt = /riwayat Midtrans/i;
    const copies = join(root, "copies");
    const state = join(root, "state");
    const dp = /riwayat pemeriksaan DP/i;
    const wa = /riwayat serah terima WhatsApp/i;
    const privateData = /privat|080000000000|provider_rejected|[0-9a-f]{64}/i;
    let lastSuccess: string | undefined;
    let index = 0;
    for (const [dir, error] of [
      [good, null], [changedEligibility, dp], [missingRequest, dp], [missingDecision, dp], [changedRequest, dp], [changedDecision, dp],
      [changedOutcome, wa], [changedEvent, wa], [missingEvent, wa], [missingTable, mt], [missingChecks, mt],
      [changedResult, mt], [changedReview, mt], [lostRetry, mt], [changedRecoveryNote, mt],
      [changedRecoveryActor, mt], [missingRecoveryDecision, mt], [good, null],
    ] as const) {
      const expected = error ? 1 : 0;
      let result;
      if (process.platform === "linux") {
        const name = `nexcal-20261201T0100${String(index++).padStart(2, "0")}Z-snapshot`;
        cpSync(dir, join(copies, name), { recursive: true });
        result = weekly("run", copies, state, ...strict);
        const health = weekly("check", state);
        assert.equal(health.status, expected, health.stdout + health.stderr);
        assert.ok((health.stdout + health.stderr).includes(name));
        const status = readFileSync(join(state, "status.json"), "utf8");
        assert.doesNotMatch(status, privateData);
        const { last_success_at } = JSON.parse(status);
        if (error) assert.equal(last_success_at, lastSuccess);
        else lastSuccess = last_success_at;
          const summary = execFileSync("python3", ["scripts/report-recovery-health.py", copies, state], { encoding: "utf8" });
          assert.doesNotMatch(summary, privateData);
          assert.ok(!summary.includes(name));
          const report = JSON.parse(summary);
          // The edited dump has a matching checksum. Only the real restoration can reject its contents.
          assert.equal(report.copy.state, "ok");
          assert.equal(report.weekly.state, error ? "failed" : "success");
          assert.equal(report.weekly.lastSuccessAt, lastSuccess);
          assert.equal(report.weekly.operationsVerified, !error);
          assert.equal(report.weekly.midtransVerified, !error);
      } else {
        result = runDrill(dir, ...strict);
      }
      assert.equal(result.status, expected, result.stdout + result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, privateData);
      if (error) {
        assert.match(result.stderr, error);
        assert.doesNotMatch(result.stdout, /Latihan pemulihan berhasil/);
      } else {
        assert.match(result.stdout, /Permintaan cek DP: 1 \(isi terverifikasi\)/);
        assert.match(result.stdout, /Pemeriksaan Midtrans: 5 \(isi terverifikasi\)/);
        assert.match(result.stdout, /Serah terima WhatsApp: 2 \(isi terverifikasi\)/);
        assert.match(result.stdout, /Latihan pemulihan berhasil/);
      }
    }
  });

test("the restore drill checks waiting patients, consent and weekly visits across schedule changes", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-series-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  const origin = new Date("2026-01-01T09:00:00Z");
  const patient = { patientName: "Pasien Uji Seri", patientPhone: "+12025550123" };
  const when = (day: number) => {
    const date = new Date(+origin + day * 86400000);
    return { date, startTime: date, endTime: new Date(+date + 1800000) };
  };
  const seed = async () => {
    const org = await db.organization.create({ data: { name: "Drill", slug: "fixture" } });
    const other = await db.organization.create({ data: { name: "Other", slug: "other" } });
    for (const id of ["desk", "original", "replacement"]) {
      await db.user.create({ data: {
        id, name: id, email: `${id}@example.invalid`, hashedPassword: "unused", organizationId: org.id,
        role: id === "desk" ? "RECEPTIONIST" : "STAFF", deactivatedAt: id === "replacement" ? null : when(2).date,
      } });
    }
    const service = (userId: string) => db.serviceType.create({ data: {
      userId, name: "Kontrol", duration: 30, price: 350000, isActive: userId === "replacement",
    } });
    const first = await service("original");
    const replacement = await service("replacement");
    const visit = { ...patient, userId: first.userId, serviceTypeId: first.id, totalPrice: 350000, status: "CONFIRMED" as const };
    await db.booking.create({ data: {
      ...visit, ...when(0), id: "source", paymentStatus: "PAID", dpAmount: 175000, paymentGateway: "MIDTRANS",
      receipts: { create: [{ source: "MIDTRANS", amount: 175000, receivedAt: origin },
        { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: origin }] },
    } });
    const desk = { ...visit, deskCreatedById: "desk", deskAgreedAt: origin };
    const series = { ...desk, seriesSourceId: "source" };
    await db.booking.createMany({ data: [
      { ...series, ...when(8), id: "moved", seriesScheduledFor: when(7).date,
        userId: replacement.userId, serviceTypeId: replacement.id, rescheduleCount: 1, deskRescheduleCount: 1 },
      { ...series, ...when(14), id: "cancelled", seriesScheduledFor: when(14).date, status: "CANCELLED" },
      { ...series, ...when(21), id: "unchanged", seriesScheduledFor: when(21).date },
      { ...desk, ...when(28), id: "confirmed-from-queue" },
    ] });
    await db.waitlistEntry.createMany({ data: ["+12025550124", "+12025550125"].map(patientPhone => ({
      patientName: "Pasien Uji Antrean", patientPhone, serviceTypeId: first.id, startTime: when(21).date, organizationId: org.id,
    })) });
    const [front, next] = await db.waitlistEntry.findMany({ orderBy: { patientPhone: "asc" } });
    const event = { entryId: front.id, organizationId: org.id, actorId: "desk",
      startTime: front.startTime, serviceName: "Kontrol" };
    const minute = (value: number) => new Date(+origin + value * 60_000);
    // Both assignments have already expired. The archive must preserve their deadlines.
    await db.waitlistEvent.createMany({ data: [
      { ...event, id: "claimed", kind: "CLAIMED", createdAt: origin, expiresAt: minute(15) },
      { ...event, id: "waiting", kind: "WAITING", createdAt: minute(1), expiresAt: minute(16) },
      { ...event, entryId: "removed-entry", kind: "REMOVED", createdAt: minute(2) },
    ] });
    const pointer = (id: string, lastEventId: string | null) =>
      db.waitlistEntry.update({ where: { id }, data: { lastEventId } });
    const lost = snapshot("nexcal-20260101T005959Z-pointer0");
    await pointer(next.id, "waiting");
    const switched = snapshot("switched-handler");
    await pointer(next.id, null);
    await pointer(front.id, "claimed");
    const obsolete = snapshot("obsolete-pointer");
    await pointer(front.id, "waiting");
    const updateLast = (data: Prisma.WaitlistEventUncheckedUpdateInput) =>
      db.waitlistEvent.update({ where: { id: "waiting" }, data });
    await updateLast({ expiresAt: minute(17) });
    const extended = snapshot("bad-deadline");
    await updateLast({ expiresAt: minute(16), actorId: "original" });
    const wrongAgent = snapshot("wrong-agent");
    await updateLast({ actorId: "desk" });
    const good = snapshot("nexcal-20260101T010001Z-healthy0");
    const missing = snapshot("missing-queue", "--exclude-table=public.waitlist_entries");
    await db.waitlistEntry.updateMany({ data: { organizationId: other.id } });
    const wrongClinic = snapshot("other-clinic");
    await db.waitlistEntry.updateMany({ data: { organizationId: org.id } });
    await db.booking.update({ where: { id: "moved" }, data: { deskAgreedAt: null } });
    const noConsent = snapshot("nexcal-20260101T010000Z-invalid0");
    await db.booking.update({ where: { id: "moved" }, data: { deskAgreedAt: origin } });
    await db.booking.update({ where: { id: "cancelled" }, data: { seriesSourceId: null } });
    const noSource = snapshot("lost-source");
    await db.booking.update({ where: { id: "cancelled" }, data: { seriesSourceId: "source" } });
    await db.booking.update({ where: { id: "unchanged" }, data: { seriesScheduledFor: when(22).date } });
    return { good, missing, wrongClinic, noConsent, noSource, wrongDate: snapshot("wrong-date"),
      contacts: [lost, switched, obsolete, extended, wrongAgent] };
  };
  const { good, missing, wrongClinic, noConsent, noSource, wrongDate, contacts } = await seed().finally(() => db.$disconnect());
  execFileSync("docker", ["stop", "--timeout", "5", source.name]);
  const expected = ["5", "350000", "--receipts", "2", "--net", "350000", "--waitlist-entries", "2", "--series-visits", "3"];
  const privateData = /Pasien Uji|1202555012|confirmed-from-queue/;
  for (const archive of contacts) {
    await t.test("reject waitlist history " + basename(archive) + " even with correct counts", () => {
      const result = runDrill(archive, ...expected);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /riwayat penanganan daftar tunggu/i);
      assert.doesNotMatch(result.stdout + result.stderr, privateData);
    });
  }
  expected.push("--waitlist-events", "3");
  const healthy = runDrill(good, ...expected);
  assert.equal(healthy.status, 0, healthy.stdout + healthy.stderr);
  assert.match(healthy.stdout, /Entri daftar tunggu: 2\b/);
  assert.match(healthy.stdout, /Riwayat penanganan daftar tunggu: 3\b/);
  assert.match(healthy.stdout, /Kunjungan berulang: 3\b/);
  assert.doesNotMatch(healthy.stdout + healthy.stderr, privateData);
  const mismatch = runDrill(good, "--waitlist-entries", "1", "--series-visits", "2", "--waitlist-events", "2");
  assert.equal(mismatch.status, 1, mismatch.stdout);
  assert.match(mismatch.stderr, /Entri daftar tunggu berbeda/);
  assert.match(mismatch.stderr, /Riwayat penanganan daftar tunggu berbeda/);
  assert.match(mismatch.stderr, /Kunjungan berulang berbeda/);
  for (const archive of [missing, wrongClinic, noConsent, noSource, wrongDate]) {
    await t.test("reject " + basename(archive) + " without expected counts", () => {
      const result = runDrill(archive);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, archive === missing || archive === wrongClinic ? /daftar tunggu/i : /kunjungan berulang/i);
      assert.doesNotMatch(result.stdout + result.stderr, privateData);
    });
  }
  await t.test("weekly monitoring fails for missing consent and recovers on the next copy",
    { skip: process.platform !== "linux" }, () => {
      const copies = join(root, "recovery");
      const state = join(root, "state");
      cpSync(contacts[0], join(copies, basename(contacts[0])), { recursive: true });
      const lostContact = weekly("run", copies, state, ...expected);
      assert.equal(lostContact.status, 1, lostContact.stdout);
      assert.match(lostContact.stderr, /riwayat penanganan daftar tunggu/i);
      assert.equal(weekly("check", state).status, 1);
      cpSync(noConsent, join(copies, basename(noConsent)), { recursive: true });
      const rejected = weekly("run", copies, state);
      assert.equal(rejected.status, 1, rejected.stdout);
      assert.match(rejected.stderr, /kunjungan berulang/i);
      assert.equal(weekly("check", state).status, 1);
      cpSync(good, join(copies, basename(good)), { recursive: true });
      const restored = weekly("run", copies, state, ...expected);
      assert.equal(restored.status, 0, restored.stderr);
      assert.equal(weekly("check", state).status, 0);
      assert.doesNotMatch(restored.stdout + readFileSync(join(state, "status.json"), "utf8"), privateData);
    });
});

test("a restored overpayment retains the original owner review and net receipts", async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-review-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/overpayment-before-backup.ts"], {
    env: { ...process.env, DATABASE_URL: source.url },
  });
  const ledger = async (url: string) => {
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    try {
      return await db.booking.findUniqueOrThrow({
        where: { id: "late-deposit" }, select: {
          paymentStatus: true, midtransReviewReason: true, totalPrice: true, overpaymentReview: true,
          receipts: { orderBy: { source: "asc" }, include: { refunds: true } },
        },
      });
    } finally { await db.$disconnect(); }
  };
  const before = await ledger(source.url);
  const snapshot = snapshots(root, source);
  const missing = snapshot("nexcal-20260101T010000Z-missing0", "--exclude-table-data=public.overpayment_reviews");
  const missingRefund = snapshot("no-refund", "--exclude-table-data=public.payment_refunds");
  const good = snapshot("nexcal-20260101T010001Z-healthy0");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  let reopened: string, undated: string;
  try {
    const dp = before.receipts[1];
    await db.paymentReceipt.update({ where: { id: dp.id }, data: { receivedAt: null } });
    undated = snapshot("undated-deposit");
    await db.paymentReceipt.update({ where: { id: dp.id }, data: { receivedAt: dp.receivedAt } });
    await db.booking.update({ where: { id: "late-deposit" }, data: { paymentStatus: "REVIEW", midtransReviewReason: "OVERPAYMENT" } });
    reopened = snapshot("incorrectly-reopened");
    await db.booking.update({ where: { id: "late-deposit" }, data: { paymentStatus: "REVIEW", midtransReviewReason: "GATEWAY" } });
    await db.paymentRefund.create({ data: {
      id: randomUUID(), receiptId: before.receipts[0].id, amount: 5000, method: "CASH", reason: "Pengembalian tambahan",
      refundedAt: new Date(), recordedByName: "Pemilik Simulasi",
    } });
  } finally { await db.$disconnect(); }
  const disputed = snapshot("subsequent-dispute");
  execFileSync("docker", ["stop", "--time", "5", source.name]);
  const expected = ["1", "525000", "--paid-bookings", "1", "--receipts", "2", "--refunds", "1",
    "--refund-total", "175000", "--net", "350000", "--reviews", "0", "--overpayment-reviews", "1", "--closed-overpayments", "1"];
  for (const archive of [missing, missingRefund, undated, reopened]) {
    await t.test(`the drill rejects ${basename(archive)} even without expected totals`, { skip: !hasShell }, () => {
      const result = runDrill(archive);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /kelebihan bayar/i);
      assert.doesNotMatch(result.stdout, /Latihan pemulihan berhasil/);
    });
  }
  await t.test("later refunds and a new gateway dispute preserve history without counting as closed", { skip: !hasShell }, () => {
    const result = runDrill(disputed, "--overpayment-reviews", "1", "--closed-overpayments", "0", "--net", "345000");
    assert.equal(result.status, 0, result.stderr);
  });
  await t.test("the weekly status fails for missing history, then recovers on the next verified copy",
    { skip: process.platform !== "linux" }, () => {
      const copies = join(root, "recovery");
      const state = join(root, "state");
      const run = (...args: string[]) => weekly("run", copies, state, ...args);
      cpSync(missing, join(copies, basename(missing)), { recursive: true });
      const rejected = run();
      assert.equal(rejected.status, 1, rejected.stdout);
      assert.match(rejected.stderr, /kelebihan bayar/i);
      assert.equal(weekly("check", state).status, 1);
      cpSync(good, join(copies, basename(good)), { recursive: true });
      const result = run(...expected);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Kasus kelebihan bayar tetap ditutup: 1\b/);
      assert.match(result.stdout, /Penerimaan neto \(IDR\): 350000\b/);
      const health = weekly("check", state);
      assert.equal(health.status, 0, health.stderr);
      assert.ok(health.stdout.includes(basename(good)));
      assert.doesNotMatch(result.stdout + result.stderr + readFileSync(join(state, "status.json"), "utf8"),
        /Pemilik Simulasi|Pasien Simulasi|Bukti transfer|late-deposit/);
    });
  await t.test("the drill counts overpayment history separately from cash closing reviews", { skip: !hasShell }, () => {
    const result = runDrill(good, ...expected);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Riwayat penutupan kelebihan bayar: 1\b/);
    const mismatch = runDrill(good, "--overpayment-reviews", "2", "--closed-overpayments", "0", "--net", "525000");
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /Riwayat penutupan kelebihan bayar berbeda/);
    assert.match(mismatch.stderr, /Kasus kelebihan bayar tetap ditutup berbeda/);
    assert.match(mismatch.stderr, /Penerimaan neto \(IDR\) berbeda/);
  });

  const target = freshDatabase(t, "restored");
  execFileSync("docker", ["exec", "-i", target.name, "pg_restore", "--exit-on-error", "--single-transaction",
    "--no-owner", "--no-privileges", "-U", target.role, "-d", target.role], { input: readFileSync(join(good, "clinic.dump")) });
  const restored = await ledger(target.url);
  assert.deepEqual(restored, before);
  assert.equal(restored.paymentStatus, "PAID");
  assert.equal(restored.midtransReviewReason, null);
  const review = restored.overpaymentReview!;
  assert.deepEqual([review.reviewedById, review.reviewedByName, review.note, review.gross, review.refunded],
    ["drill-owner", "Pemilik Simulasi", "Bukti transfer cocok dengan mutasi bank.", BigInt(525000), 175000]);
  assert.ok(review.reviewedAt);
  assert.deepEqual(restored.receipts.map(r => [r.source, r.amount]), [["MANUAL", 350000], ["MIDTRANS", 175000]]);
  const refunds = restored.receipts.flatMap(row => row.refunds);
  assert.deepEqual(refunds.map(r => [r.receiptId, r.method, r.amount]), [[restored.receipts[0].id, "BANK_TRANSFER", 175000]]);
  const net = restored.receipts.reduce((sum, r) => sum + r.amount, 0) - refunds[0].amount;
  assert.equal(net, 350000);
  assert.equal(net - restored.totalPrice, 0);
});

test("the restore drill accepts a fully returned duplicate full payment", { skip: !hasShell }, t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-duplicate-full-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/overpayment-before-backup.ts", "--full"], {
    env: { ...process.env, DATABASE_URL: source.url },
  });
  const archive = snapshots(root, source)("duplicate-full");
  const result = runDrill(archive, "1", "700000", "--receipts", "2", "--refunds", "1", "--refund-total", "350000",
    "--net", "350000", "--overpayment-reviews", "1", "--closed-overpayments", "1");
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("restoring patient cancellations checks the original refund and keeps genuine expiries separate", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-cancellation-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/expired-before-backup.ts"], {
    env: { ...process.env, DATABASE_URL: source.url },
  });
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  const id = "expired-dp";
  try {
    // Model the portal cancellation before the payment deadline. The second
    // booking remains a genuine expiry with two transfers on its own receipt.
    await db.$executeRaw`UPDATE bookings SET patient_cancelled_at = payment_expired_at,
      payment_due_at = payment_expired_at + interval '15 minutes', payment_expired_at = NULL,
      cancel_reason = 'Dibatalkan oleh pasien melalui portal' WHERE id = ${id}`;
    const good = snapshot("nexcal-20260101T010001Z-healthy0");
    await db.booking.update({ where: { id }, data: { paymentStatus: "REVIEW", midtransReviewReason: "GATEWAY" } });
    const disputed = snapshot("dispute");
    await db.booking.update({ where: { id }, data: { paymentStatus: "REFUNDED", midtransReviewReason: null } });
    await db.$executeRaw`UPDATE bookings SET patient_cancelled_at = NULL WHERE id = ${id}`;
    const noMarker = snapshot("missing-marker");
    await db.$executeRaw`UPDATE bookings SET patient_cancelled_at = payment_due_at - interval '15 minutes' WHERE id = ${id}`;
    await db.expiredDepositReview.delete({ where: { bookingId: id } });
    const missing = snapshot("nexcal-20260101T010000Z-missing0");
    await db.$executeRaw`ALTER TABLE bookings DROP COLUMN patient_cancelled_at`;
    const brokenSchema = snapshot("missing-migrated-column");
    for (const archive of [noMarker, missing, brokenSchema]) {
      const rejected = runDrill(archive);
      assert.equal(rejected.status, 1, basename(archive) + rejected.stdout + rejected.stderr);
      assert.match(rejected.stderr, /pembatalan pasien/i);
    }
    const expected = ["2", "525000", "--receipts", "2", "--refunds", "3", "--net", "0",
      "--expired-payment-reviews", "1", "--closed-expired-payments", "1"];
    for (const archive of [good, disputed]) {
      const result = runDrill(archive, ...expected);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /Riwayat penutupan pembatalan pasien: 1\b/);
      assert.ok(result.stdout.includes("Kasus pembatalan pasien tetap ditutup: " + (archive === good ? 1 : 0)));
      assert.doesNotMatch(result.stdout, /Pemilik Simulasi|Pasien Simulasi|Bukti transfer|expired-dp/);
    }
    await t.test("weekly monitoring rejects missing portal evidence and recovers on a valid copy",
      { skip: process.platform !== "linux" }, () => {
        const copies = join(root, "recovery");
        const state = join(root, "state");
        for (const archive of [missing, good]) {
          cpSync(archive, join(copies, basename(archive)), { recursive: true });
          const result = weekly("run", copies, state);
          const status = archive === good ? 0 : 1;
          assert.equal(result.status, status, result.stdout + result.stderr);
          assert.equal(weekly("check", state).status, status);
        }
      });
  } finally { await db.$disconnect(); }
});

test("restoring clinic cancellations verifies the actor and refunds independently of cancellation text", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-clinic-cancellation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/expired-before-backup.ts"], {
    env: { ...process.env, DATABASE_URL: source.url },
  });
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  try {
    // The practitioner entered the exact expiry message before the DP arrived.
    // The owner cancelled a paid visit without giving a reason. Its two transfers
    // must still balance on the same receipt, even after a new dispute.
    await db.$executeRaw`UPDATE bookings b SET
      clinic_cancelled_at = CASE WHEN b.id = 'expired-dp' THEN b.payment_expired_at ELSE v.reviewed_at END,
      clinic_cancelled_by_id = CASE WHEN b.id = 'expired-dp' THEN 'staff-original' ELSE b.user_id END,
      clinic_cancelled_by_name = CASE WHEN b.id = 'expired-dp' THEN 'Praktisi Simulasi' ELSE v.reviewed_by_name END,
      clinic_cancelled_by_role = (CASE WHEN b.id = 'expired-dp' THEN 'STAFF' ELSE 'OWNER' END)::"Role",
      payment_expired_at = NULL, cancel_reason = CASE WHEN b.id = 'expired-dp' THEN b.cancel_reason END
      FROM expired_deposit_reviews v WHERE v.booking_id = b.id`;
    const good = snapshot("clinic-closed");
    const missing = snapshot("missing-clinic-review", "--exclude-table-data=public.expired_deposit_reviews");
    const noRefund = snapshot("missing-clinic-refund", "--exclude-table-data=public.payment_refunds");
    await db.booking.update({ where: { id: "expired-full" }, data: { paymentStatus: "REVIEW", midtransReviewReason: "GATEWAY" } });
    const disputed = snapshot("clinic-dispute");
    await db.$executeRaw`ALTER TABLE bookings DROP COLUMN clinic_cancelled_by_role`;
    const partial = snapshot("missing-clinic-actor-role");
    for (const archive of [missing, noRefund, partial]) {
      const result = runDrill(archive);
      assert.equal(result.status, 1, basename(archive) + result.stdout + result.stderr);
      assert.match(result.stderr, /pembatalan klinik/i);
    }
    for (const archive of [good, disputed]) {
      const result = runDrill(archive, "2", "525000", "--receipts", "2", "--refunds", "3", "--net", "0",
        "--expired-payment-reviews", "0", "--closed-expired-payments", "0");
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /Riwayat penutupan pembatalan pasien: 0\b/);
      assert.match(result.stdout, /Riwayat penutupan pembatalan klinik: 2\b/);
      assert.ok(result.stdout.includes("Kasus pembatalan klinik tetap ditutup: " + (archive === good ? 2 : 1)));
      assert.doesNotMatch(result.stdout, /Pemilik Simulasi|Praktisi Simulasi|staff-original|Bukti transfer/);
    }
  } finally { await db.$disconnect(); }
});

async function seedCashierCancellations(db: PrismaClient, payment: "mixed" | "cashier") {
  const owner = await db.user.create({ data: {
    name: "Pemilik Simulasi", role: "OWNER", email: "owner@example.invalid", hashedPassword: "unused",
    serviceTypes: { create: { name: "Konsultasi", duration: 30, price: 350000 } },
  }, include: { serviceTypes: true } });
  const receivedAt = new Date("2026-01-01T01:00:00Z");
  const cancelledAt = new Date("2026-01-01T02:00:00Z");
  const refund = (amount: number) => ({
    id: randomUUID(), amount, method: "BANK_TRANSFER" as const, reason: "Pembatalan",
    refundedAt: new Date("2026-01-01T03:00:00Z"), recordedById: owner.id, recordedByName: owner.name,
  });
  for (const id of ["portal", "clinic"]) {
    const startTime = new Date(id === "portal" ? "2026-01-02T01:00:00Z" : "2026-01-03T01:00:00Z");
    // The portal can quote a DP even when the patient pays the full amount at the desk.
    const dpAmount = id === "portal" ? 175000 : payment === "mixed" ? 100000 : 0;
    const cashier = payment === "mixed" ? 350000 - dpAmount : 350000;
    await db.booking.create({ data: {
      id, userId: owner.id, serviceTypeId: owner.serviceTypes[0].id,
      date: startTime, startTime, endTime: new Date(+startTime + 1800000),
      status: "CANCELLED", patientName: "Pasien Simulasi", patientPhone: "000",
      paymentGateway: payment === "mixed" ? "MIDTRANS" : null, paymentStatus: "REFUNDED", totalPrice: 350000, dpAmount,
      ...(id === "portal"
        ? { patientCancelledAt: cancelledAt, cancelReason: "Dibatalkan oleh pasien melalui portal" }
        : { clinicCancelledAt: cancelledAt, clinicCancelledById: owner.id,
            clinicCancelledByName: owner.name, clinicCancelledByRole: owner.role }),
      receipts: { create: [
        ...(payment === "mixed" ? [
          { id: id + "-dp", source: "MIDTRANS", amount: dpAmount, receivedAt, refunds: { create: refund(dpAmount) } },
        ] : []),
        { id: id + "-cashier", source: "MANUAL", cashierMethod: id === "portal" ? "CASH" : "BANK_TRANSFER",
          amount: cashier, receivedAt, refunds: { create: [refund(75000), refund(cashier - 75000)] } },
      ] },
      expiredDepositReview: { create: {
        reviewedById: owner.id, reviewedByName: owner.name, note: "Bukti transfer sesuai", amount: 350000,
      } },
    } });
  }
  return { receivedAt, cancelledAt };
}

test("restoring cancelled cashier and Midtrans payments preserves earlier owner decisions", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-cancelled-cashier-dp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  try {
    await seedCashierCancellations(db, "cashier");
    // The portal patient paid in full at the desk. No DP had arrived when the
    // owner reconciled the cashier refund. The original order has no token.
    await db.booking.update({ where: { id: "portal" }, data: { paymentGateway: "MIDTRANS" } });
    await db.$executeRaw`INSERT INTO cashier_cancellation_reviews
       (booking_id, reviewed_by_id, reviewed_by_name, reviewed_at, note, amount)
       SELECT booking_id, reviewed_by_id, reviewed_by_name, '2026-01-01T03:15:00Z', note, amount
       FROM expired_deposit_reviews WHERE booking_id = 'portal'`;
    await db.expiredDepositReview.delete({ where: { bookingId: "portal" } });
    const cashier = snapshot("cashier-before-dp");
    const invalid = [snapshot("missing-cashier-decision", "--exclude-table-data=public.cashier_cancellation_reviews")];

    // The second patient's DP had already been returned as an overpayment
    // before the clinic cancelled. Both visits now require owner review.
    await db.expiredDepositReview.delete({ where: { bookingId: "clinic" } });
    const owner = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
    const depositRefund = (receiptId: string, refundedAt: string) => db.paymentRefund.create({ data: {
      id: randomUUID(), receiptId, amount: 175000, method: "BANK_TRANSFER", reason: "Pengembalian DP",
      refundedAt: new Date(refundedAt), recordedById: owner.id, recordedByName: owner.name,
    } });
    for (const id of ["portal", "clinic"]) {
      await db.booking.update({ where: { id }, data: {
        paymentGateway: "MIDTRANS", dpAmount: 175000, paymentStatus: "REVIEW",
        midtransReviewReason: id === "portal" ? "PATIENT_CANCELLED" : "CLINIC_CANCELLED",
        receipts: { create: { id: id + "-dp", source: "MIDTRANS", amount: 175000,
          receivedAt: new Date(id === "portal" ? "2026-01-01T04:00:00Z" : "2026-01-01T01:10:00Z") } },
      } });
    }
    await depositRefund("clinic-dp", "2026-01-01T01:15:00Z");
    const audit = { reviewedById: owner.id, reviewedByName: owner.name, note: "Bukti transfer sesuai" };
    await db.overpaymentReview.create({ data: {
      bookingId: "clinic", ...audit, reviewedAt: new Date("2026-01-01T01:20:00Z"), gross: 525000, refunded: 175000,
    } });
    const pending = snapshot("review-after-cancellation");
    await depositRefund("portal-dp", "2026-01-01T04:15:00Z");
    await db.booking.updateMany({ data: { paymentStatus: "REFUNDED", midtransReviewReason: null } });
    await db.expiredDepositReview.createMany({ data: ["portal", "clinic"].map(bookingId =>
      ({ bookingId, ...audit, amount: 525000, reviewedAt: new Date("2026-01-01T05:00:00Z") })) });
    const closed = snapshot("closed-both-receipts");
    invalid.push(snapshot("missing-final-review", "--exclude-table-data=public.expired_deposit_reviews"));
    invalid.push(snapshot("missing-migrated-table", "--exclude-table=public.cashier_cancellation_reviews"));
    await db.booking.update({ where: { id: "portal" }, data: { paymentStatus: "REVIEW", midtransReviewReason: "GATEWAY" } });
    const disputed = snapshot("disputed-after-both");
    await db.booking.update({ where: { id: "portal" }, data: { paymentStatus: "REFUNDED", midtransReviewReason: null } });
    // Keep totals unchanged. A single split transfer after the first decision
    // is invalid even when it precedes the final decision on the two receipts.
    const split = { receiptId: "portal-cashier", amount: 75000 };
    await db.paymentRefund.updateMany({ where: split, data: { refundedAt: new Date("2026-01-01T10:15:00.001+07:00") } });
    invalid.push(snapshot("cashier-review-before-last-transfer"));
    await db.paymentRefund.updateMany({ where: split, data: { refundedAt: new Date("2026-01-01T10:15:00+07:00") } });
    await db.paymentRefund.updateMany({ where: { receiptId: "portal-dp" }, data: { refundedAt: new Date("2026-01-01T05:00:00.001Z") } });
    invalid.push(snapshot("combined-review-before-dp-refund"));
    await db.paymentRefund.updateMany({ where: { receiptId: "portal-dp" }, data: { refundedAt: new Date("2026-01-01T05:00:00Z") } });
    const simultaneous = snapshot("refund-at-review-instant");
    await db.$executeRaw`UPDATE cashier_cancellation_reviews SET amount = 525000`;
    invalid.push(snapshot("overwritten-first-review"));
    await db.$executeRaw`UPDATE cashier_cancellation_reviews SET amount = 350000`;
    await db.paymentRefund.updateMany({ where: { receiptId: "portal-cashier", amount: 75000 }, data: { receiptId: "portal-dp" } });
    invalid.push(snapshot("zero-net-wrong-receipt"));
    await db.paymentRefund.updateMany({ where: { receiptId: "portal-dp", amount: 75000 }, data: { receiptId: "portal-cashier" } });
    await db.$executeRaw`UPDATE cashier_cancellation_reviews SET booking_id = 'clinic'`;
    invalid.push(snapshot("conflicting-prior-decisions"));

    for (const [archive, net, patient, clinic] of [
      [cashier, "0", 1, 1], [pending, "175000", 0, 0], [closed, "0", 1, 1], [disputed, "0", 0, 1],
      [simultaneous, "0", 1, 1],
    ] as const) {
      const result = runDrill(archive, "2", archive === cashier ? "700000" : "1050000", "--net", net,
        "--receipts", archive === cashier ? "2" : "4", "--overpayment-reviews", archive === cashier ? "0" : "1",
        "--closed-overpayments", "0", "--expired-payment-reviews", "0");
      assert.equal(result.status, 0, basename(archive) + result.stdout + result.stderr);
      assert.ok(result.stdout.includes("Kasus pembatalan pasien tetap ditutup: " + patient));
      assert.ok(result.stdout.includes("Kasus pembatalan klinik tetap ditutup: " + clinic));
      assert.doesNotMatch(result.stdout, /Pemilik Simulasi|Pasien Simulasi|Bukti transfer|portal-cashier/);
    }
    for (const archive of invalid) {
      const result = runDrill(archive);
      assert.equal(result.status, 1, basename(archive) + result.stdout + result.stderr);
      assert.match(result.stderr, /pembatalan|kelebihan bayar/i);
    }
  } finally { await db.$disconnect(); }
});

test("restoring cancelled full payments distinguishes two equal receipts and their earlier reviews", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-cancelled-full-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  try {
    await seedCashierCancellations(db, "cashier");
    const owner = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
    const audit = { reviewedById: owner.id, reviewedByName: owner.name, note: "Bukti pengembalian sesuai" };
    // The portal checkout was paid after the cashier-only refund. The clinic
    // booking uses a legacy full checkout with the excess returned before cancellation.
    for (const id of ["portal", "clinic"]) {
      const portal = id === "portal";
      await db.booking.update({ where: { id }, data: {
        paymentGateway: "MIDTRANS", dpAmount: portal ? 350000 : 0,
        receipts: { create: {
          id: id + "-online", source: "MIDTRANS", amount: 350000,
          receivedAt: new Date(portal ? "2026-01-01T04:00:00Z" : "2026-01-01T01:10:00Z"),
          refunds: { create: {
            id: randomUUID(), amount: 350000, method: "BANK_TRANSFER", reason: "Pembayaran ganda",
            refundedAt: new Date(portal ? "2026-01-01T04:15:00Z" : "2026-01-01T01:15:00Z"),
            recordedById: owner.id, recordedByName: owner.name,
          } },
        } },
        expiredDepositReview: { update: { amount: 700000, reviewedAt: new Date("2026-01-01T05:00:00Z") } },
      } });
    }
    const closed = snapshot("two-full-receipts");
    await db.cashierCancellationReview.create({ data: {
      bookingId: "portal", ...audit, reviewedAt: new Date("2026-01-01T03:15:00Z"), amount: 350000,
    } });
    await db.overpaymentReview.create({ data: {
      bookingId: "clinic", ...audit, reviewedAt: new Date("2026-01-01T01:20:00Z"), gross: 700000, refunded: 350000,
    } });
    const prior = snapshot("two-full-receipts-with-prior-review");
    await db.paymentRefund.updateMany({ where: { receiptId: "portal-cashier", amount: 75000 }, data: { receiptId: "portal-online" } });
    const wrong = snapshot("two-full-receipts-wrong-allocation");
    const rejected = runDrill(wrong);
    assert.equal(rejected.status, 1, rejected.stdout + rejected.stderr);
    assert.match(rejected.stderr, /pembatalan/i);
    for (const archive of [closed, prior]) {
      const result = runDrill(archive, "2", "1400000", "--receipts", "4", "--refunds", "6", "--net", "0",
        "--overpayment-reviews", archive === prior ? "1" : "0", "--closed-overpayments", "0");
      assert.equal(result.status, 0, basename(archive) + result.stdout + result.stderr);
      assert.match(result.stdout, /Kasus pembatalan pasien tetap ditutup: 1\b/);
      assert.match(result.stdout, /Kasus pembatalan klinik tetap ditutup: 1\b/);
    }
  } finally { await db.$disconnect(); }
});

test("restoring cashier-only cancellations requires an explicit cancellation and a fully refunded dated receipt", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-cashier-cancellations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  try {
    const { receivedAt, cancelledAt } = await seedCashierCancellations(db, "cashier");
    const good = snapshot("cashier-closed");
    const invalid = [snapshot("missing-cashier-audit", "--exclude-table-data=public.expired_deposit_reviews")];
    // The clinic still nets to zero, but one patient has only received Rp275,000.
    const transfer = await db.paymentRefund.findFirstOrThrow({ where: { receiptId: "portal-cashier", amount: 75000 } });
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: "clinic-cashier" } });
    invalid.push(snapshot("partial-cashier-refund"));
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: transfer.receiptId } });
    const receipt = { id: "clinic-cashier" };
    await db.paymentReceipt.update({ where: receipt, data: { cashierMethod: null } });
    invalid.push(snapshot("missing-method"));
    await db.paymentReceipt.update({ where: receipt, data: { cashierMethod: "BANK_TRANSFER", receivedAt: null } });
    invalid.push(snapshot("undated-cashier"));
    await db.paymentReceipt.update({ where: receipt, data: { receivedAt } });
    const where = { id: "portal" };
    await db.booking.update({ where, data: { paymentRefId: "checkout-reference" } });
    invalid.push(snapshot("cashier-with-gateway-reference"));
    await db.booking.update({ where, data: { paymentRefId: null, paymentDueAt: cancelledAt } });
    invalid.push(snapshot("cashier-with-deadline"));
    await db.booking.update({ where, data: { paymentDueAt: null, patientCancelledAt: null, paymentExpiredAt: cancelledAt } });
    invalid.push(snapshot("cashier-with-expiry"));
    for (const archive of invalid) {
      const result = runDrill(archive);
      assert.equal(result.status, 1, basename(archive) + result.stdout + result.stderr);
      assert.match(result.stderr, /pembatalan klinik/i);
    }
    const result = runDrill(good, "2", "700000", "--receipts", "2", "--refunds", "4", "--refund-total", "700000",
      "--net", "0", "--expired-payment-reviews", "0", "--closed-expired-payments", "0");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Kasus pembatalan pasien tetap ditutup: 1\b/);
    assert.match(result.stdout, /Kasus pembatalan klinik tetap ditutup: 1\b/);
    assert.doesNotMatch(result.stdout, /Pemilik Simulasi|Pasien Simulasi|Bukti transfer|portal-cashier/);
  } finally { await db.$disconnect(); }
});

test("restoring mixed payment cancellations balances each Midtrans and cashier receipt separately", { skip: !hasShell }, async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-mixed-cancellations-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const snapshot = snapshots(root, source);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  try {
    const { receivedAt, cancelledAt } = await seedCashierCancellations(db, "mixed");
    const good = snapshot("closed-mixed");
    const transfer = await db.paymentRefund.findFirstOrThrow({ where: { receiptId: "portal-cashier", amount: 75000 } });
    // Both the booking and the whole clinic still net to zero after this wrong allocation.
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: "portal-dp" } });
    const invalid = [snapshot("wrong-receipt")];
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: transfer.receiptId } });
    await db.paymentReceipt.update({ where: { id: "clinic-cashier" }, data: { receivedAt: null } });
    invalid.push(snapshot("undated-cashier"));
    await db.paymentReceipt.update({ where: { id: "clinic-cashier" }, data: { receivedAt } });
    await db.expiredDepositReview.update({ where: { bookingId: "portal" }, data: { amount: 175000 } });
    invalid.push(snapshot("review-only-covers-dp"));
    await db.expiredDepositReview.update({ where: { bookingId: "portal" }, data: { amount: 350000 } });
    await db.booking.update({ where: { id: "portal" }, data: { dpAmount: 100000 } });
    invalid.push(snapshot("wrong-deposit"));
    await db.booking.update({ where: { id: "portal" }, data: {
      dpAmount: 175000, patientCancelledAt: null, paymentExpiredAt: cancelledAt,
      cancelReason: "Batas waktu pembayaran berakhir. Silakan pilih jadwal baru.",
    } });
    invalid.push(snapshot("expiry-with-cashier"));
    for (const archive of invalid) {
      const result = runDrill(archive);
      assert.equal(result.status, 1, basename(archive) + result.stdout + result.stderr);
      assert.match(result.stderr, /pembatalan klinik/i);
    }
    const result = runDrill(good, "2", "700000", "--receipts", "4", "--refunds", "6", "--refund-total", "700000",
      "--net", "0", "--expired-payment-reviews", "0", "--closed-expired-payments", "0");
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Kasus pembatalan pasien tetap ditutup: 1\b/);
    assert.match(result.stdout, /Kasus pembatalan klinik tetap ditutup: 1\b/);
  } finally { await db.$disconnect(); }
});

test("restoring expired Midtrans payments verifies each cancelled booking even when the clinic net is zero", async t => {
  const root = mkdtempSync(join(tmpdir(), "nexcal-expired-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = freshDatabase(t, "original");
  migrate(source.url, "deploy");
  execFileSync(process.execPath, ["--import", "tsx", "tests/fixtures/expired-before-backup.ts"], {
    env: { ...process.env, DATABASE_URL: source.url },
  });
  const snapshot = snapshots(root, source);
  const good = snapshot("nexcal-20260101T010001Z-healthy0");
  const missing = snapshot("nexcal-20260101T010000Z-missing0", "--exclude-table-data=public.expired_deposit_reviews");
  const invalid = [missing, snapshot("missing-table", "--exclude-table=public.expired_deposit_reviews")];
  const ledger = (db: PrismaClient) => db.booking.findMany({
    orderBy: { id: "asc" }, select: {
      status: true, paymentStatus: true, paymentExpiredAt: true, midtransReviewReason: true, expiredDepositReview: true,
      receipts: { include: { refunds: { orderBy: { id: "asc" } } } },
    },
  });
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  const before = await ledger(db);
  try {
    const dp = before[0].receipts[0];
    const transfer = before[1].receipts[0].refunds[0];
    // Moving a transfer leaves the clinic totals unchanged but both ledgers wrong.
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: dp.id } });
    invalid.push(snapshot("misattributed-transfer"));
    await db.paymentRefund.update({ where: { id: transfer.id }, data: { receiptId: transfer.receiptId } });
    await db.paymentReceipt.update({ where: { id: dp.id }, data: { source: "MANUAL" } });
    invalid.push(snapshot("manual-instead-of-midtrans"));
    await db.paymentReceipt.update({ where: { id: dp.id }, data: { source: "MIDTRANS" } });
    await db.expiredDepositReview.update({ where: { bookingId: dp.bookingId }, data: { amount: 175001 } });
    invalid.push(snapshot("wrong-owner-amount"));
    await db.expiredDepositReview.update({ where: { bookingId: dp.bookingId }, data: { amount: 175000 } });
    await db.booking.update({ where: { id: dp.bookingId }, data: { paymentStatus: "REVIEW", midtransReviewReason: "EXPIRED_DEPOSIT" } });
    invalid.push(snapshot("reopened-without-dispute"));
    await db.booking.update({ where: { id: dp.bookingId }, data: { midtransReviewReason: "GATEWAY" } });
  } finally { await db.$disconnect(); }
  const disputed = snapshot("subsequent-dispute");
  execFileSync("docker", ["stop", "--timeout", "5", source.name]);

  const expected = ["2", "525000", "--receipts", "2", "--refunds", "3", "--refund-total", "525000", "--net", "0",
    "--overpayment-reviews", "0", "--expired-payment-reviews", "2", "--closed-expired-payments", "2"];
  for (const archive of invalid) {
    await t.test("detect damaged expired payment history in " + basename(archive), { skip: !hasShell }, () => {
      const result = runDrill(archive);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /pembayaran terlambat/i);
      assert.doesNotMatch(result.stdout, /Latihan pemulihan berhasil/);
    });
  }
  await t.test("a dispute keeps the review but only the other case remains closed", { skip: !hasShell }, () => {
    const result = runDrill(disputed, "--expired-payment-reviews", "2", "--closed-expired-payments", "1", "--net", "0");
    assert.equal(result.status, 0, result.stderr);
    const healthy = runDrill(good, ...expected);
    assert.equal(healthy.status, 0, healthy.stderr);
    assert.match(healthy.stdout, /Kasus pembayaran terlambat tetap ditutup: 2\b/);
    assert.doesNotMatch(healthy.stdout, /Pemilik Simulasi|Pasien Simulasi|Bukti transfer|expired-dp/);
  });
  await t.test("weekly monitoring reports missing expired payment history until the next valid copy",
    { skip: process.platform !== "linux" }, () => {
      const copies = join(root, "recovery");
      const state = join(root, "state");
      cpSync(missing, join(copies, basename(missing)), { recursive: true });
      const rejected = weekly("run", copies, state);
      assert.equal(rejected.status, 1, rejected.stdout);
      assert.match(rejected.stderr, /pembayaran terlambat/i);
      assert.equal(weekly("check", state).status, 1);
      cpSync(good, join(copies, basename(good)), { recursive: true });
      const result = weekly("run", copies, state, ...expected);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Penerimaan neto \(IDR\): 0\b/);
      assert.equal(weekly("check", state).status, 0);
    });
  const target = freshDatabase(t, "restored");
  execFileSync("docker", ["exec", "-i", target.name, "pg_restore", "--exit-on-error", "--single-transaction",
    "--no-owner", "--no-privileges", "-U", target.role, "-d", target.role], { input: readFileSync(join(good, "clinic.dump")) });
  const restored = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.url }) });
  try {
    const after = await ledger(restored);
    assert.deepEqual(after, before);
    assert.equal(after.length, 2);
    for (const [i, visit] of after.entries()) {
      const amount = i === 0 ? 175000 : 350000;
      assert.deepEqual([visit.status, visit.paymentStatus, visit.midtransReviewReason], ["CANCELLED", "REFUNDED", null]);
      assert.equal(visit.expiredDepositReview?.amount, BigInt(amount));
      assert.deepEqual(visit.receipts.map(r => [r.source, r.amount]), [["MIDTRANS", amount]]);
      const refunds = visit.receipts[0].refunds;
      assert.equal(refunds.length, i + 1);
      assert.equal(amount - refunds.reduce((sum, r) => sum + r.amount, 0), 0);
    }
  } finally { await restored.$disconnect(); }
});
