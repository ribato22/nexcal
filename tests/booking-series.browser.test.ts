import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { addDays, addMinutes, addWeeks, format } from "date-fns";
import { id } from "date-fns/locale";
import { chromium, type Page } from "playwright-core";
import { createReturnVisitClinic } from "../scripts/seed-return-visit-clinic.cjs";
import { toDatabaseDate } from "../src/lib/booking-date";

test("receptionists create and manage only the weekly visits agreed with the patient", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  t.after(() => prisma.$disconnect());
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: [], env: {
    ...process.env, NODE_ENV: "development", AUTH_SECRET: randomUUID(), NEXT_TELEMETRY_DISABLED: "1",
    MIDTRANS_SERVER_KEY: "", NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true",
    NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
  t.after(() => { if (server.connected) server.disconnect(); });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(60_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });

  const patientName = "Ayu Simulasi";
  async function clinic(t: TestContext, viewport: { width: number; height: number }) {
    const { email, password, organizationId } = await createReturnVisitClinic(prisma, { requireEmpty: false });
    const members = { organizationId };
    const bookings = { user: members };
    t.after(async () => {
      await prisma.paymentReceipt.deleteMany({ where: { booking: bookings } });
      await prisma.booking.deleteMany({ where: bookings });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: organizationId } });
    });
    const source = await prisma.booking.findFirstOrThrow({ where: { ...bookings, patientName } });
    const scope = { userId: source.userId, serviceTypeId: source.serviceTypeId };
    await prisma.schedule.create({ data: {
      userId: source.userId, dayOfWeek: source.startTime.getDay(), startTime: "10:00", endTime: "12:00",
    } });
    const dates = [1, 2, 3, 4].map(n => addWeeks(source.startTime, n));
    const occupy = (startTime: Date) => prisma.booking.create({ data: {
      ...scope, startTime, endTime: addMinutes(startTime, 30), date: toDatabaseDate(startTime), totalPrice: 350000,
      patientName: "Pasien lain", patientPhone: "0000000001", status: "CONFIRMED",
    } });
    const context = await browser.newContext({ viewport, locale: "id-ID", timezoneId: "America/Los_Angeles", reducedMotion: "reduce",
      isMobile: viewport.width < 600, hasTouch: viewport.width < 600, serviceWorkers: "block" });
    t.after(() => context.close());
    await context.route("**/*", route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    const signIn = async () => {
      const page = await context.newPage();
      await page.goto(url + "/admin/bookings");
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Kata sandi", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Masuk", exact: true }).click();
      await page.waitForURL(url + "/admin/bookings");
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).first().waitFor();
      return page;
    };
    return { source, scope, bookings, organizationId, email, dates, occupy, signIn };
  }

  for (const [screen, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } })) {
    await t.test("create on " + screen, async t => {
      const { source, dates, occupy, signIn, organizationId } = await clinic(t, viewport);
      await prisma.organization.update({ where: { id: organizationId }, data: {
        whatsappRemindersEnabled: true, multiwaUrl: "https://example.invalid", multiwaApiKey: "test", multiwaSessionId: "test",
      } });
      const original = await prisma.booking.update({ where: { id: source.id }, data: { patientPhone: "+1 202-555-0123" } });
      await occupy(dates[1]);
      const page = await signIn();
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await page.getByRole("link", { name: "Pesan kunjungan berikutnya" }).waitFor();
      await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
      const dialog = page.getByRole("dialog", { name: "Kunjungan berulang" });
      assert.equal(await dialog.getByLabel("Tanggal pertama").inputValue(), format(dates[0], "yyyy-MM-dd"));
      const check = dialog.getByRole("button", { name: "Periksa jadwal", exact: true });
      await check.click();
      const rows = dialog.getByRole("group", { name: "Pilih tanggal" }).getByRole("checkbox");
      await rows.nth(3).waitFor();
      assert.ok(await rows.nth(1).isDisabled());
      assert.ok(!await rows.nth(1).isChecked());
      assert.match((await dialog.innerText()).replace(/\s/g, ""), /Rp350.000/);
      assert.doesNotMatch(await dialog.innerText(), /Pasien lain/);
      const consent = dialog.getByRole("checkbox", { name: /Pasien menyetujui/ });
      const reminders = dialog.getByRole("checkbox", { name: /pengingat WhatsApp/ });
      assert.ok(!await reminders.isChecked());
      assert.match(await dialog.innerText(), /pengingat WhatsApp untuk 3 kunjungan/);
      assert.match(await dialog.innerText(), /24 jam sebelum setiap kunjungan/);
      await reminders.check();
      const save = dialog.getByRole("button", { name: "Simpan 2 kunjungan" });
      await consent.check();
      await rows.nth(2).uncheck();
      assert.ok(!(await consent.isChecked()));
      assert.ok(!await reminders.isChecked());
      assert.match(await dialog.innerText(), /pengingat WhatsApp untuk 2 kunjungan/);
      assert.ok(await save.isDisabled());
      await reminders.check();
      assert.ok(await save.isDisabled());
      await consent.check();
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
      await save.scrollIntoViewIfNeeded();
      if (evidence) await page.screenshot({ path: join(evidence, `kunjungan-berulang-${screen}.png`),
        animations: "disabled", style: "nextjs-portal {display:none}" });
      await occupy(dates[3]);
      await save.click();
      await dialog.getByRole("alert").waitFor();
      assert.equal(await prisma.booking.count({ where: { seriesSourceId: source.id } }), 0);
      await check.click();
      await rows.nth(3).waitFor();
      assert.ok(await rows.nth(3).isDisabled());
      assert.ok(!(await consent.isChecked()));
      assert.ok(!await reminders.isChecked());
      await reminders.check();
      await consent.check();
      await save.click();
      await page.getByText("2 kunjungan baru untuk Ayu Simulasi tersimpan.", { exact: true }).waitFor();
      // Wait for the refreshed table before changing the visits or navigating away.
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).nth(2).waitFor();
      const created = await prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { startTime: "asc" },
        include: { receipts: true, whatsappReminder: true } });
      assert.deepEqual(created.map(b => b.startTime), [dates[0], dates[2]]);
      for (const row of created) {
        assert.deepEqual([row.userId, row.serviceTypeId, row.paymentStatus, row.receipts.length],
          [source.userId, source.serviceTypeId, "UNPAID", 0]);
        assert.equal(row.whatsappReminder?.status, "SCHEDULED");
        assert.deepEqual(row.whatsappReminder?.scheduledFor, addMinutes(row.startTime, -1440));
      }
      const moved = addMinutes(addDays(dates[0], 1), 60);
      await prisma.booking.update({ where: { id: created[0].id }, data: {
        startTime: moved, endTime: addMinutes(moved, 30), date: toDatabaseDate(moved),
        paymentStatus: "PAID", receipts: { create: { source: "MANUAL", cashierMethod: "CASH", amount: 350000, receivedAt: new Date() } },
      } });
      await prisma.booking.update({ where: { id: created[1].id }, data: { status: "CANCELLED" } });
      const seriesSnapshot = () => prisma.booking.findMany({ where: { seriesSourceId: source.id }, orderBy: { id: "asc" }, include: { receipts: true } });
      const beforeReview = await seriesSnapshot();
      // Neither child is on the filtered page. Their details must still be reachable.
      await page.goto(url + "/admin/bookings?status=COMPLETED");
      await page.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).click();
      await page.getByRole("button", { name: "Jadwalkan kunjungan berulang" }).click();
      await check.click();
      await dialog.getByRole("group", { name: "Pilih tanggal" }).waitFor();
      const text = await dialog.innerText();
      assert.match(text, /Dipindah/);
      assert.match(text, /Jadwal baru/);
      assert.ok(text.includes(format(moved, "d MMM yyyy, HH:mm", { locale: id })));
      assert.match(text, /Lunas/);
      assert.match(text, /Dibatalkan/);
      assert.doesNotMatch(text, /Pasien lain|Sudah dijadwalkan/);
      assert.equal(await dialog.getByRole("button", { name: /Simpan/ }).count(), 0);
      const details = dialog.getByRole("button", { name: /Detail kunjungan/ });
      assert.equal(await details.count(), 2);
      await details.last().scrollIntoViewIfNeeded();
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
      if (evidence) await page.screenshot({ path: join(evidence, `status-kunjungan-berulang-${screen}.png`),
        animations: "disabled", style: "nextjs-portal {display:none}" });
      for (const [index, expected] of [/11:00/, /Dibatalkan/].entries()) {
        await details.nth(index).click();
        const detail = page.getByRole("dialog", { name: "Detail reservasi" });
        await detail.waitFor();
        assert.match(await detail.innerText(), expected);
        await detail.getByRole("button", { name: "Tutup detail reservasi" }).click();
      }
      assert.deepEqual(await seriesSnapshot(), beforeReview);
      assert.deepEqual(await prisma.booking.findUnique({ where: { id: source.id } }), original);
    });

    await t.test("manage a paid source's follow-ups on " + screen, async t => {
      const { source, scope, bookings, email, dates, occupy, signIn } = await clinic(t, viewport);
      const desk = await prisma.user.findUniqueOrThrow({ where: { email } });
      await prisma.booking.update({ where: { id: source.id }, data: {
        paymentStatus: "PAID", paymentGateway: "MIDTRANS", dpAmount: 175000,
        receipts: { create: [
          { source: "MIDTRANS", amount: 175000, receivedAt: new Date() },
          { source: "MANUAL", cashierMethod: "CASH", amount: 175000, receivedAt: new Date() },
        ] },
      } });
      await prisma.booking.createMany({ data: dates.slice(0, 3).map(startTime => ({
        ...scope, patientName, patientPhone: source.patientPhone, totalPrice: 350000,
        startTime, endTime: addMinutes(startTime, 30), date: toDatabaseDate(startTime), status: "CONFIRMED" as const,
        seriesSourceId: source.id, seriesScheduledFor: toDatabaseDate(startTime), deskCreatedById: desk.id, deskAgreedAt: new Date(),
      })) });
      await occupy(addMinutes(dates[1], 60));
      const visits = () => prisma.booking.findMany({
        where: { seriesSourceId: source.id }, orderBy: { seriesScheduledFor: "asc" },
      });
      const others = () => prisma.booking.findMany({
        where: { ...bookings, seriesSourceId: null }, orderBy: { id: "asc" },
      });
      const receipts = () => prisma.paymentReceipt.findMany({
        where: { booking: bookings }, orderBy: { source: "asc" },
      });
      const initial = await visits();
      const protectedBookings = await others();
      const paid = await receipts();
      assert.deepEqual(paid.map(r => [r.bookingId, r.source, r.amount]), [
        [source.id, "MANUAL", 175000], [source.id, "MIDTRANS", 175000],
      ]);
      async function assertProtected() {
        const unchanged = await others();
        const original = unchanged.find(visit => visit.id === source.id);
        assert.equal(original?.paymentStatus, "PAID");
        assert.equal(original.totalPrice, 350000);
        assert.deepEqual(unchanged, protectedBookings, "The paid source and other patients must not change");
        assert.deepEqual(await receipts(), paid, "The clinic must keep exactly the same two receipts");
      }

      const page = await signIn();
      const dialog = page.getByRole("dialog", { name: "Kelola seri", exact: true });
      const action = (name: string) => dialog.getByRole("button", { name, exact: true });
      const consent = dialog.getByRole("checkbox", { name: /Pasien menyetujui/ });
      const review = action("Tinjau pilihan");
      const save = action("Simpan 2 perubahan");
      const keep = dialog.getByRole("radio", { name: /Pertahankan/ });
      const done = action("Kembali ke reservasi");
      async function capture(stage: string) {
        assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= innerWidth),
          "No horizontal scrolling on " + stage);
        if (evidence) await page.screenshot({ path: join(evidence, `kelola-seri-${stage}-${screen}.png`),
          animations: "disabled", style: "nextjs-portal {display:none}" });
      }
      async function openSeries(view: Page, index: number) {
        const confirmed = url + "/admin/bookings?status=CONFIRMED";
        if (view.url() !== confirmed) await view.goto(confirmed);
        // The unfiltered time range sorts the latest visit first. The dialog itself sorts forwards.
        await view.getByRole("button", { name: "Detail reservasi " + patientName, exact: true }).nth(2 - index).click();
        const detail = view.getByRole("dialog", { name: "Detail reservasi" });
        await detail.waitFor();
        assert.ok((await detail.innerText()).includes(format(dates[index], "d MMMM yyyy", { locale: id })));
        await detail.getByRole("button", { name: "Kelola seri", exact: true }).click();
        const sheet = view.getByRole("dialog", { name: "Kelola seri", exact: true });
        assert.ok(await sheet.getByRole("radio", { name: /Hanya kunjungan ini/ }).isChecked());
        return sheet;
      }
      async function propose(rechecking = false) {
        await dialog.getByRole("radio", { name: /Kunjungan ini dan berikutnya/ }).check();
        assert.equal(await dialog.getByLabel(/Tanggal baru pertama/).inputValue(), format(dates[0], "yyyy-MM-dd"));
        if (rechecking) assert.equal(await dialog.getByLabel(/Jam baru/).inputValue(), "11:00");
        else await dialog.getByLabel(/Jam baru/).fill("11:00");
        await action("Periksa jadwal").click();
        await keep.waitFor();
        assert.equal(await keep.isChecked(), rechecking, "Keep a valid conflict decision when another date changes");
        assert.equal(await review.isDisabled(), !rechecking);
        assert.match((await dialog.innerText()).replace(/\s/g, ""), /Rp350\.000/);
        assert.doesNotMatch(await dialog.innerText(), /Pasien lain/);
        await keep.scrollIntoViewIfNeeded();
        if (!rechecking) {
          await capture("konflik");
          await keep.check();
        }
        await review.click();
        await consent.waitFor();
        assert.ok(!await consent.isChecked() && await save.isDisabled());
        await consent.check();
      }

      await openSeries(page, 0);
      await capture("pilihan");
      await propose();
      // Change one visit through the single-visit route while the first tab is reviewing a batch.
      const tab = await page.context().newPage();
      const single = await openSeries(tab, 2);
      await single.getByRole("button", { name: "Jadwalkan ulang", exact: true }).click();
      const detail = tab.getByRole("dialog", { name: "Detail reservasi" });
      await detail.getByLabel("Jam baru", { exact: true }).selectOption("10:30");
      await detail.getByRole("button", { name: "Simpan jadwal", exact: true }).click();
      await tab.getByText("Jadwal kunjungan Ayu Simulasi telah diperbarui.", { exact: true }).waitFor();
      // Keep the single-visit tab open so its refresh can finish while the old tab submits.
      await page.bringToFront();
      const afterSingle = await visits();
      assert.deepEqual(afterSingle.slice(0, 2), initial.slice(0, 2));
      assert.deepEqual(afterSingle[2].startTime, addMinutes(dates[2], 30));
      await save.click();
      await dialog.getByRole("alert").filter({ hasText: /Jadwal berubah/ }).waitFor();
      assert.equal(await consent.count(), 0);
      await capture("tab-lama");
      assert.deepEqual(await visits(), afterSingle);
      await assertProtected();
      await action("Periksa lagi").click();
      await propose(true);
      await save.scrollIntoViewIfNeeded();
      await capture("tinjau");
      await save.click();
      await done.waitFor();
      await capture("hasil");
      const moved = await visits();
      assert.deepEqual(moved.map(v => v.startTime), [addMinutes(dates[0], 60), dates[1], addMinutes(dates[2], 60)]);
      assert.deepEqual(moved[1], initial[1], "The middle visit keeps its original time when the new slot is busy");
      const identity = (v: typeof moved[number]) => [v.id, v.managementToken, v.seriesScheduledFor, v.deskAgreedAt,
        v.rescheduleCount - v.deskRescheduleCount, v.totalPrice, v.paymentStatus];
      assert.deepEqual(moved.map(identity), initial.map(identity));
      await assertProtected();

      await done.click();
      await openSeries(page, 0);
      await dialog.getByLabel(/Mulai dari kunjungan/).selectOption({ index: 1 });
      await dialog.getByRole("radio", { name: /Batalkan sisa kunjungan/ }).check();
      await action("Periksa pembatalan").click();
      const reason = "Pasien meminta dua kunjungan terakhir dibatalkan.";
      await dialog.getByLabel(/Alasan pembatalan/).fill(reason);
      await review.click();
      const cancel = action("Batalkan 2 kunjungan");
      await consent.waitFor();
      assert.ok(!await consent.isChecked() && await cancel.isDisabled());
      await consent.check();
      await cancel.scrollIntoViewIfNeeded();
      await capture("pembatalan");
      await cancel.click();
      await done.waitFor();
      await capture("dibatalkan");
      const final = await visits();
      assert.deepEqual(final[0], moved[0], "The earlier visit must keep its newly agreed schedule");
      assert.deepEqual(final.map(identity), initial.map(identity));
      assert.deepEqual(final.slice(1).map(v => [v.status, v.cancelReason]), [["CANCELLED", reason], ["CANCELLED", reason]]);
      await dialog.getByRole("button", { name: /Buka detail/ }).last().click();
      const reopened = page.getByRole("dialog", { name: "Detail reservasi", exact: true });
      await reopened.waitFor();
      const history = reopened.getByRole("heading", { name: "Riwayat perubahan seri", exact: true });
      assert.equal(await history.count(), 1, "A reopened visit must show the series change history");
      const records = reopened.locator("section").filter({ hasText: "Riwayat perubahan seri" }).getByRole("listitem");
      assert.equal(await records.count(), 2);
      assert.ok((await records.first().innerText()).includes(reason));
      assert.match((await records.last().innerText()).replace(/\s+/g, " "), /10[:.]30.*11[:.]00/);
      assert.ok(await reopened.evaluate(d => d.scrollWidth <= d.clientWidth));
      await history.scrollIntoViewIfNeeded();
      await capture("riwayat");
      await assertProtected();

      // Exercise actual summary buttons without touching the OS clipboard, printer or messaging apps.
      await page.evaluate(`(() => {
        // On phones simulate a browser that drops :has() rules, including inside @media print.
        function dropUnsupportedRules(sheet) {
          for (let i = sheet.cssRules.length - 1; i >= 0; i--) {
            const rule = sheet.cssRules[i];
            if (rule instanceof CSSStyleRule && rule.selectorText.includes(":has(")) sheet.deleteRule(i);
            else if (rule instanceof CSSGroupingRule) dropUnsupportedRules(rule);
          }
        }
        if (innerWidth < 600) for (const sheet of document.styleSheets) {
          if (!sheet.href || new URL(sheet.href).origin === location.origin) dropUnsupportedRules(sheet);
        }
        const output = document.documentElement.dataset;
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
          writeText: async text => { output.copied = text; },
        } });
        Object.defineProperty(navigator, "share", { configurable: true, value: async ({ text }) => {
          output.shared = text;
        } });
        window.print = () => { output.printed = "yes"; };
      })()`);
      await reopened.getByRole("button", { name: "Ringkasan seri", exact: true }).click();
      const summary = page.getByRole("dialog", { name: "Ringkasan seri", exact: true });
      const entries = summary.locator(".series-summary-entry");
      await entries.nth(3).waitFor();
      assert.equal(await entries.count(), 4);
      assert.match((await entries.first().innerText()).replace(/\s/g, ""), /Kunjunganawal.*Lunas.*Rp350\.000/);
      assert.match((await entries.nth(1).innerText()).replace(/\s/g, ""), /11\.00.*Dipindah.*10\.00/);
      for (const entry of [entries.nth(2), entries.nth(3)]) {
        assert.match((await entry.innerText()).replace(/\s/g, ""), /Dibatalkan.*Tanpatagihan/);
      }
      assert.ok(await summary.evaluate(d => d.scrollWidth <= d.clientWidth && document.documentElement.scrollWidth <= innerWidth));
      assert.match(await summary.evaluate(d => getComputedStyle(d, "::backdrop").backgroundColor),
        /^rgb\(/, "The patient must not see other appointments behind the summary");
      if (evidence) await page.screenshot({ path: join(evidence, "ringkasan-seri-" + screen + ".png"),
        animations: "disabled", style: "nextjs-portal {display:none}" });

      assert.ok(await summary.evaluate(d => {
        const rect = d.getBoundingClientRect();
        return rect.left >= 0 && rect.top >= 0 && rect.right <= window.screen.width && rect.bottom <= window.screen.height;
      }), "The entire dialog including the actions must fit the device screen");
      const output = () => page.evaluate(() => ({ ...document.documentElement.dataset }));
      const copy = summary.getByRole("button", { name: "Salin ringkasan" });
      await copy.click();
      await summary.getByText("Ringkasan disalin.").waitFor();
      const { copied } = await output();
      assert.ok(copied && copied.includes(patientName) && copied.includes("Asia/Jakarta"));
      for (const value of [reason, source.patientPhone, "Pasien lain", "https://", ...final.map(b => b.managementToken)]) {
        assert.ok(value && !copied.includes(value), "Omit private details and admin-only data");
      }
      await summary.getByRole("button", { name: "Bagikan", exact: true }).click();
      await page.waitForFunction(() => Boolean(document.documentElement.dataset.shared));
      assert.equal((await output()).shared, copied);
      await summary.getByRole("button", { name: "Cetak jadwal" }).click();
      await page.waitForFunction(() => document.documentElement.dataset.printed === "yes");
      await page.emulateMedia({ media: "print" });
      const printed = await page.locator("body").innerText();
      assert.match(printed, /Kunjungan awal/);
      assert.equal(printed.match(/Dibatalkan/g)?.length, 2);
      assert.doesNotMatch(printed, /Pasien lain|Riwayat perubahan seri|Salin ringkasan|Pasien meminta/);
      if (evidence && screen === "desktop") {
        await page.pdf({ path: join(evidence, "jadwal-pasien.pdf"), format: "A4",
          margin: { top: "12mm", right: "12mm", bottom: "12mm", left: "12mm" } });
      }
      await page.emulateMedia({ media: "screen" });

      // Another receptionist rescheduled the first follow-up while the preview was open.
      const revised = addMinutes(final[0].startTime, 30);
      await prisma.booking.update({ where: { id: final[0].id }, data: { startTime: revised,
        endTime: addMinutes(revised, 30), rescheduleCount: { increment: 1 }, deskRescheduleCount: { increment: 1 } } });
      await page.evaluate(() => { delete document.documentElement.dataset.copied; });
      await copy.click();
      await summary.getByText(/Jadwal atau pembayaran berubah/).waitFor();
      assert.equal((await output()).copied, undefined);
      await copy.click();
      await summary.getByText("Ringkasan disalin.").waitFor();
      assert.match((await output()).copied ?? "", /11\.30/);
      await page.evaluate(() => { Object.defineProperty(navigator, "clipboard", { value: undefined }); });
      await copy.click();
      const manual = summary.getByLabel("Teks ringkasan");
      await manual.waitFor();
      assert.equal(await manual.inputValue(), (await output()).copied);
      await summary.getByRole("button", { name: "Tutup ringkasan" }).click();
      await reopened.waitFor();
      assert.equal(await page.locator("body.series-summary-open").count(), 0);
      await assertProtected();
    });
  }
});
