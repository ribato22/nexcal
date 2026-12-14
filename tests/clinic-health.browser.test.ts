import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { subHours } from "date-fns";
import { chromium } from "playwright-core";

test("only owners see system health and can refresh an overdue local backup without exposing credentials",
  { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL);
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  const { prisma } = await import("../src/lib/prisma");
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const secret = "SB-Mid-server-" + randomUUID();
  const clinic = await prisma.organization.create({ data: {
    name: "Klinik Melati", slug: randomUUID(), midtransServerKey: secret,
  } });
  const folder = await mkdtemp(join(tmpdir(), "nexcal-health-"));
  const file = join(folder, "backup.json");
  t.after(async () => {
    try {
      await rm(folder, { recursive: true, force: true });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", AUTH_SECRET: randomUUID(), NEXT_TELEMETRY_DISABLED: "1",
    NEXCAL_BACKUP_HEALTH_FILE: file, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
    NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
  t.after(async () => {
    if (server.connected) {
      const exited = once(server, "exit", { signal: AbortSignal.timeout(10_000) });
      server.disconnect();
      await exited;
    }
  });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  for (const role of ["OWNER", "RECEPTIONIST", "STAFF"] as const) {
    const { email } = await prisma.user.create({ data: {
      organizationId: clinic.id, name: "Intan", clinicName: clinic.name, role, hashedPassword, email: randomUUID() + "@example.invalid",
    } });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    await page.goto(url + "/admin/health");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    const landing = role === "RECEPTIONIST" ? "/admin/bookings" : "/admin/dashboard";
    await page.waitForURL(url + landing);
    await page.getByRole("main").getByRole("heading", { level: 1 }).first().waitFor();
    const link = page.getByRole("link", { name: "Kesehatan sistem", exact: true });
    if (role !== "OWNER") {
      assert.equal(await link.count(), 0);
      await page.goto(url + "/admin/health");
      await page.waitForURL(url + landing);
      await page.getByRole("main").getByRole("heading", { level: 1 }).first().waitFor();
      assert.equal(await page.getByText("Cadangan lokal", { exact: true }).count(), 0);
      await page.close();
      continue;
    }
    await link.click();
    await page.getByText("Belum dipantau", { exact: true }).waitFor();
    const refresh = page.getByRole("button", { name: "Periksa lagi" });
    await writeFile(file, JSON.stringify({ state: "ok", checkedAt: new Date(), startedAt: subHours(new Date(), 27) }));
    await refresh.click();
    await page.getByText("Lewat 26 jam", { exact: true }).waitFor();
    assert.ok(!(await page.content()).includes(secret));
    for (const [screen, width] of [["desktop", 1440], ["hp", 390]] as const) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
      if (directory) {
        await mkdir(directory, { recursive: true });
        await page.screenshot({ path: join(directory, "kesehatan-" + screen + ".png"),
          animations: "disabled", fullPage: true, style: "nextjs-portal {display:none}" });
      }
    }
    await writeFile(file, "{");
    await refresh.click();
    await page.getByText("Gagal diperiksa", { exact: true }).waitFor();
    await writeFile(file, JSON.stringify({ state: "ok", checkedAt: new Date(), startedAt: subHours(new Date(), 1) }));
    await refresh.click();
    await page.getByText("Cadangan valid", { exact: true }).waitFor();
    await page.close();
  }
});
