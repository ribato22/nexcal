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

test("only owners can distinguish local backups, recovery copies and weekly restores without exposing credentials",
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
  const recovery = join(folder, "recovery.json");
  t.after(async () => {
    try {
      await rm(folder, { recursive: true, force: true });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", AUTH_SECRET: randomUUID(), NEXT_TELEMETRY_DISABLED: "1",
    NEXCAL_BACKUP_HEALTH_FILE: file, NEXCAL_RECOVERY_HEALTH_FILE: recovery, NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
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
    const row = (name: string) => page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name, exact: true }),
    });
    const local = row("Cadangan lokal");
    const copy = row("Salinan di server pemulihan");
    const weekly = row("Uji pemulihan mingguan");
    if (role !== "OWNER") {
      assert.equal(await link.count(), 0);
      await page.goto(url + "/admin/health");
      await page.waitForURL(url + landing);
      await page.getByRole("main").getByRole("heading", { level: 1 }).first().waitFor();
      for (const item of [local, copy, weekly]) assert.equal(await item.count(), 0);
      assert.equal(await page.getByText(/Riwayat DP dan WhatsApp terverifikasi/).count(), 0);
      await page.close();
      continue;
    }
    await link.click();
    for (const item of [local, copy, weekly]) await item.getByText("Belum dipantau", { exact: true }).waitFor();
    const refresh = page.getByRole("button", { name: "Periksa lagi" });
    await writeFile(file, JSON.stringify({ state: "ok", checkedAt: new Date(), startedAt: subHours(new Date(), 27) }));
    await refresh.click();
    await local.getByText("Lewat 26 jam", { exact: true }).waitFor();
    async function capture(name: string) {
      assert.ok(!(await page.content()).includes(secret));
      const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
      if (directory) await mkdir(directory, { recursive: true });
      for (const [screen, width] of [["desktop", 1440], ["hp", 390]] as const) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (directory) await page.screenshot({ path: join(directory, name + "-" + screen + ".png"),
          animations: "disabled", fullPage: true, style: "nextjs-portal {display:none}" });
      }
    }
    await capture("kesehatan");
    await writeFile(file, "{");
    await refresh.click();
    await local.getByText("Gagal diperiksa", { exact: true }).waitFor();
    await writeFile(file, JSON.stringify({ state: "ok", checkedAt: new Date(), startedAt: subHours(new Date(), 1) }));
    await refresh.click();
    await local.getByText("Cadangan valid", { exact: true }).waitFor();

    const now = new Date();
    const ago = (hours: number) => subHours(now, hours);
    const passed = (at: Date) => ({ state: "success", at, lastSuccessAt: at, operationsVerified: true, midtransVerified: true });
    async function checkRecovery(report: object, expectedCopy: string, expectedWeekly: string) {
      await writeFile(recovery, JSON.stringify(report));
      await refresh.click();
      await copy.getByText(expectedCopy, { exact: true }).waitFor();
      await weekly.getByText(expectedWeekly, { exact: true }).waitFor();
      await local.getByText("Cadangan valid", { exact: true }).waitFor();
      assert.equal(await local.getAttribute("data-tone"), "ok");
      assert.equal(await copy.getAttribute("data-tone"), expectedCopy === "Salinan valid" ? "ok" : "attention");
      assert.equal(await weekly.getAttribute("data-tone"), expectedWeekly === "Lulus" ? "ok" : "attention");
    }
    await checkRecovery({
      checkedAt: now, copy: { state: "ok", startedAt: ago(27) },
      weekly: { state: "failed", at: ago(1), lastSuccessAt: ago(7 * 24), operationsVerified: false },
    }, "Lewat 26 jam", "Gagal");
    await weekly.getByText(/Terakhir lulus/).waitFor();
    await capture("pemulihan-gagal");

    await checkRecovery({
      checkedAt: now, copy: { state: "ok", startedAt: ago(1) }, weekly: passed(ago(8 * 24 + 1)),
    }, "Salinan valid", "Lewat 8 hari");
    // An old report must not leave either remote check green, even if both succeeded then.
    await checkRecovery({
      checkedAt: ago(27), copy: { state: "ok", startedAt: ago(29) }, weekly: passed(ago(28)),
    }, "Laporan terlambat", "Laporan terlambat");
    await checkRecovery({ unavailable: true }, "Laporan tidak masuk", "Laporan tidak masuk");
    await checkRecovery({
      checkedAt: now, copy: { state: "ok", startedAt: ago(1) },
      weekly: { ...passed(ago(2)), operationsVerified: false },
    }, "Salinan valid", "Riwayat belum terverifikasi");
    assert.equal(await weekly.getByText(/Terakhir lulus/).count(), 0);
    await checkRecovery({
      checkedAt: now, copy: { state: "ok", startedAt: ago(1) },
      weekly: { ...passed(ago(2)), midtransVerified: undefined },
    }, "Salinan valid", "Riwayat belum terverifikasi");
    await weekly.getByText(/riwayat pemeriksaan Midtrans/).waitFor();
    assert.equal(await weekly.getByText(/Terakhir lulus/).count(), 0);
    await capture("pemulihan-tanpa-bukti-midtrans");
    await checkRecovery({
      checkedAt: now, copy: { state: "ok", startedAt: ago(2) }, weekly: passed(ago(1)),
    }, "Salinan valid", "Lulus");
    await weekly.getByText(/Riwayat DP dan WhatsApp terverifikasi/).waitFor();
    await weekly.getByText(/Pemeriksaan Midtrans juga cocok/).waitFor();
    await capture("pemulihan-sehat");
    await page.close();
  }
});
