import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addDays, addMinutes, format, setHours, startOfDay } from "date-fns";
import { chromium, type Page, type Route } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";

async function capture(page: Page, filename: string) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const directory = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, filename), fullPage: true, animations: "disabled", style: "nextjs-portal {display:none}" });
}

const queue = (view: Page) => view.getByRole("region", { name: "Antrean pasien" });
const row = (view: Page, name: string) => queue(view).getByRole("listitem").filter({ hasText: name });
const contact = (view: Page) => queue(view).getByRole("button", { name: "Telepon pasien", exact: true });
const alert = (view: Page) => view.getByRole("alert").filter({ hasText: /antrean|petugas|penanganan/i });
const action = (view: Page, name: string) => view.getByRole("button", { name, exact: true });

const waitlistPage = (url: URL) => url.pathname === "/admin/waitlist";

// Keep each server action in flight until every click and any intervening change have finished.
async function submitWaitlistActions<T>(pages: Page[], button: string, beforeSend?: () => Promise<T>) {
  const requests = pages.map(() => Promise.withResolvers<Route>());
  const gates = requests.map(({ resolve }) => (route: Route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) return route.continue();
    resolve(route);
  });
  await Promise.all(pages.map((view, i) => view.route(waitlistPage, gates[i])));
  const timeout = setTimeout(() => requests.forEach(r => r.reject(Error("Expected a server action for " + button))), 30_000);
  try {
    const [routes] = await Promise.all([
      Promise.all(requests.map(r => r.promise)),
      ...pages.map(view => action(view, button).click()),
    ]);
    const result = await beforeSend?.();
    await Promise.all(routes.map(route => route.continue()));
    return result;
  } finally {
    clearTimeout(timeout);
    await Promise.all(pages.map((view, i) => view.unroute(waitlistPage, gates[i])));
  }
}

// Let both users submit the same contact decision before either server action can update the list.
async function raceContact(pages: Page[]) {
  await submitWaitlistActions(pages, "Saya hubungi");
  await Promise.all(pages.map(view => contact(view).or(alert(view)).first().waitFor()));
  const results = await Promise.all(pages.map(view => contact(view).count()));
  assert.deepEqual([...results].sort(), [0, 1], "Only one receptionist can call the first patient");
  return results.indexOf(1);
}

async function confirmConsent(view: Page, patient: string) {
  await action(view, "Buat reservasi").click();
  const dialog = view.getByRole("dialog");
  await dialog.getByText(patient, { exact: true }).waitFor();
  assert.match((await dialog.innerText()).replace(/\s/g, ""), /Rp350\.000/);
  assert.equal(await action(view, "Simpan reservasi").isDisabled(), true);
  await dialog.getByRole("checkbox").check();
}

// Hold only the read response still. Writes must still reach the real server.
async function freezeQueue(view: Page) {
  const endpoint = "**/api/admin/waitlist*";
  const current = await view.request.get(new URL("/api/admin/waitlist?page=1", view.url()).href);
  assert.equal(current.status(), 200);
  await view.route(endpoint, route => route.fulfill({ response: current }));
}

// A second tab of the same account must ask the server again before opening the phone app.
async function releaseWithStaleTab(owner: Page) {
  const stale = await owner.context().newPage();
  try {
    await stale.goto(owner.url());
    await contact(stale).waitFor();
    await freezeQueue(stale);
    assert.doesNotMatch(await stale.content(), /812345678|href="tel:/);
    await action(owner, "Lepaskan").click();
    await row(owner, "Ayu Simulasi").getByRole("button", { name: "Saya hubungi" }).waitFor();

    // Stop even a regressed server from passing a dialable number to the browser.
    let responseText = "";
    await stale.route(waitlistPage, async route => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch();
      responseText = await response.text();
      if (/812345678|tel:/.test(responseText)) return route.abort();
      await route.fulfill({ response });
    });
    const navigation = await stale.context().newCDPSession(stale);
    await navigation.send("Page.enable");
    let dialled = false;
    navigation.on("Page.frameRequestedNavigation", ({ url }) => { if (url.startsWith("tel:")) dialled = true; });
    await contact(stale).click();
    await alert(stale).waitFor();
    await action(stale, "Saya hubungi").waitFor();
    assert.match(responseText, /antrean|penanganan/i);
    assert.doesNotMatch(responseText, /812345678|tel:/);
    assert.equal(dialled, false);
    assert.equal(await contact(stale).count(), 0);
  } finally { await stale.close(); }
}

