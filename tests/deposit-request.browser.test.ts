import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { hash } from "bcryptjs";
import { addMinutes, setHours, startOfDay } from "date-fns";
import { chromium, type Page, type Route } from "playwright-core";
import { toDatabaseDate } from "../src/lib/booking-date";
import { ignoreDevReloads } from "./fixtures/dev-reloads";

const detail = (page: Page) => page.getByRole("dialog", { name: "Detail reservasi" });
const mark = (page: Page) => detail(page).getByRole("button", { name: "Tandai untuk pemilik", exact: true });

// Neither server action can refresh a tab before the other receptionist has submitted.
async function markTogether(pages: Page[], bookingId: string) {
  const bookings = (url: URL) => url.pathname === "/admin/bookings";
  const requests = pages.map(() => Promise.withResolvers<Route>());
  const gates = requests.map(({ resolve }) => (route: Route) => {
    const request = route.request();
    // The reschedule form may request available times on this same URL.
    const body = request.postData() ?? "";
    if (request.method() !== "POST" || !request.headers()["next-action"] ||
        !body.includes(bookingId) || !body.includes('"dpAmount":175000') || !body.includes('"scheduleRevision":0')) {
      return route.continue();
    }
    resolve(route);
  });
  await Promise.all(pages.map((page, i) => page.route(bookings, gates[i])));
  const timeout = setTimeout(() => requests.forEach(r => r.reject(Error("Both review requests must arrive"))), 30_000);
  try {
    const [routes] = await Promise.all([
      Promise.all(requests.map(r => r.promise)),
      ...pages.map(page => mark(page).click()),
    ]);
    await Promise.all(routes.map(route => route.continue()));
  } finally {
    clearTimeout(timeout);
    await Promise.all(pages.map((page, i) => page.unroute(bookings, gates[i])));
  }
}

