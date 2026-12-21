import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import nextServer from "next/server";
import { addWeeks, format, nextMonday } from "date-fns";

function statusCode(status: string) {
  if (status === "pending") return "201";
  if (status === "deny" || status === "expire") return "202";
  return "200";
}

test("Midtrans checkout and callbacks isolate merchants, recover from outages, and confirm once", async (t) => {
  const databaseUrl = process.env.NEXCAL_TEST_DATABASE_URL;
  assert.ok(databaseUrl, "Provide NEXCAL_TEST_DATABASE_URL for a disposable, migrated database");
  process.env.DATABASE_URL = databaseUrl;
  process.env.DEFAULT_PAYMENT_GATEWAY = "MIDTRANS";
  process.env.MULTIWA_API_URL = "";
  const previousSigningSecret = process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
  const environmentSigningSecret = "environment-fixture";
  process.env.MIDTRANS_SIGNATURE_SECRET_KEY = environmentSigningSecret;
  t.after(() => {
    if (previousSigningSecret === undefined) delete process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
    else process.env.MIDTRANS_SIGNATURE_SECRET_KEY = previousSigningSecret;
  });
  const { prisma } = await import("../src/lib/prisma");
  const { POST } = await import("../src/app/api/payment/callback/route");
  const { GET: openCheckout } = await import("../src/app/booking/manage/[token]/pay/route");
  const { getBookingByToken } = await import("../src/actions/booking-manage");
  const { createBookingAction } = await import("../src/actions/booking");
  const servicePrice = 350_000;
  const amounts = [175_000, servicePrice];
  const fixtureIds: string[] = [];
  const members: string[] = [];
  const state = new Map<string, { amount: number; key: string; signingKey: string; status: string; isProd: boolean }>();
  const lookup = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected request in payment test");
  });
  t.after(async () => {
    try {
      await prisma.paymentRefund.deleteMany({ where: { receipt: { booking: { userId: { in: members } } } } });
      await prisma.paymentReceipt.deleteMany({ where: { booking: { userId: { in: members } } } });
      await prisma.booking.deleteMany({ where: { userId: { in: members } } });
      await prisma.user.deleteMany({ where: { id: { in: members } } });
      await prisma.organization.deleteMany({ where: { id: { in: fixtureIds } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const bookings: string[] = [];
  const day = format(nextMonday(addWeeks(new Date(), 1)), "yyyy-MM-dd");
  for (const [index, amount] of amounts.entries()) {
    const slug = "midtrans-test-" + randomUUID();
    const isProd = index === 1;
    const key = isProd ? "Mid-server-fixture" : "SB-Mid-server-fixture";
    const signatureSecret = index === 0 ? "fixture-signature-secret" : null;
    const org = await prisma.organization.create({
      data: {
        slug, name: "Webhook fixture", midtransServerKey: key, paymentHoldMinutes: 18 + index,
        midtransSignatureSecretKey: signatureSecret, midtransIsProd: isProd,
      },
    });
    fixtureIds.push(org.id);
    const user = await prisma.user.create({
      data: {
        name: "Fixture", email: slug + "@example.invalid", hashedPassword: "unused",
        organizationId: org.id,
        serviceTypes: { create: { name: "Session", duration: 30, price: servicePrice, dpPercentage: index === 0 ? 50 : 0, isVirtual: index === 1 } },
        schedules: { create: { dayOfWeek: 1, startTime: "09:00", endTime: "10:00" } },
      },
      include: { serviceTypes: true },
    });
    members.push(user.id);
    const paymentUrl = (isProd ? "https://app.midtrans.com" : "https://app.sandbox.midtrans.com") + "/snap/v4/redirection/fixture-" + index;
    lookup.mock.mockImplementationOnce(async (url, options) => {
      assert.equal(String(url), (isProd ? "https://app.midtrans.com" : "https://app.sandbox.midtrans.com") + "/snap/v1/transactions");
      assert.equal(new Headers(options?.headers).get("Authorization"), "Basic " + Buffer.from(key + ":").toString("base64"));
      const payload = JSON.parse(String(options?.body));
      const pending = await prisma.booking.findFirstOrThrow({ where: { userId: user.id } });
      assert.equal(pending.paymentGateway, "MIDTRANS");
      assert.equal(pending.paymentRefId, null);
      assert.ok(pending.paymentDueAt);
      assert.equal(payload.expiry.duration, 18 + index);
      assert.equal(payload.expiry.unit, "minutes");
      const opening = Date.parse(payload.expiry.start_time.replace(" ", "T").replace(" +0700", "+07:00"));
      assert.ok(Math.abs(opening + payload.expiry.duration * 60000 - +pending.paymentDueAt) < 1000);
      assert.deepEqual(payload.transaction_details, { order_id: "NEXCAL-" + pending.id, gross_amount: amount });
      assert.equal(String(options?.body).includes(pending.managementToken), false);
      return Response.json({ token: "snap-token-" + index, redirect_url: paymentUrl });
    });
    const form = new FormData();
    form.set("serviceTypeId", user.serviceTypes[0].id);
    form.set("date", day);
    form.set("startTime", "09:00");
    form.set("patientName", "Fixture");
    form.set("patientPhone", "080000000000");
    const checkout = await createBookingAction({ bookingId: null, success: false, summary: null, error: null }, form);
    assert.ok(checkout.bookingId, checkout.error ?? undefined);
    assert.equal(checkout.summary?.totalPrice, servicePrice);
    assert.equal(checkout.summary.paymentAmount, amount);
    assert.equal(checkout.summary.paymentUrl, checkout.summary.manageUrl + "/pay");
    const token = (await prisma.booking.findUniqueOrThrow({ where: { id: checkout.bookingId } })).managementToken;
    const redirect = await openCheckout(new Request(checkout.summary.paymentUrl), { params: Promise.resolve({ token }) });
    assert.equal(redirect.status, 303);
    assert.equal(redirect.headers.get("location"), paymentUrl);
    assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
    assert.match(redirect.headers.get("cache-control") ?? "", /no-store/);
    const portal = await getBookingByToken(token);
    assert.equal(portal?.status, "PENDING");
    assert.equal(portal.paymentUrl, `/booking/manage/${token}/pay`);
    assert.equal(portal.amountReceived, 0);
    bookings.push(checkout.bookingId);
    state.set("NEXCAL-" + checkout.bookingId, { amount, key, signingKey: signatureSecret ?? key, status: "settlement", isProd });
  }

  lookup.mock.mockImplementation(async (url, options) => {
    const endpoint = new URL(String(url));
    const orderId = endpoint.pathname.split("/")[2];
    const merchant = state.get(orderId);
    assert.ok(merchant);
    assert.equal(endpoint.hostname, merchant.isProd ? "api.midtrans.com" : "api.sandbox.midtrans.com");
    assert.equal(new Headers(options?.headers).get("Authorization"),
      "Basic " + Buffer.from(merchant.key + ":").toString("base64"));
    return Response.json({
      order_id: orderId, gross_amount: merchant.amount + ".00", currency: "IDR",
      payment_type: "bank_transfer", transaction_status: merchant.status,
      status_code: statusCode(merchant.status), settlement_time: "2026-12-01 00:15:00",
    });
  });

  async function notify(bookingId: string, signingKey?: string) {
    const orderId = "NEXCAL-" + bookingId;
    const merchant = state.get(orderId)!;
    const gross = merchant.amount + ".00";
    const code = statusCode(merchant.status);
    const signature = createHash("sha512").update(orderId + code + gross + (signingKey ?? merchant.signingKey)).digest("hex");
    return POST(new nextServer.NextRequest("http://localhost/api/payment/callback", {
      method: "POST", body: JSON.stringify({ order_id: orderId, gross_amount: gross, status_code: code, signature_key: signature }),
    }));
  }

  await t.test("callbacks accept only the signing key of the organization that owns the booking", async () => {
    const sandbox = state.get("NEXCAL-" + bookings[0])!;
    const legacy = state.get("NEXCAL-" + bookings[1])!;
    const callsBefore = lookup.mock.callCount();
    for (const [id, wrongKey] of [
      [bookings[0], sandbox.key],
      [bookings[0], legacy.signingKey],
      [bookings[0], environmentSigningSecret],
      [bookings[1], sandbox.signingKey],
      [bookings[1], environmentSigningSecret],
    ]) {
      assert.equal((await notify(id, wrongKey)).status, 403);
    }
    assert.equal(lookup.mock.callCount(), callsBefore);
    assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: { in: bookings } } }), 0);
    assert.equal(await prisma.booking.count({ where: { id: { in: bookings }, paymentStatus: "UNPAID", status: "PENDING" } }), 2);
    assert.equal(await prisma.bookingLifecycleJob.count({ where: { bookingId: { in: bookings }, kind: "received" } }), 2);
  });

  lookup.mock.mockImplementationOnce(async () => Response.error());
  assert.equal((await notify(bookings[0])).status, 503);
  const first = await prisma.booking.findUniqueOrThrow({ where: { id: bookings[0] } });
  assert.equal(first.paymentStatus, "UNPAID");
  assert.equal(first.status, "PENDING");
  assert.equal(await prisma.bookingLifecycleJob.count({ where: { bookingId: { in: bookings }, channel: "calendar" } }), 0);

  for (const id of bookings) {
    const responses = await Promise.all([notify(id), notify(id)]);
    assert.deepEqual(responses.map(r => r.status), [200, 200]);
  }
  for (const [index, id] of bookings.entries()) {
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id } });
    assert.equal(booking.status, index === 0 ? "CONFIRMED" : "PENDING");
    assert.equal(booking.confirmationRequested, index === 1);
    const calendarJob = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: { bookingId: id, channel: "calendar" } } });
    assert.deepEqual([calendarJob.kind, calendarJob.revision], [index === 0 ? "confirmed" : "prepare", 1]);
    const whatsAppJob = await prisma.bookingLifecycleJob.findUniqueOrThrow({ where: { bookingId_channel: { bookingId: id, channel: "whatsapp" } } });
    assert.equal(whatsAppJob.kind, index === 0 ? "confirmed" : "received");
    assert.equal(booking.paymentStatus, index === 0 ? "PARTIAL" : "PAID");
    const token = booking.managementToken;
    const closed = await openCheckout(new Request(`http://localhost/booking/manage/${token}/pay`), { params: Promise.resolve({ token }) });
    assert.equal(closed.status, 303);
    assert.equal(closed.headers.get("location"), `/booking/manage/${token}`);
    const portal = await getBookingByToken(token);
    assert.equal(portal?.amountReceived, amounts[index]);
    assert.equal(portal.paymentUrl, null);
    const receipts = await prisma.paymentReceipt.findMany({ where: { bookingId: id } });
    assert.deepEqual(receipts.map(r => [r.source, r.amount, r.receivedAt?.toISOString()]), [
      ["MIDTRANS", amounts[index], "2026-11-30T17:15:00.000Z"],
    ]);
  }
  const merchant = state.get("NEXCAL-" + bookings[0])!;
  for (const status of ["pending", "expire", "deny", "settlement"]) {
    merchant.status = status;
    assert.equal((await notify(bookings[0])).status, 200);
    const current = await prisma.booking.findUniqueOrThrow({ where: { id: bookings[0] } });
    assert.equal(current.status, "CONFIRMED");
    assert.equal(current.paymentStatus, ["pending", "expire"].includes(status) ? "PARTIAL" : "REVIEW");
  }
  assert.equal(await prisma.paymentReceipt.count({ where: { bookingId: bookings[0] } }), 1);
  state.get("NEXCAL-" + bookings[1])!.status = "deny";
  assert.equal((await notify(bookings[1])).status, 200);
  const disputed = await prisma.booking.findUniqueOrThrow({ where: { id: bookings[1] } });
  assert.deepEqual([disputed.status, disputed.paymentStatus, disputed.confirmationRequested], ["PENDING", "REVIEW", false]);

  await t.test("repeated verified refund and settlement notifications preserve one manual refund", async () => {
    const bookingId = bookings[0];
    const receipt = await prisma.paymentReceipt.findUniqueOrThrow({ where: { bookingId_source: { bookingId, source: "MIDTRANS" } } });
    const fixture = await prisma.paymentRefund.create({ data: {
      id: randomUUID(), receiptId: receipt.id, amount: 75000, reason: "Pengembalian terverifikasi oleh kasir simulasi",
      refundedAt: new Date("2026-12-02T03:00:00Z"), recordedById: members[0], recordedByName: "Fixture",
    } });
    for (const status of ["partial_refund", "refund", "settlement"]) {
      merchant.status = status;
      const replies = await Promise.all([notify(bookingId), notify(bookingId)]);
      assert.deepEqual(replies.map(reply => reply.status), [200, 200]);
      const current = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { receipts: { include: { refunds: true } } } });
      assert.equal(current.paymentStatus, "REVIEW");
      assert.deepEqual(current.receipts.map(row => [row.amount, row.refunds]), [[175000, [fixture]]]);
    }
  });
});
