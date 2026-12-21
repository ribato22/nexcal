import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { hash } from "bcryptjs";
import { addDays, addMinutes, setHours, startOfDay, subDays } from "date-fns";
import { chromium, type Locator, type Page, type Route } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";
import { ignoreDevReloads } from "./fixtures/dev-reloads";

test("two receptionists hand over WhatsApp across midnight, takeover and disconnection", { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a migrated, disposable PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { name: "Klinik Simulasi Melati", slug: randomUUID(),
    whatsappRemindersEnabled: true, multiwaUrl: "http://127.0.0.1:1", multiwaSessionId: "mock", multiwaApiKey: "mock" } });
  t.after(async () => {
    try {
      await prisma.booking.deleteMany({ where: { user: { organizationId: clinic.id } } });
      await prisma.user.deleteMany({ where: { organizationId: clinic.id } });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const member = { organizationId: clinic.id, hashedPassword: await hash(password, 4) };
  const morning = await prisma.user.create({ data: { ...member, role: "RECEPTIONIST", name: "Sari Resepsionis", email: randomUUID() + "@example.invalid" } });
  const desk = await prisma.user.create({ data: { ...member, role: "RECEPTIONIST", name: "Rani Resepsionis", email: randomUUID() + "@example.invalid" } });
  const doctor = await prisma.user.create({ data: { ...member, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid",
    serviceTypes: { create: { name: "Konsultasi", duration: 30 } } }, include: { serviceTypes: true } });
  const startTime = setHours(addDays(startOfDay(new Date()), 1), 10);
  const visit = await prisma.booking.create({ data: { userId: doctor.id, serviceTypeId: doctor.serviceTypes[0].id,
    date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30), status: "CONFIRMED",
    patientName: "Ayu Simulasi", patientPhone: "080000000000", patientNotes: "Catatan privat simulasi" } });
  const bookingId = visit.id;
  const scheduledFor = subDays(startTime, 1);
  await prisma.bookingReminder.create({ data: { bookingId, status: "FAILED", failureReason: "restore_review",
    scheduledFor, nextAttemptAt: scheduledFor } });
  await prisma.bookingLifecycleJob.create({ data: { bookingId, channel: "whatsapp", kind: "confirmed",
    state: "attention", reason: "delivery_unknown", attempts: 1 } });

  const midnight = startOfDay(startTime);
  async function cancellation(patientName: string, day: number) {
    const start = addDays(startTime, day);
    const cancelled = await prisma.booking.create({ data: {
      userId: doctor.id, serviceTypeId: doctor.serviceTypes[0].id,
      startTime: start, endTime: addMinutes(start, 30), date: toDatabaseDate(start),
      status: "CANCELLED", patientName, patientPhone: "080000000000",
    } });
    await prisma.bookingLifecycleJob.create({ data: { bookingId: cancelled.id, channel: "whatsapp", kind: "cancelled",
      state: "attention", reason: "delivery_unknown", attempts: 1 } });
    return cancelled;
  }
  const previous = await cancellation("Wulan Simulasi", -2);
  const handover = await cancellation("Raka Simulasi", -1);
  const future = await cancellation("Dewi Simulasi", 1);
  const transfer = await prisma.whatsAppFollowUp.findFirstOrThrow({ where: { bookingId: handover.id, kind: "cancelled" } });

  const clock = pathToFileURL(join(__dirname, "fixtures", "clinic-clock.mjs")).href;
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], { execArgv: ["--import", clock], env: {
    ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
    NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true",
  } });
  t.after(async () => {
    if (!server.connected) return;
    const exited = once(server, "exit", { signal: AbortSignal.timeout(10_000) });
    server.disconnect();
    await exited;
  });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  async function setClinicTime(minutes: number) {
    const clinicTime = +addMinutes(midnight, minutes);
    const ack = once(server, "message", { signal: AbortSignal.timeout(10_000) });
    server.send({ clinicTime });
    assert.deepEqual((await ack)[0], { clinicTime });
  }
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  const incident = (page: Page, kind: string) => page.getByRole("article").filter({ hasText: visit.patientName }).filter({ hasText: kind });
  const reminder = (page: Page) => incident(page, "Pengingat kunjungan");
  const message = (page: Page) => incident(page, "Konfirmasi reservasi");
  async function signIn(email: string, phone: boolean) {
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
    await ignoreDevReloads(page);
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(/\/admin\//);
    return page;
  }
  async function openQueue(email: string, phone: boolean) {
    const page = await signIn(email, phone);
    await page.goto(url + "/admin/notifications");
    await page.getByRole("heading", { name: "Notifikasi WhatsApp" }).waitFor();
    await page.getByRole("link", { name: /Perlu ditinjau/ }).waitFor();
    await reminder(page).waitFor();
    await message(page).waitFor();
    assert.equal(await page.getByRole("button", { name: /kirim ulang|coba lagi/i }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(!(await page.getByRole("main").innerText()).includes(visit.patientNotes!));
    if (evidence) await page.screenshot({ path: join(evidence, phone ? "notifications-phone.png" : "notifications-desktop.png"),
      animations: "disabled", style: "nextjs-portal { display: none }" });
    assert.equal(await reminder(page).getByRole("button", { name: "Saya tangani" }).count(), 1);
    assert.equal(await reminder(page).getByRole("button", { name: "Tinjau" }).count(), 0);
    return page;
  }

  // Issue both sessions at the start of the simulated shift. A jump from the real
  // clock just after midnight to the following 00.20 can exceed the 24-hour session.
  await setClinicTime(-1);
  const desktop = await openQueue(morning.email, false);
  const mobile = await openQueue(desk.email, true);
  const views = [desktop, mobile];
  const staff = [morning, desk];
  const button = (page: Page, name: string) => reminder(page).getByRole("button", { name, exact: true });
  const assigned = (page: Page) => button(page, "Tinjau");
  const save = (page: Page) => button(page, "Simpan hasil");
  const refresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const capture = async (page: Page, name: string) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await page.screenshot({ path: join(evidence, name + (page === mobile ? "-phone.png" : "-desktop.png")),
      fullPage: true, animations: "disabled", style: "nextjs-portal { display: none }" });
  };

  // Release both simultaneous clicks only when the two writes have reached the network.
  async function race(control: (page: Page) => Locator) {
    const action = "**/admin/notifications*";
    const gates = views.map(() => Promise.withResolvers<Route>());
    const handlers = gates.map(gate => (route: Route) => {
      if (route.request().method() !== "POST" || !route.request().headers()["next-action"]) return route.continue();
      gate.resolve(route);
    });
    await Promise.all(views.map((page, i) => page.route(action, handlers[i])));
    const timeout = setTimeout(() => gates.forEach(gate => gate.reject(Error("Both claims must arrive"))), 30_000);
    try {
      await Promise.all([
        Promise.all(gates.map(gate => gate.promise)).then(routes => Promise.all(routes.map(route => route.continue()))),
        ...views.map(page => control(page).click()),
      ]);
    } finally {
      clearTimeout(timeout);
      await Promise.all(views.map((page, i) => page.unroute(action, handlers[i])));
    }
  }

  // A cancellation that is still being handled must not vanish when the clinic day rolls over.
  const transferRow = (page: Page) => page.locator("#case-" + transfer.id);
  const transferButton = (page: Page, name: string) => transferRow(page).getByRole("button", { name, exact: true });
  const visitDate = new Intl.DateTimeFormat("id-ID", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta",
  }).format(handover.startTime);
  const handoff = (page: Page) => page.getByRole("dialog", { name: "Serah terima" });
  const group = (page: Page, name: string) => handoff(page).getByRole("region", { name, exact: true });
  const entry = (page: Page, groupName: string, patient: string) =>
    group(page, groupName).getByRole("link").filter({ hasText: patient });
  async function openHandoff(page: Page) {
    await page.goto(url + "/admin/today");
    await page.getByRole("button", { name: "Serah terima", exact: true }).click();
    await handoff(page).waitFor();
  }
  await transferButton(desktop, "Saya tangani").click();
  await transferButton(desktop, "Tinjau").waitFor();
  for (const page of views) {
    await openHandoff(page);
    await entry(page, "Sebelumnya", previous.patientName).waitFor();
    await entry(page, "Mendatang", future.patientName).waitFor();
    assert.equal(await entry(page, "Mendatang", visit.patientName).count(), 2);
    const current = await entry(page, "Hari ini", handover.patientName).innerText();
    assert.ok(current.includes(visitDate));
    assert.match(current, /00[.:]09.*10 menit lagi/);
    assert.match(current, page === desktop ? /Anda tangani/ : /Ditangani Sari Resepsionis/);
    await capture(page, "shift-before-midnight");
  }
  await setClinicTime(1);
  // One tab regains focus. The other must update in place with its regular polling cycle.
  await refresh(desktop);
  await Promise.all(views.map(async page => {
    const carried = entry(page, "Sebelumnya", handover.patientName);
    await carried.waitFor({ timeout: 35_000 });
    assert.equal(await entry(page, "Hari ini", visit.patientName).count(), 2);
    assert.equal(await entry(page, "Mendatang", future.patientName).count(), 1);
    assert.equal(await handoff(page).getByRole("link").filter({ hasText: handover.patientName }).count(), 1);
    const updated = await carried.innerText();
    assert.ok(updated.includes(visitDate));
    assert.match(updated, /00[.:]09.*8 menit lagi/);
    assert.match(updated, page === desktop ? /Anda tangani/ : /Ditangani Sari Resepsionis/);
    assert.ok(await handoff(page).evaluate(el => el.scrollWidth <= el.clientWidth));
    await capture(page, "shift-after-midnight");
    await carried.click();
    await transferRow(page).getByRole("heading", { name: handover.patientName }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("case"), transfer.id);
    assert.equal(new URL(page.url()).hash, "#case-" + transfer.id);
    assert.equal(await transferButton(page, "Ambil alih").count(), 0);
  }));
  await transferButton(desktop, "Tinjau").waitFor();
  assert.equal(await transferButton(mobile, "Tinjau").count(), 0);
  await setClinicTime(9);
  await Promise.all(views.map(refresh));
  await race(page => transferButton(page, "Ambil alih"));
  await Promise.all(views.map(page => transferRow(page).getByText(/^Ditangani /).first().waitFor()));
  const takeovers = await Promise.all(views.map(page => transferButton(page, "Tinjau").count()));
  assert.deepEqual([...takeovers].sort(), [0, 1]);
  const taker = takeovers.indexOf(1);
  const handling = views[taker];
  const observer = views[1 - taker];
  await openHandoff(observer);
  const open = entry(observer, "Sebelumnya", handover.patientName);
  assert.ok((await open.innerText()).includes(staff[taker].name));
  await transferButton(handling, "Tinjau").click();
  await transferRow(handling).getByRole("radio", { name: "Ditangani di luar NexCal" }).check();
  await transferButton(handling, "Simpan hasil").click();
  await transferRow(handling).waitFor({ state: "hidden" });
  await refresh(observer);
  await open.waitFor({ state: "hidden" });
  await entry(observer, "Sebelumnya", previous.patientName).waitFor();
  const closed = await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: transfer.id },
    include: { handlingEvents: { orderBy: { id: "asc" } } } });
  assert.deepEqual([closed.actorId, closed.outcome], [staff[taker].id, "manual"]);
  assert.deepEqual(closed.handlingEvents.map(e => [e.action, e.actorId, e.at]), [
    ["claim", morning.id, addMinutes(midnight, -1)], ["takeover", staff[taker].id, addMinutes(midnight, 9)],
  ]);
  assert.equal(await prisma.whatsAppFollowUp.count({ where: { bookingId: handover.id } }), 1);
  const unchanged = await prisma.bookingLifecycleJob.findMany({ where: { bookingId: handover.id },
    select: { channel: true, state: true, attempts: true, reason: true } });
  assert.deepEqual(unchanged, [{ channel: "whatsapp", state: "attention", attempts: 1, reason: "delivery_unknown" }]);

  await Promise.all(views.map(page => page.goto(url + "/admin/notifications")));
  await race(page => button(page, "Saya tangani"));
  await Promise.all(views.map(page => reminder(page).getByText(/Ditangani /).first().waitFor()));
  const outcomes = await Promise.all(views.map(page => assigned(page).count()));
  assert.deepEqual([...outcomes].sort(), [0, 1]);
  const winner = outcomes.indexOf(1);
  const [first, other] = [views[winner], views[1 - winner]];
  assert.match(await reminder(other).innerText(), new RegExp(staff[winner].name));
  await capture(other, "observer");
  assert.equal(await button(other, "Ambil alih").count(), 0);
  assert.equal(await message(other).getByRole("button", { name: "Saya tangani" }).count(), 1);

  await assigned(first).click();
  const draft = first.getByRole("radio", { name: "Tidak perlu dikirim" });
  await draft.check();
  await capture(first, "review");
  await first.context().setOffline(true);
  await first.getByText(/Koneksi terputus/).waitFor();
  assert.ok(await save(first).isDisabled());
  await first.context().setOffline(false);
  await first.getByText(/Koneksi terputus/).waitFor({ state: "hidden" });
  assert.ok(await draft.isChecked());
  assert.ok(await save(first).isEnabled());

  // Freeze only background reads. The stale decision must go to the real action.
  const syncUrl = url + "/api/admin/notifications";
  const frozen = await first.request.get(syncUrl);
  assert.equal(frozen.status(), 200);
  assert.match(frozen.headers()["cache-control"], /no-store/);
  assert.doesNotMatch(await frozen.text(), /080000000000|Catatan privat/);
  const endpoint = "**/api/admin/notifications*";
  await first.route(endpoint, route => route.fulfill({ response: frozen }));
  const followUp = await prisma.whatsAppFollowUp.findFirstOrThrow({ where: { bookingId, kind: "reminder" } });
  await setClinicTime(20);
  await refresh(other);
  await button(other, "Ambil alih").click();
  await assigned(other).click();
  await capture(other, "review");
  await save(first).click();
  await first.getByText(/sudah ditinjau atau berubah/i).waitFor();
  await first.unroute(endpoint);
  await refresh(first);
  await reminder(first).getByText(new RegExp(staff[1 - winner].name)).first().waitFor();
  assert.equal(await save(first).count(), 0);
  assert.equal((await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: followUp.id } })).reviewedAt, null);

  await button(other, "Serahkan ke antrean").click();
  await button(other, "Saya tangani").waitFor();
  // Watch the original tab update without a reload or a foreground event.
  await button(first, "Saya tangani").waitFor({ timeout: 35_000 });
  await button(first, "Saya tangani").click();
  await assigned(first).click();
  await first.getByRole("radio", { name: "Sudah diterima MultiWA" }).check();
  await save(first).click();
  await reminder(first).waitFor({ state: "hidden" });
  await refresh(other);
  await reminder(other).waitFor({ state: "hidden" });
  for (const page of views) {
    await page.getByRole("link", { name: /Riwayat/ }).click();
    await reminder(page).getByText(/Sudah diterima MultiWA/).waitFor();
    await reminder(page).getByText(/Riwayat penanganan/).click();
    await capture(page, "handoff");
  }
  const history = await reminder(other).innerText();
  assert.ok(history.includes(staff[winner].name) && history.includes(staff[1 - winner].name));
  assert.match(history, /mengambil alih/i);
  assert.match(history, /menyerahkan/i);
  assert.doesNotMatch(history, /Tidak perlu dikirim/);
  const saved = await prisma.whatsAppFollowUp.findUniqueOrThrow({ where: { id: followUp.id },
    include: { handlingEvents: { orderBy: { id: "asc" } } } });
  assert.deepEqual([saved.outcome, saved.actorId], ["verified", staff[winner].id]);
  assert.deepEqual(saved.handlingEvents.map(event => [event.action, event.actorId]), [
    ["claim", staff[winner].id], ["takeover", staff[1 - winner].id],
    ["release", staff[1 - winner].id], ["claim", staff[winner].id],
  ]);
  assert.equal(await message(other).count(), 0);
  await other.getByRole("link", { name: "Perlu ditinjau" }).click();
  await message(other).waitFor();
  await other.getByRole("link", { name: "Pengingat", exact: true }).click();
  await other.getByText("Tidak ada notifikasi yang perlu ditinjau").waitFor();
  await other.getByRole("link", { name: "Reservasi", exact: true }).and(other.locator("main a")).click();
  await message(other).waitFor();
  const raw = await prisma.bookingReminder.findUniqueOrThrow({ where: { bookingId } });
  assert.deepEqual([raw.status, raw.failureReason, raw.attempts, raw.sentAt], ["FAILED", "restore_review", 0, null]);
  const queued = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: { bookingId, channel: "whatsapp" } } });
  assert.deepEqual([queued.state, queued.reason, queued.attempts], ["attention", "delivery_unknown", 1]);
  // Once a new delivery revision supersedes this incident its history belongs to the visit.
  await message(other).getByRole("button", { name: "Saya tangani" }).click();
  await message(other).getByRole("button", { name: "Tinjau" }).waitFor();
  await prisma.bookingLifecycleJob.update({ where: { bookingId_channel: { bookingId, channel: "whatsapp" } },
    data: { revision: { increment: 1 }, state: "pending" } });
  await other.goto(url + "/admin/bookings");
  await other.getByRole("button", { name: "Detail reservasi Ayu Simulasi" }).click();
  const detail = other.getByRole("dialog", { name: "Detail reservasi" });
  await detail.getByText("Penanganan WhatsApp sebelumnya", { exact: true }).click();
  await detail.getByText(staff[1 - winner].name + " mulai menangani", { exact: true }).waitFor();
  await capture(other, "visit-history");

  await t.test("an ambiguous WhatsApp confirmation is held for manual follow-up without a retry or private link", async () => {
    // Simulate a legacy booking and let the worker and database trigger open the case.
    const at = addMinutes(startTime, 90);
    const ambiguous = await prisma.booking.create({ data: {
      userId: doctor.id, serviceTypeId: doctor.serviceTypes[0].id, status: "CONFIRMED",
      date: toDatabaseDate(at), startTime: at, endTime: addMinutes(at, 30),
      patientName: "Laras Simulasi", patientPhone: "447700900123", patientNotes: "Catatan pribadi Laras",
    } });
    const { dispatchNextBookingLifecycle } = await import("../src/lib/booking-lifecycle-queue");
    const jobKey = { bookingId: ambiguous.id, channel: "whatsapp" };
    await prisma.bookingLifecycleJob.create({ data: { ...jobKey, kind: "confirmed" } });
    const send = t.mock.fn(async () => {});
    const dispatch = () => dispatchNextBookingLifecycle({ whatsapp: send, calendar: async () => ({ meetingUrl: null }) }, ambiguous.id);
    assert.equal(await dispatch(), true);
    assert.equal(await dispatch(), false);
    assert.equal(send.mock.callCount(), 0);
    const held = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: jobKey } });
    assert.deepEqual([held.state, held.reason, held.attempts], ["attention", "invalid_phone", 1]);
    const cases = () => prisma.whatsAppFollowUp.findMany({ where: { bookingId: ambiguous.id } });
    const opened = await cases();
    assert.deepEqual(opened.map(c => [c.kind, c.reason, c.reviewedAt]), [["confirmed", "invalid_phone", null]]);
    const card = (page: Page) => page.locator("#case-" + opened[0].id);
    const retry = /kirim ulang|coba lagi/i;
    function assertPrivate(payload: string) {
      for (const value of [ambiguous.patientPhone, ambiguous.patientNotes!, ambiguous.managementToken, "/booking/manage/"]) {
        assert.ok(!payload.includes(value), "The notification queue must not expose patient contact data or management links");
      }
    }
    // Check with an owner before anyone claims the case. Receptionists never
    // have the retry control even for a normal transient delivery failure.
    const owner = await prisma.user.create({ data: {
      ...member, role: "OWNER", name: "Pemilik Simulasi", email: randomUUID() + "@example.invalid",
    } });
    const ownerPage = await signIn(owner.email, false);
    await ownerPage.goto(url + "/admin/bookings");
    const row = ownerPage.getByRole("row").filter({ hasText: ambiguous.patientName });
    await row.getByText("Dikonfirmasi", { exact: true }).waitFor();
    await row.getByText("WhatsApp ditahan. Konfirmasikan nomor pasien.", { exact: true }).waitFor();
    assert.equal(await row.getByRole("button", { name: retry }).count(), 0);
    await ownerPage.close();

    await Promise.all(views.map(async page => {
      await page.goto(url + "/admin/notifications?filter=message");
      await card(page).getByText("Nomor tidak valid", { exact: true }).waitFor();
      await card(page).getByText("Konfirmasi reservasi", { exact: true }).waitFor();
      await card(page).getByRole("heading", { name: ambiguous.patientName }).waitFor();
      assert.equal(await card(page).getByRole("button", { name: retry }).count(), 0);
      assertPrivate(await page.content());
    }));
    const snapshot = await mobile.request.get(syncUrl + "?filter=message");
    assert.equal(snapshot.status(), 200);
    const body = await snapshot.text();
    assert.ok(body.includes(opened[0].id));
    assertPrivate(body);
    const problem = card(mobile);
    await problem.getByRole("button", { name: "Saya tangani" }).click();
    await problem.getByRole("button", { name: "Tinjau" }).click();
    assert.equal(await problem.getByRole("radio", { name: "Sudah diterima MultiWA" }).count(), 0);
    assert.equal(await problem.getByRole("radio", { name: "Tidak perlu dikirim" }).count(), 1);
    await problem.getByRole("radio", { name: "Ditangani di luar NexCal" }).check();
    assert.equal(await problem.getByRole("button", { name: retry }).count(), 0);
    await mobile.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await capture(mobile, "invalid-number");
    await problem.getByRole("button", { name: "Simpan hasil" }).click();
    await problem.waitFor({ state: "hidden" });
    await refresh(desktop);
    await card(desktop).waitFor({ state: "hidden" });
    await desktop.getByRole("link", { name: "Riwayat", exact: true }).click();
    await card(desktop).getByText("Ditangani di luar NexCal", { exact: true }).waitFor();
    await card(desktop).getByText("Nomor tidak valid", { exact: true }).waitFor();
    assertPrivate(await desktop.content());
    await capture(desktop, "invalid-phone-history");
    assert.deepEqual((await cases()).map(c => [c.id, c.actorId, c.outcome]), [[opened[0].id, desk.id, "manual"]]);
    assert.deepEqual(await prisma.bookingLifecycleJob.findMany({ where: { bookingId: ambiguous.id } }), [held]);
    assert.equal(await dispatch(), false);
    assert.equal(send.mock.callCount(), 0);
  });

  await t.test("recovery keeps its context and only offers MultiWA verification for a clear destination", async () => {
    for (const [page, minutes, patientPhone, canVerify] of [
      [mobile, 150, "819012345678", false],
      [desktop, 180, "+81 90-1234-5678", true],
    ] as const) {
      const at = addMinutes(startTime, minutes);
      const booking = await prisma.booking.create({ data: {
        userId: doctor.id, serviceTypeId: doctor.serviceTypes[0].id, status: "CONFIRMED",
        date: toDatabaseDate(at), startTime: at, endTime: addMinutes(at, 30),
        patientName: "Pasien Pemulihan", patientPhone,
        lifecycleJobs: { create: { channel: "whatsapp", kind: "confirmed", state: "attention", reason: "restore_review" } },
      } });
      const issue = await prisma.whatsAppFollowUp.findFirstOrThrow({ where: { bookingId: booking.id } });
      await page.goto(url + "/admin/notifications?filter=message");
      const card = page.locator("#case-" + issue.id);
      await card.getByText("Ditahan setelah pemulihan", { exact: true }).waitFor();
      const payload = await (await page.request.get(syncUrl + "?filter=message")).text();
      assert.ok(payload.includes(issue.id));
      assert.ok(!payload.includes(patientPhone) && !(await page.content()).includes(patientPhone));
      await card.getByRole("button", { name: "Saya tangani" }).click();
      await card.getByRole("button", { name: "Tinjau" }).click();
      await card.getByText(canVerify ? /Cocokkan riwayat MultiWA/ : /Konfirmasikan nomor dan kode negara/).waitFor();
      assert.equal(await card.getByRole("radio", { name: "Sudah diterima MultiWA" }).count(), canVerify ? 1 : 0);
      const result = canVerify ? "Sudah diterima MultiWA" : "Ditangani di luar NexCal";
      await card.getByRole("radio", { name: result }).check();
      await capture(page, "restored-destination");
      await card.getByRole("button", { name: "Simpan hasil" }).click();
      await card.waitFor({ state: "hidden" });
      await page.getByRole("link", { name: "Riwayat", exact: true }).click();
      await card.getByText(result, { exact: true }).waitFor();
      await card.getByText("Ditahan setelah pemulihan", { exact: true }).waitFor();
    }
  });

  await prisma.user.update({ where: { id: staff[1 - winner].id }, data: { deactivatedAt: new Date() } });
  const forbidden = await other.request.get(syncUrl);
  assert.equal(forbidden.status(), 403);
  assert.equal(await forbidden.text(), "");
});