test("two receptionists raise one owner task and a verified deposit clears it once despite webhook retries",
  { timeout: 240_000 }, async t => {
  assert.ok(process.env.NEXCAL_TEST_DATABASE_URL, "Provide a disposable, migrated PostgreSQL database");
  process.env.DATABASE_URL = process.env.NEXCAL_TEST_DATABASE_URL;
  process.env.TZ = "Asia/Jakarta";
  const { prisma } = await import("../src/lib/prisma");
  const signingKey = randomUUID();
  const clinic = await prisma.organization.create({ data: {
    slug: randomUUID(), name: "Klinik Simulasi Melati",
    midtransServerKey: "SB-Mid-server-upgrade-fixture", midtransSignatureSecretKey: signingKey,
  } });
  const members = { organizationId: clinic.id };
  t.after(async () => {
    try {
      await prisma.paymentReceipt.deleteMany({ where: { booking: { user: members } } });
      await prisma.booking.deleteMany({ where: { user: members } });
      await prisma.user.deleteMany({ where: members });
      await prisma.organization.delete({ where: { id: clinic.id } });
    } finally { await prisma.$disconnect(); }
  });
  const password = randomUUID();
  const hashedPassword = await hash(password, 4);
  const member = (role: "OWNER" | "RECEPTIONIST" | "STAFF", name: string) => prisma.user.create({ data: {
    ...members, role, name, email: randomUUID() + "@example.invalid", hashedPassword,
  } });
  const owner = await member("OWNER", "Sari Pemilik");
  const desks = await Promise.all(["Dewi Putri", "Rani Melati"].map(name => member("RECEPTIONIST", name)));
  const doctor = await member("STAFF", "dr. Intan");
  const service = await prisma.serviceType.create({ data: {
    userId: doctor.id, name: "Konsultasi", price: 350000, dpPercentage: 50, duration: 30,
  } });
  const startTime = setHours(startOfDay(new Date()), 14);
  const booking = await prisma.booking.create({ data: {
    userId: doctor.id, serviceTypeId: service.id, patientName: "Reza Simulasi", patientPhone: "0000000000",
    startTime, endTime: addMinutes(startTime, 30), date: toDatabaseDate(startTime),
    paymentGateway: "MIDTRANS", totalPrice: 350000, dpAmount: 175000, paymentDueAt: addMinutes(new Date(), 30),
    paymentRefId: "existing-checkout", paymentUrl: "https://app.sandbox.midtrans.com/snap/v4/redirection/existing-checkout",
  } });
  const where = { bookingId: booking.id };
  const receipts = () => prisma.paymentReceipt.findMany({ where, select: { id: true, amount: true, source: true } });
  const server = fork(join(__dirname, "fixtures", "booking-browser-server.mjs"), [], {
    execArgv: ["--require", join(__dirname, "fixtures", "upgrade-midtrans.cjs")],
    env: { ...process.env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", AUTH_SECRET: randomUUID(),
      NEXCAL_TEST_MIDTRANS_BOOKING: booking.id, NEXCAL_MIDTRANS_RECONCILIATION_DISABLED: "true",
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
  const evidence = process.env.NEXCAL_BROWSER_SCREENSHOT_DIR;
  if (evidence) await mkdir(evidence, { recursive: true });
  async function capture(page: Page, name: string) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (evidence) await page.screenshot({ path: join(evidence, "deposit-request-" + name + ".png"),
      animations: "disabled", style: "nextjs-portal {display:none}" });
  }
  async function login(user: typeof owner, phone = false) {
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: phone, hasTouch: phone, locale: "id-ID", timezoneId: "Asia/Jakarta", reducedMotion: "reduce" });
    await ignoreDevReloads(page);
    await page.goto(url + "/login");
    await page.getByLabel("Email", { exact: true }).fill(user.email);
    await page.getByLabel("Kata sandi", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Masuk", exact: true }).click();
    await page.waitForURL(user.role === "RECEPTIONIST" ? "**/admin/bookings" : "**/admin/dashboard");
    return page;
  }
  const pages = [await login(desks[0]), await login(desks[1], true)];
  assert.notEqual(pages[0].context(), pages[1].context());
  const visit = "/admin/bookings?visit=" + booking.id;
  for (const page of pages) {
    await page.goto(url + visit);
    await detail(page).getByRole("heading", { name: booking.patientName }).waitFor();
    assert.equal(await detail(page).getByRole("button", { name: /Cek status Midtrans|Lunasi|Catat pelunasan/ }).count(), 0);
    await mark(page).scrollIntoViewIfNeeded();
  }
  await capture(pages[1], "mark-phone");
  const dashboard = await login(owner);
  await dashboard.goto(url + "/admin/today");
  const task = dashboard.getByRole("link", { name: /Permintaan cek DP/ });
  const anyDepositTask = dashboard.getByRole("link", { name: /Permintaan cek DP|Periksa status DP/ });
  await dashboard.getByRole("heading", { name: "Tindak lanjut" }).waitFor();
  assert.equal(await task.count(), 0);

  await markTogether(pages, booking.id);
  for (const page of pages) {
    await detail(page).getByText(/Menunggu pemilik/).waitFor();
    assert.equal(await mark(page).count(), 0);
  }
  await capture(pages[1], "waiting-phone");
  assert.equal(await prisma.depositReviewRequest.count({ where }), 1);
  const request = await prisma.depositReviewRequest.findFirstOrThrow({ where });
  const requester = desks.find(d => d.id === request.requestedById);
  assert.ok(requester);
  assert.deepEqual(await receipts(), []);
  const pending = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
  assert.deepEqual([pending.status, pending.paymentStatus], ["PENDING", "UNPAID"]);

  // The owner sees the request on the already open page, even without reloading it.
  await task.waitFor({ timeout: 35_000 });
  assert.equal(await anyDepositTask.count(), 1);
  assert.equal(await task.getAttribute("href"), visit);
  assert.ok((await task.innerText()).includes(booking.patientName));
  await capture(dashboard, "owner");
  await dashboard.getByRole("button", { name: "Serah terima", exact: true }).click();
  const handoff = dashboard.getByRole("dialog", { name: "Serah terima" });
  await handoff.waitFor();
  assert.equal(await handoff.getByRole("link", { name: /Permintaan cek DP|Periksa status DP/ }).count(), 1);
  await handoff.getByRole("button", { name: "Tutup", exact: true }).click();
  await task.click();
  await detail(dashboard).getByRole("heading", { name: booking.patientName }).waitFor();
  await detail(dashboard).getByRole("button", { name: "Cek status Midtrans", exact: true }).waitFor();
  await detail(dashboard).getByText(requester.name, { exact: false }).waitFor();
  assert.equal(await mark(dashboard).count(), 0);
  await capture(dashboard, "owner-detail");
  await dashboard.goto(url + "/admin/today");
  await task.waitFor();
  assert.deepEqual(await receipts(), []);

  const order = "NEXCAL-" + booking.id;
  const signature = createHash("sha512").update(order + "200175000.00" + signingKey).digest("hex");
  async function notify() {
    const reply = await fetch(url + "/api/payment/callback", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ order_id: order, status_code: "200", gross_amount: "175000.00",
        transaction_status: "settlement", signature_key: signature }) });
    assert.equal(reply.status, 200, await reply.text());
  }
  await notify();
  const paid = await receipts();
  assert.deepEqual(paid.map(r => [r.source, r.amount]), [["MIDTRANS", 175000]]);
  await dashboard.getByText("Tidak ada tindak lanjut untuk hari ini.", { exact: true }).waitFor({ timeout: 35_000 });
  assert.equal(await anyDepositTask.count(), 0);
  await capture(dashboard, "cleared");
  for (const page of pages) {
    await detail(page).getByText(/Pemeriksaan selesai/).waitFor({ timeout: 35_000 });
    assert.equal(await mark(page).count(), 0);
  }
  await capture(pages[1], "received-phone");
  await Promise.all([notify(), notify()]);
  await dashboard.reload();
  await dashboard.getByText("Tidak ada tindak lanjut untuk hari ini.", { exact: true }).waitFor();
  assert.equal(await anyDepositTask.count(), 0);
  assert.deepEqual(await receipts(), paid);
  assert.equal(await prisma.depositReviewRequest.count({ where }), 1);
  const history = await prisma.depositReviewRequest.findFirstOrThrow({ where });
  assert.deepEqual(history, request);
  const confirmed = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
  assert.deepEqual([confirmed.status, confirmed.paymentStatus, confirmed.startTime], ["CONFIRMED", "PARTIAL", startTime]);
  assert.equal(await prisma.booking.count({ where: { user: members } }), 1);
  t.diagnostic("Two simultaneous requests, one owner task, one Rp175000 receipt, two webhook replays, no outstanding task.");
});