test("two receptionists coordinate a single contact and hand off a cancelled slot safely",
  { timeout: 300_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Use a migrated disposable database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const clinic = await prisma.organization.create({ data: { name: "Klinik Simulasi Melati", slug: randomUUID() } });
  const members = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.waitlistEntry.deleteMany({ where: members });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const desks = await Promise.all(["Rani", "Dita"].map(name => prisma.user.create({ data: {
    ...members, role: "RECEPTIONIST", name, hashedPassword, email: randomUUID() + "@example.invalid",
  } })));
  const startTime = setHours(addDays(startOfDay(new Date()), 3), 9);
  const provider = await prisma.user.create({ data: {
    ...members, role: "STAFF", name: "Dr. Intan", email: randomUUID() + "@example.invalid", hashedPassword: "unused",
    schedules: { create: { dayOfWeek: startTime.getDay(), startTime: "09:00", endTime: "10:00" } },
    serviceTypes: { create: { name: "Konsultasi", price: 350000, dpPercentage: 50, duration: 30 } },
  }, include: { serviceTypes: true } });
  const serviceTypeId = provider.serviceTypes[0].id;
  const appointment = {
    userId: provider.id, serviceTypeId, date: toDatabaseDate(startTime), startTime, endTime: addMinutes(startTime, 30),
    totalPrice: 350000, status: "CONFIRMED" as const,
  };
  const original = await prisma.booking.create({ data: { ...appointment, patientName: "Pasien awal", patientPhone: "0000000000" } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: [],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_WEBHOOK_DELIVERY_DISABLED: "true", NEXCAL_LIFECYCLE_DELIVERY_DISABLED: "true", NEXCAL_REMINDER_DELIVERY_DISABLED: "true" },
  });
  t.after(async () => {
    if (!server.connected) return;
    const exited = once(server, "exit", { signal: AbortSignal.timeout(10_000) });
    server.disconnect();
    await exited;
  });
  const [{ url }] = await once(server, "message", { signal: AbortSignal.timeout(75_000) });
  const browser = await chromium.launch(process.env.NEXCAL_BROWSER_EXECUTABLE
    ? { executablePath: process.env.NEXCAL_BROWSER_EXECUTABLE } : { channel: "chrome" });
  t.after(() => browser.close());
  async function login(index: number) {
    const context = await browser.newContext({ timezoneId: "Asia/Jakarta", locale: "id-ID", reducedMotion: "reduce",
      viewport: index === 0 ? { width: 1440, height: 960 } : { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(desks[index].email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(/\/admin\//);
    // Let the authenticated bookings page finish streaming before navigating away.
    await page.getByRole("region", { name: "Daftar reservasi", exact: true }).waitFor();
    const { user } = await (await page.request.get(url + "/api/auth/session")).json();
    assert.deepEqual([user.email, user.role], [desks[index].email, "RECEPTIONIST"]);
    await page.goto(url + "/admin/waitlist");
    return page;
  }
  const page = await login(0);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  async function add(name: string, phone: string) {
    await button("Tambah pasien").click();
    await dialog.getByLabel("Nama pasien").fill(name);
    await dialog.getByLabel("Nomor telepon").fill(phone);
    await dialog.getByLabel("Praktisi dan layanan").selectOption(serviceTypeId);
    await dialog.getByLabel("Tanggal").fill(format(startTime, "yyyy-MM-dd"));
    await dialog.getByLabel("Jam yang penuh").selectOption("09:00");
    await button("Masukkan ke daftar").click();
    await page.getByText(name, { exact: true }).waitFor();
  }
  await add("Ayu Simulasi", "081234567801");
  await add("Bima Simulasi", "081234567802");
  await add("Citra Simulasi", "081234567803");
  assert.equal(await queue(page).getByText("Masih penuh", { exact: true }).count(), 3);
  assert.equal(await button("Buat reservasi").count(), 0);
  assert.equal(await contact(page).count(), 0);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId } }), 1);
  const phone = await login(1);
  assert.notEqual(page.context(), phone.context());
  const pages = [page, phone];
  const syncUrl = url + "/api/admin/waitlist?page=1";
  const guest = await browser.newContext();
  try { assert.equal((await guest.request.get(syncUrl)).status(), 403); }
  finally { await guest.close(); }
  await row(phone, "Ayu Simulasi").getByText("Masih penuh").waitFor();
  const cancelled = await prisma.booking.update({ where: { id: original.id }, data: { status: "CANCELLED" } });
  const cancelledAt = Date.now();
  await Promise.all(pages.map(async view => {
    await action(view, "Saya hubungi").waitFor({ timeout: 30_000 });
    t.diagnostic(`Slot terbuka otomatis pada lebar ${view.viewportSize()?.width} px dalam ${Date.now() - cancelledAt} ms`);
  }));
  const snapshot = await page.request.get(syncUrl);
  assert.equal(snapshot.status(), 200);
  assert.match(snapshot.headers()["cache-control"], /no-store/);
  assert.doesNotMatch(await snapshot.text(), /812345678|tel:/);
  // A network interruption cannot erase a draft, submit it or re-enable stale actions.
  await button("Tambah pasien").click();
  await dialog.getByLabel("Nama pasien").fill("Draf Uji");
  await dialog.getByLabel("Nomor telepon").fill("081234567804");
  await page.context().setOffline(true);
  await dialog.getByText(/Koneksi terputus/).waitFor({ timeout: 5000 });
  await capture(page, "waitlist-draft-offline.png");
  await page.context().setOffline(false);
  await dialog.getByText(/Koneksi terputus/).waitFor({ state: "hidden", timeout: 10000 });
  assert.equal(await dialog.getByLabel("Nama pasien").inputValue(), "Draf Uji");
  assert.equal(await dialog.getByLabel("Nomor telepon").inputValue(), "081234567804");
  await dialog.getByLabel("Praktisi dan layanan").selectOption(serviceTypeId);
  await prisma.serviceType.update({ where: { id: serviceTypeId }, data: { isActive: false } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await dialog.getByText(/Layanan tidak tersedia lagi/).waitFor({ timeout: 10000 });
  assert.equal(await dialog.getByLabel("Nama pasien").inputValue(), "Draf Uji");
  assert.ok(await button("Masukkan ke daftar").isDisabled());
  await prisma.serviceType.update({ where: { id: serviceTypeId }, data: { isActive: true } });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await dialog.getByText(/Layanan tidak tersedia lagi/).waitFor({ state: "hidden", timeout: 10000 });
  await dialog.getByRole("button", { name: "Batal" }).click();
  assert.equal(await prisma.waitlistEntry.count({ where: members }), 3);
  await page.route("**/api/admin/waitlist*", route => route.fulfill({ status: 503 }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText(/Gagal memperbarui antrean/).waitFor({ timeout: 5000 });
  assert.ok(await button("Saya hubungi").isDisabled());
  await button("Coba lagi").click();
  await page.getByText(/Gagal memperbarui antrean/).waitFor({ state: "hidden", timeout: 5000 });
  for (const view of pages) {
    await row(view, "Ayu Simulasi").getByRole("button", { name: "Saya hubungi" }).waitFor();
    assert.equal(await action(view, "Saya hubungi").count(), 1);
    assert.equal(await contact(view).count(), 0);
    assert.doesNotMatch(await queue(view).innerText(), /812345678/);
    assert.equal(await action(view, "Buat reservasi").count(), 0);
  }
  const winner = await raceContact(pages);
  const first = pages[winner];
  const other = pages[1 - winner];
  const head = () => prisma.waitlistEntry.findFirstOrThrow({ where: { ...members, patientName: "Ayu Simulasi" } });
  const currentEvent = async () => {
    const { lastEventId } = await head();
    assert.ok(lastEventId);
    return prisma.waitlistEvent.findUniqueOrThrow({ where: { id: lastEventId } });
  };
  const firstEvent = await currentEvent();
  assert.deepEqual([firstEvent.kind, firstEvent.actorId], ["CLAIMED", desks[winner].id]);
  assert.ok(firstEvent.expiresAt);
  const expiry = format(firstEvent.expiresAt, "HH:mm");
  const observer = row(other, "Ayu Simulasi");
  await alert(other).waitFor();
  await observer.getByText(new RegExp("Ditangani " + desks[winner].name)).waitFor();
  assert.ok((await observer.innerText()).includes("Batas waktu " + expiry));
  assert.doesNotMatch(await queue(other).innerText(), /812345678/);
  assert.doesNotMatch(await queue(first).innerHTML(), /812345678|href="tel:/);
  await row(first, "Ayu Simulasi").getByRole("button", { name: "Telepon pasien" }).waitFor();
  assert.equal(await action(other, "Buat reservasi").count(), 0);
  assert.equal(await action(other, "Keluarkan Ayu Simulasi").count(), 0);
  await capture(page, "waitlist-desktop.png");
  await capture(phone, "waitlist-hp.png");
  await action(first, "Menunggu jawaban").click();
  await action(first, "Menunggu jawaban").waitFor({ state: "hidden" });
  await row(first, "Ayu Simulasi").getByText(/Menunggu jawaban/).waitFor();
  await observer.getByText("Menunggu jawaban", { exact: true }).waitFor({ timeout: 30_000 });
  await confirmConsent(first, "Ayu Simulasi");
  const waiting = await currentEvent();
  assert.notEqual(waiting.id, firstEvent.id);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId, status: "CONFIRMED" } }), 0);

  // Submit before a poll can disable the button. Deliver the old revision only after takeover.
  const takeover = await submitWaitlistActions([first], "Simpan reservasi", async () => {
    await prisma.waitlistEvent.update({ where: { id: waiting.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await other.evaluate(() => window.dispatchEvent(new Event("focus")));
    await action(other, "Ambil alih").click();
    await contact(other).waitFor();
    const event = await currentEvent();
    assert.deepEqual([event.kind, event.actorId], ["TAKEN_OVER", desks[1 - winner].id]);
    assert.doesNotMatch(await queue(other).innerHTML(), /812345678|href="tel:/);
    return event;
  });
  await first.getByRole("alert").filter({ hasText: "Penanganan antrean sudah berubah." }).waitFor();
  await first.getByRole("dialog").waitFor({ state: "hidden" });
  assert.deepEqual(await currentEvent(), takeover);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId } }), 1);
  assert.equal(await prisma.waitlistEntry.count({ where: members }), 3);
  await row(first, "Ayu Simulasi").getByText(new RegExp("Ditangani " + desks[1 - winner].name)).waitFor();
  assert.equal(await contact(first).count(), 0);
  assert.doesNotMatch(await queue(first).innerText(), /812345678/);
  await capture(page, "waitlist-transfer-desktop.png");
  await capture(phone, "waitlist-transfer-hp.png");

  await releaseWithStaleTab(other);
  await row(other, "Ayu Simulasi").getByRole("button", { name: "Saya hubungi" }).click();
  await action(other, "Pasien menolak").click();
  await other.getByRole("dialog", { name: "Konfirmasi penolakan" }).getByRole("button", { name: "Catat penolakan" }).click();
  await row(other, "Bima Simulasi").getByRole("button", { name: "Saya hubungi" }).click();
  await contact(other).waitFor();
  await row(other, "Bima Simulasi").getByRole("button", { name: "Telepon pasien" }).waitFor();
  assert.doesNotMatch(await queue(other).innerHTML(), /812345678|href="tel:/);
  await confirmConsent(other, "Bima Simulasi");
  // A regular booking takes priority even if the consent box is already checked.
  const publicVisit = await prisma.booking.create({ data: { ...appointment,
    patientName: "Pasien lain", patientPhone: "0000000001" } });
  const review = other.getByRole("dialog", { name: "Buat reservasi" });
  await review.getByText(/Jadwal atau penanganan berubah/).waitFor({ timeout: 30_000 });
  assert.equal(await review.getByRole("checkbox").isChecked(), false);
  assert.equal(await other.getByText(/Anda menangani pasien ini/).count(), 0);
  assert.equal(await action(other, "Simpan reservasi").isDisabled(), true);
  assert.equal(await contact(other).count(), 0);
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: publicVisit.id } }), publicVisit);
  assert.equal(await prisma.waitlistEntry.count({ where: members }), 2);
  assert.equal(await prisma.paymentReceipt.count({ where: { booking: { serviceTypeId } } }), 0);
  await capture(other, "waitlist-sync-conflict.png");
  await prisma.booking.update({ where: { id: publicVisit.id }, data: { status: "CANCELLED" } });
  await other.evaluate(() => window.dispatchEvent(new Event("focus")));
  await contact(other).waitFor();
  assert.equal(await action(other, "Simpan reservasi").isDisabled(), true);
  await review.getByRole("button", { name: "Batal" }).click();
  await confirmConsent(other, "Bima Simulasi");
  await action(other, "Simpan reservasi").click();
  await other.getByText("Reservasi sudah dibuat.", { exact: true }).waitFor();
  await row(other, "Citra Simulasi").getByText("Masih penuh", { exact: true }).waitFor();
  assert.equal(await queue(other).getByRole("listitem").count(), 1);
  assert.equal(await contact(other).count(), 0);
  const booked = await prisma.booking.findMany({ where: { serviceTypeId, status: "CONFIRMED" }, include: { receipts: true } });
  assert.equal(booked.length, 1);
  assert.ok(booked[0].deskAgreedAt);
  assert.deepEqual([booked[0].patientName, booked[0].startTime, booked[0].deskCreatedById, booked[0].paymentStatus, booked[0].receipts],
    ["Bima Simulasi", startTime, desks[1 - winner].id, "UNPAID", []]);
  assert.deepEqual(await prisma.booking.findUnique({ where: { id: original.id } }), cancelled);
  await action(other, "Keluarkan Citra Simulasi").click();
  await action(other, "Keluarkan dari daftar").click();
  await other.getByText("Belum ada pasien yang menunggu.", { exact: true }).waitFor();
  assert.equal(await prisma.waitlistEntry.count({ where: members }), 0);
  assert.equal(await prisma.booking.count({ where: { serviceTypeId } }), 3);
  const audit = await prisma.waitlistEvent.findMany({ where: members, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  assert.deepEqual(audit.map(event => event.kind),
    ["CLAIMED", "WAITING", "TAKEN_OVER", "RELEASED", "CLAIMED", "DECLINED", "CLAIMED", "BOOKED", "REMOVED"]);
  await first.getByText("Belum ada pasien yang menunggu.", { exact: true }).waitFor({ timeout: 30_000 });
  for (const view of pages) {
    const history = await view.getByRole("region", { name: "Aktivitas terbaru" }).innerText();
    assert.match(history, /Pasien menolak/);
    assert.match(history, /Reservasi dibuat/);
    assert.doesNotMatch(history, /Ayu|Bima|Citra|812345678/);
  }
  await capture(page, "waitlist-history-desktop.png");
  await capture(phone, "waitlist-history-hp.png");
  // Membership must be rechecked on every sync even with a valid login cookie.
  await prisma.user.update({ where: { id: desks[1].id }, data: { deactivatedAt: new Date() } });
  const forbidden = await phone.request.get(syncUrl);
  assert.equal(forbidden.status(), 403);
  assert.equal(await forbidden.text(), "");
});
