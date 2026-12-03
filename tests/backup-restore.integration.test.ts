import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const loader = createRequire(__filename);
const postgresImage = "postgres:16-alpine";

function freshDatabase(t: TestContext, role: string) {
  const name = `nexcal-drill-${role}-${randomUUID()}`;
  const password = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), "nexcal-drill-compose-"));
  const file = join(dir, "docker-compose.prod.yml").replaceAll("\\", "/");
  const env = { ...process.env, COMPOSE_PROJECT_NAME: name, COMPOSE_FILE: "", POSTGRES_PASSWORD: password, MSYS_NO_PATHCONV: "1" };
  const options = ["-p", name, "-f", file];
  const compose = (...args: string[]) =>
    execFileSync("docker", ["compose", ...options, ...args], { encoding: "utf8", env }).trim();
  const dbService = {
    image: postgresImage,
    environment: { POSTGRES_USER: role, POSTGRES_DB: role, POSTGRES_PASSWORD: "${POSTGRES_PASSWORD:?}" },
    ports: ["127.0.0.1::5432"],
    tmpfs: ["/var/lib/postgresql/data"],
    healthcheck: {
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", role, "-d", role],
      interval: "1s", timeout: "2s", retries: 60,
    },
  };
  writeFileSync(file, JSON.stringify({ services: { db: dbService } }));
  t.after(() => {
    try { compose("down", "--volumes"); }
    finally { rmSync(file); rmdirSync(dir); }
  });
  compose("up", "-d", "--wait", "--wait-timeout", "70");
  const port = compose("port", "db", "5432").split(":").pop();
  return {
    name: compose("ps", "-q", "db"), role, env, file, options,
    url: `postgresql://${role}:${password}@127.0.0.1:${port}/${role}`,
  };
}

function migrate(url: string, action: "deploy" | "status") {
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", action], {
    env: { ...process.env, DATABASE_URL: url },
  });
}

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
        { source: "MANUAL", amount: 175000, receivedAt: new Date(+paidAt + 600000), refunds: { create: {
          id: randomUUID(), amount: 175000, refundedAt: new Date("2020-06-11T09:00:00Z"),
          reason: "Pembatalan simulasi", recordedById: "owner", recordedByName: "owner",
        } } },
      ] },
    }, select: { receipts: { orderBy: { receivedAt: "desc" }, select: { id: true } } } });
    originalReceiptIds = booking.receipts.map(receipt => receipt.id);
  } finally {
    await db.$disconnect();
  }

  const hasShell = process.platform !== "win32" || !spawnSync("sh", ["-c", "exit 0"]).error;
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
  await t.test("operator drill validates the snapshot, totals and expected counts", { skip: !hasShell }, () => {
    const manifest = join(dir, "SHA256SUMS");
    const metadata = join(dir, "backup-started-at.utc");
    const digest = (contents: Buffer | string) => createHash("sha256").update(contents).digest("hex");
    const archiveEntry = digest(readFileSync(archive)) + "  clinic.dump\n";
    const startTime = readFileSync(metadata, "utf8");
    assert.match(startTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\n$/);
    // sha256sum prefixes binary filenames with "*" on Git for Windows.
    assert.equal(readFileSync(manifest, "utf8").replaceAll(" *", "  "), archiveEntry + digest(startTime) + "  backup-started-at.utc\n");
    const run = (...args: string[]) => spawnSync("sh",
      ["scripts/restore-drill.sh", dir.replaceAll("\\", "/"), ...args],
      { encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
    try {
      const restored = run("1", "350000");
      assert.equal(restored.status, 0, restored.stderr);
      assert.ok(restored.stdout.includes(startTime.trim()));
      assert.match(restored.stdout, /Jumlah reservasi: 1\b/);
      assert.match(restored.stdout, /Penerimaan bruto bertanggal \(IDR\): 350000\b/);

      rmSync(metadata);
      writeFileSync(manifest, archiveEntry);
      const mismatched = run("1", "1");
      assert.equal(mismatched.status, 1, mismatched.stderr);
      assert.match(mismatched.stdout, /Waktu modifikasi clinic.dump/);
      assert.match(mismatched.stderr, /berbeda dari pembanding/);

      writeFileSync(manifest, "0".repeat(64) + "  clinic.dump\n");
      const corrupted = run();
      assert.equal(corrupted.status, 1, corrupted.stderr);
      assert.match(corrupted.stderr, /Checksum clinic.dump tidak cocok/);
    } finally {
      rmSync(manifest, { force: true });
      rmSync(metadata, { force: true });
    }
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
