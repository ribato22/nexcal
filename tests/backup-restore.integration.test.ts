import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmdirSync, rmSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const loader = createRequire(__filename);
const postgresImage = "postgres:16-alpine";

async function freshDatabase(t: TestContext, role: string) {
  const name = `nexcal-drill-${role}-${randomUUID()}`;
  const password = randomUUID();
  execFileSync("docker", [
    "run", "--rm", "-d", "--name", name, "-p", "127.0.0.1::5432",
    "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_PASSWORD",
    "-e", `POSTGRES_USER=${role}`, postgresImage,
  ], { env: { ...process.env, POSTGRES_PASSWORD: password } });
  t.after(() => { execFileSync("docker", ["stop", name]); });
  const port = execFileSync("docker", ["port", name, "5432/tcp"], { encoding: "utf8" }).trim().split(":").pop();
  for (let attempt = 0; attempt < 60; attempt++) {
    const ready = spawnSync("docker", ["exec", name, "pg_isready", "-q", "-h", "127.0.0.1", "-U", role, "-d", role]);
    if (ready.status === 0) return { name, role, url: `postgresql://${role}:${password}@127.0.0.1:${port}/${role}` };
    await delay(500);
  }
  throw new Error("The disposable PostgreSQL server did not start.");
}

function migrate(url: string, action: "deploy" | "status") {
  execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", action], {
    env: { ...process.env, DATABASE_URL: url },
  });
}

test("a custom backup restores a paid booking, receipt protections and staff report access on another PostgreSQL server", async t => {
  const dir = mkdtempSync(join(tmpdir(), "nexcal-drill-"));
  const archive = join(dir, "clinic.dump");
  t.after(() => {
    rmSync(archive, { force: true });
    rmdirSync(dir);
  });
  const source = await freshDatabase(t, "original");
  migrate(source.url, "deploy");
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: source.url }) });
  const paidAt = new Date("2020-06-10T09:00:00Z");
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
    await db.booking.create({ data: {
      id: "paid-booking", userId: "provider", serviceTypeId: service.id,
      date: paidAt, startTime: paidAt, endTime: new Date(+paidAt + 1800000),
      patientName: "Synthetic", patientPhone: "000", status: "COMPLETED",
      totalPrice: 350000, dpAmount: 175000, paymentStatus: "PAID", paymentGateway: "MIDTRANS",
      receipts: { create: [
        { source: "MIDTRANS", amount: 175000, receivedAt: paidAt },
        { source: "MANUAL", amount: 175000, receivedAt: new Date(+paidAt + 600000) },
      ] },
    } });
  } finally {
    await db.$disconnect();
  }

  execFileSync("docker", ["exec", source.name, "pg_dump", "-Fc", "-U", source.role, "-d", source.role, "-f", "/tmp/clinic.dump"]);
  execFileSync("docker", ["cp", `${source.name}:/tmp/clinic.dump`, archive]);
  const target = await freshDatabase(t, "restored");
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
        assert.deepEqual(report.rows.map(r => [r.source, r.amount, r.receivedAt?.getTime()]), [
          ["MANUAL", 175000, +paidAt + 600000], ["MIDTRANS", 175000, +paidAt],
        ]);
      } else {
        assert.deepEqual([report.total, report.count, report.rows], [0, 0, []]);
      }
    }
  } finally {
    await prisma.$disconnect();
  }
});
