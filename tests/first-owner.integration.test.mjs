import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client/index.js";
import { compare } from "bcryptjs";

test("only one first owner can initialize an empty NexCal installation", async t => {
  const url = process.env.NEXCAL_TEST_DATABASE_URL;
  assert.ok(url, "Use an empty, migrated, disposable database for NEXCAL_TEST_DATABASE_URL.");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  t.after(() => prisma.$disconnect());
  assert.equal(await prisma.organization.count(), 0, "First-owner tests require an empty organization table.");
  assert.equal(await prisma.user.count(), 0, "First-owner tests require an empty user table.");
  const prefix = randomUUID();
  const accounts = ["A", "B"].map(suffix => ({
    organization: `Practice ${prefix} ${suffix}`, name: `Owner ${suffix}`,
    email: `Owner-${prefix}-${suffix}@example.invalid`, password: randomUUID(),
  }));
  async function run(input, args = ["--stdin"]) {
    const entry = fileURLToPath(new URL("../prisma/first-owner.mjs", import.meta.url));
    const child = spawn(process.execPath, [entry, ...args], {
      env: { ...process.env, DATABASE_URL: url }, stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    for (const pipe of [child.stdout, child.stderr]) {
      pipe.setEncoding("utf8");
      pipe.on("data", chunk => { output += chunk; });
    }
    const exit = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    child.stdin.end(JSON.stringify(input));
    const code = await exit;
    if (input.password) assert.ok(!output.includes(input.password), "Password appeared in CLI output.");
    return { code, output };
  }
  try {
    await t.test("invalid or truncated credentials leave the database empty", async () => {
      const invalidEmail = await run({ ...accounts[0], email: "invalid" });
      assert.equal(invalidEmail.code, 1);
      assert.match(invalidEmail.output, /email/i);
      const truncated = await run({ ...accounts[0], password: "界".repeat(25) });
      assert.equal(truncated.code, 1);
      assert.match(truncated.output, /72 byte/i);
      assert.equal((await run(accounts[0], [])).code, 1, "Piped credentials require explicit --stdin.");
      assert.equal(await prisma.organization.count(), 0);
      assert.equal(await prisma.user.count(), 0);
    });

    await t.test("concurrent attempts create one owner and no demo bookings, even on retry", async () => {
      const attempts = await Promise.all(accounts.map(account => run(account)));
      assert.deepEqual(attempts.map(result => result.code).sort(), [0, 1]);
      const successIndex = attempts.findIndex(result => result.code === 0);
      assert.match(attempts[1 - successIndex].output, /sudah berisi/);
      const winner = accounts[successIndex];
      const owner = await prisma.user.findUniqueOrThrow({ where: { email: winner.email }, include: { organization: true } });
      assert.equal(owner.role, "OWNER");
      assert.equal(owner.organization.name, winner.organization);
      assert.equal(owner.clinicName, winner.organization);
      assert.equal(owner.name, winner.name);
      assert.equal(await compare(winner.password, owner.hashedPassword), true);
      assert.equal(await prisma.booking.count(), 0);
      assert.equal(await prisma.serviceType.count(), 0);

      const retry = await run({ ...winner, password: randomUUID() });
      assert.equal(retry.code, 1);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).hashedPassword, owner.hashedPassword);
      assert.equal(await prisma.organization.count(), 1);
      assert.equal(await prisma.user.count(), 1);
      await prisma.user.delete({ where: { id: owner.id } });
      assert.equal((await run(winner)).code, 1, "An organization without staff is still an existing installation.");
      await prisma.organization.delete({ where: { id: owner.organizationId } });
    });

    await t.test("a standalone legacy user keeps control of the installation", async () => {
      const existing = await prisma.user.create({ data: { email: accounts[0].email, name: "Legacy", hashedPassword: "unused" } });
      assert.equal((await run(accounts[1])).code, 1);
      assert.equal(await prisma.organization.count(), 0);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: existing.id } })).role, "STAFF");
    });
  } finally {
    await prisma.user.deleteMany({ where: { email: { in: accounts.map(a => a.email) } } });
    await prisma.organization.deleteMany({ where: { name: { in: accounts.map(a => a.organization) } } });
  }
});
