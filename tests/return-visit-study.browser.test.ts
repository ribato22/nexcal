import assert from "node:assert/strict";
import { fork, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, set, startOfDay } from "date-fns";
import { id } from "date-fns/locale";
import { chromium } from "playwright-core";
import studySession from "../scripts/research-return-visit.cjs";
import { toDatabaseDate } from "../src/lib/booking-date";

test("the facilitator must supply the study clinic address before Chrome opens", () => {
  const launcher = join(__dirname, "..", "scripts", "research-return-visit.cjs");
  for (const args of [["biasa"], ["prototipe", "http://127.0.0.1:PORT_STUDI"]]) {
    const result = spawnSync(process.execPath, [launcher, ...args], {
      encoding: "utf8", env: { ...process.env, NEXCAL_BROWSER_EXECUTABLE: "missing-study-browser" },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Masukkan alamat klinik simulasi/);
  }
});

test("a receptionist rehearses a return visit when 10:30 is occupied", { timeout: 180_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const password = randomUUID();
  const email = randomUUID() + "@example.invalid";
  const clinic = await prisma.organization.create({ data: { name: "Klinik studi", slug: randomUUID() } });
  const clinicMembers = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: clinicMembers } });
      await prisma.user.deleteMany({ where: clinicMembers });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const provider = "Dr. Intan (simulasi)";
  const service = "Konsultasi simulasi";
  const patient = "Ayu Simulasi";
  const today = startOfDay(new Date());
  const target = addDays(today, 2);
  const previous = addDays(today, -1);
  const targetLabel = format(target, "EEEE, d MMMM yyyy", { locale: id });
  await prisma.user.create({ data: { ...clinicMembers, role: "RECEPTIONIST", name: "Rani Simulasi", email, hashedPassword: await hash(password, 4) } });
  // Both practitioners offer the same service. The return visit must stay with Intan.
  for (const name of [provider, "Dr. Budi (simulasi)"]) {
    const member = await prisma.user.create({ data: {
      ...clinicMembers, role: "STAFF", name, email: randomUUID() + "@example.invalid", hashedPassword: "unused",
      dateOverrides: { create: { date: toDatabaseDate(target), isBlocked: false, startTime: "10:30", endTime: "11:30" } },
      serviceTypes: { create: { name: service, price: 350000, duration: 30 } },
    }, include: { serviceTypes: true } });
    if (name !== provider) continue;
    const visit = { userId: member.id, serviceTypeId: member.serviceTypes[0].id, patientPhone: "0000000000", totalPrice: 350000 };
    const oldStart = set(previous, { hours: 10 });
    const reserved = set(target, { hours: 10, minutes: 30 });
    await prisma.booking.createMany({ data: [
      { ...visit, date: toDatabaseDate(previous), patientName: patient, status: "COMPLETED", startTime: oldStart, endTime: addMinutes(oldStart, 30) },
      { ...visit, date: toDatabaseDate(target), patientName: "Slot simulasi", status: "CONFIRMED", startTime: reserved, endTime: addMinutes(reserved, 30) },
    ] });
  }
  const snapshot = () => prisma.booking.findMany({ where: { user: clinicMembers }, orderBy: { id: "asc" } });
  const before = await snapshot();
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
    MIDTRANS_SERVER_KEY: "", NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true",
  } });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(60_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (directory) await mkdir(directory, { recursive: true });

  for (const [screen, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
    for (const variant of ["biasa", "prototipe"] as const) {
      await t.test(screen + " / " + variant, async () => {
        const context = await browser.newContext({ viewport, locale: "id-ID", timezoneId: "Asia/Jakarta",
          reducedMotion: "reduce", serviceWorkers: "block", isMobile: screen === "phone", hasTouch: screen === "phone" });
        try {
          await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
          await context.addInitScript(studySession, { prototype: variant === "prototipe" });
          const page = await context.newPage();
          page.setDefaultTimeout(15_000);
          await page.goto(url + "/login");
          await page.getByLabel("Email", { exact: true }).fill(email);
          await page.getByLabel("Kata sandi", { exact: true }).fill(password);
          await page.getByRole("button", { name: "Masuk", exact: true }).click();
          await page.waitForURL("**/admin/bookings");
          await page.getByRole("button", { name: "Detail reservasi " + patient, exact: true }).click();
          const detail = page.getByRole("dialog", { name: "Detail reservasi" });
          await detail.getByRole("heading", { name: patient }).waitFor();
          assert.equal(await detail.getByRole("button", { name: "Simpan jadwal" }).count(), 0);
          if (variant === "prototipe") {
            await detail.getByRole("button", { name: "Pesan kunjungan berikutnya" }).click();
          } else {
            await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
            await page.getByRole("link", { name: "Portal reservasi" }).click();
            await page.getByRole("button", { name: provider, exact: true }).click();
            await page.getByRole("button", { name: new RegExp(service) }).click();
            await page.getByRole("button", { name: "Pilih jadwal", exact: true }).click();
          }
          await page.getByText("Pilih lewat kalender", { exact: true }).click();
          if (today.getMonth() !== target.getMonth()) await page.getByRole("button", { name: "Bulan berikutnya" }).click();
          await page.getByRole("button", { name: targetLabel, exact: true }).click();
          const slots = page.getByRole("region", { name: "Pilih waktu" });
          const occupied = slots.getByRole("button", { name: "10:30", exact: true });
          await occupied.waitFor();
          assert.ok(await occupied.isDisabled());
          if (directory && variant === "prototipe") {
            await occupied.scrollIntoViewIfNeeded();
            await page.screenshot({ path: join(directory, "slot-kunjungan-ulang-" + screen + ".png"),
              animations: "disabled", style: "nextjs-portal {display:none}" });
          }
          await slots.getByRole("button", { name: "11:00", exact: true }).click();
          await page.getByRole("button", { name: "Lanjut isi data diri" }).click();
          const identity = page.getByLabel("Nama lengkap");
          const phone = page.getByLabel("Nomor WhatsApp");
          assert.equal(await identity.inputValue(), "");
          assert.equal(await phone.inputValue(), "");
          await identity.fill(patient);
          await phone.fill("+12025550123");
          const review = page.locator(".pt-review-appointment:visible, .pt-summary:visible").first();
          const displayed = await review.innerText();
          for (const expected of [provider, service, targetLabel, "11:00"]) assert.ok(displayed.includes(expected), displayed);
          const prices = page.getByLabel("Rincian biaya sebelum konfirmasi");
          assert.deepEqual((await prices.locator("dd").allTextContents()).map(text => text.replace(/\s/g, "")), ["Rp350.000", "Rp0", "Rp350.000"]);
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          const submit = page.getByRole("button", { name: "Konfirmasi reservasi" });
          await submit.scrollIntoViewIfNeeded();
          if (directory) await page.screenshot({ path: join(directory, "kunjungan-ulang-" + screen + "-" + variant + ".png"),
            animations: "disabled", style: "nextjs-portal {display:none}" });
          // Exercise the launcher's capture listener with a valid form. A failed guard must fail the test.
          assert.deepEqual(await submit.evaluate(element => {
            const form = (element as HTMLButtonElement).form!;
            if (!form.checkValidity()) throw Error("Expected a valid synthetic form");
            let reachedForm = false;
            form.addEventListener("submit", () => { reachedForm = true; }, { capture: true, once: true });
            const accepted = form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
            return { accepted, reachedForm };
          }), { accepted: false, reachedForm: false });
          assert.deepEqual(await snapshot(), before);
        } finally { await context.close(); }
      });
    }
  }
});
