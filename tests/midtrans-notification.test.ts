import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { MidtransProvider, parseMidtransNotification } from "../src/lib/payment/midtrans";
import { getPaymentProvider, isPaymentEnabled } from "../src/lib/payment/core";

const originalKey = process.env.MIDTRANS_SERVER_KEY;
const originalClient = process.env.MIDTRANS_CLIENT_KEY;
const originalSigningKey = process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
const originalMode = process.env.MIDTRANS_IS_PRODUCTION;
before(() => {
  process.env.MIDTRANS_SERVER_KEY = "SB-Mid-server-unit-test";
  delete process.env.MIDTRANS_CLIENT_KEY;
  delete process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
  process.env.MIDTRANS_IS_PRODUCTION = "false";
});
after(() => {
  if (originalClient === undefined) delete process.env.MIDTRANS_CLIENT_KEY;
  else process.env.MIDTRANS_CLIENT_KEY = originalClient;
  if (originalKey === undefined) delete process.env.MIDTRANS_SERVER_KEY;
  else process.env.MIDTRANS_SERVER_KEY = originalKey;
  if (originalSigningKey === undefined) delete process.env.MIDTRANS_SIGNATURE_SECRET_KEY;
  else process.env.MIDTRANS_SIGNATURE_SECRET_KEY = originalSigningKey;
  if (originalMode === undefined) delete process.env.MIDTRANS_IS_PRODUCTION;
  else process.env.MIDTRANS_IS_PRODUCTION = originalMode;
});

const notification = {
  order_id: "NEXCAL-booking1",
  status_code: "200",
  gross_amount: "75000.00",
  signature_key: "68a2cfa90820718329f4ff6332fd618b2edb8114c92c2cfbb7c39a81d74a7bef0897b1ad1377941000a69fad7d863bfea9f5e0ac4d4e7118b317e3741c50d8b0",
};

const settled = {
  order_id: notification.order_id,
  status_code: "200",
  gross_amount: "75000.00",
  currency: "IDR",
  transaction_status: "settlement",
  payment_type: "bank_transfer",
  settlement_time: "2026-10-04 00:15:00",
};

test("mixed environment keys disable all Midtrans requests", async (t) => {
  const previousServer = process.env.MIDTRANS_SERVER_KEY;
  t.after(() => {
    process.env.MIDTRANS_SERVER_KEY = previousServer;
    delete process.env.MIDTRANS_CLIENT_KEY;
    process.env.MIDTRANS_IS_PRODUCTION = "false";
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.error());
  const provider = new MidtransProvider();
  for (const [server, client, mode] of [
    ["Mid-server-fixture", "", undefined],
    ["SB-Mid-server-fixture", "Mid-client-fixture", "false"],
    ["Mid-server-fixture", "SB-Mid-client-fixture", "true"],
    ["SB-Mid-server-fixture", "", "invalid"],
  ]) {
    process.env.MIDTRANS_SERVER_KEY = server;
    process.env.MIDTRANS_CLIENT_KEY = client;
    if (mode === undefined) delete process.env.MIDTRANS_IS_PRODUCTION;
    else process.env.MIDTRANS_IS_PRODUCTION = mode;
    assert.equal(await isPaymentEnabled(), false);
    const checkout = await provider.createTransaction({
      bookingId: "booking1", amount: 75000, customerName: "Fixture",
      customerPhone: "0000000000", serviceName: "Session",
    });
    assert.equal(checkout.success, false);
    assert.deepEqual(await provider.verifyNotification(notification, "booking1", 75000), { status: "UNAVAILABLE" });
    assert.deepEqual(await provider.checkStatus("booking1", 75000), { status: "UNAVAILABLE" });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("a gateway name alone cannot enable checkout", async () => {
  const defaultGateway = process.env.DEFAULT_PAYMENT_GATEWAY;
  try {
    process.env.DEFAULT_PAYMENT_GATEWAY = "MIDTRANS";
    delete process.env.MIDTRANS_SERVER_KEY;
    assert.equal(await isPaymentEnabled(), false);
  } finally {
    process.env.MIDTRANS_SERVER_KEY = "SB-Mid-server-unit-test";
    if (defaultGateway === undefined) delete process.env.DEFAULT_PAYMENT_GATEWAY;
    else process.env.DEFAULT_PAYMENT_GATEWAY = defaultGateway;
  }
});

test("checkout returns the Snap token and sends a passive finish URL", async (t) => {
  const checkout = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.transaction_details.order_id, notification.order_id);
    const finish = new URL(payload.callbacks.finish);
    assert.equal(finish.pathname, "/booking/payment-status");
    assert.equal(finish.search, "");
    return Response.json({ token: "fixture-snap-token", redirect_url: "https://example.invalid/snap" });
  });
  const result = await getPaymentProvider(undefined, "MIDTRANS").createTransaction({
    bookingId: "booking1", amount: 75000, customerName: "Fixture",
    customerPhone: "0000000000", serviceName: "Session",
  });
  assert.equal(result.paymentRefId, "fixture-snap-token");
  assert.equal(checkout.mock.callCount(), 1);
});

test("legacy merchants can verify notifications with their Server Key", async (t) => {
  const lookup = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://api.sandbox.midtrans.com/v2/NEXCAL-booking1/status");
    assert.equal(new Headers(options.headers).get("Authorization"),
      "Basic " + Buffer.from("SB-Mid-server-unit-test:").toString("base64"));
    assert.equal(options.cache, "no-store");
    return Response.json(settled);
  });
  const provider = new MidtransProvider();
  assert.deepEqual(await provider.verifyNotification(notification, "booking1", 75000), {
    status: "PAID", amount: 75000, receivedAt: new Date("2026-10-03T17:15:00Z"),
  });
  assert.equal(lookup.mock.callCount(), 1);
});

test("an owner lookup verifies the exact booking and charge with Get Status before a notification arrives", async (t) => {
  const expectedOrder = "NEXCAL-booking1";
  const bankTransfer = { ...settled, order_id: expectedOrder, gross_amount: "175000.00" };
  let gateway = bankTransfer;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://api.sandbox.midtrans.com/v2/NEXCAL-booking1/status");
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(new Headers(options.headers).get("Authorization"),
      "Basic " + Buffer.from("SB-Mid-server-unit-test:").toString("base64"));
    assert.equal(options.cache, "no-store");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(gateway);
  });
  const provider = new MidtransProvider();
  const check = () => provider.checkStatus("booking1", 175000);
  assert.deepEqual(await check(), { status: "PAID", amount: 175000, receivedAt: new Date("2026-10-03T17:15:00Z") });
  for (const mismatch of [
    { order_id: "NEXCAL-another" }, { currency: "USD" }, { gross_amount: "350000.00" },
    { payment_type: "dana" },
  ]) {
    gateway = { ...bankTransfer, ...mismatch };
    assert.deepEqual(await check(), { status: "UNAVAILABLE" });
  }
  gateway = { ...bankTransfer, transaction_status: "pending" };
  assert.deepEqual(await check(), { status: "PENDING" });
});

test("a Snap order without a gateway status is distinguishable from a temporary outage", async (t) => {
  const lookup = t.mock.method(globalThis, "fetch", async () => Response.error());
  const provider = new MidtransProvider();
  const missing = { status_code: "404", status_message: "The requested resource is not found" };
  for (const status of [404, 200]) {
    lookup.mock.mockImplementationOnce(async () => Response.json(missing, { status }));
    assert.deepEqual(await provider.checkStatus("booking1", 75000), { status: "NOT_FOUND" });
  }
  lookup.mock.mockImplementationOnce(async () => Response.json(missing, { status: 503 }));
  assert.deepEqual(await provider.checkStatus("booking1", 75000), { status: "UNAVAILABLE" });
  lookup.mock.mockImplementationOnce(async () => new Response("invalid JSON"));
  assert.deepEqual(await provider.checkStatus("booking1", 75000), { status: "UNAVAILABLE" });
  lookup.mock.mockImplementationOnce(async () => { throw new DOMException("request timed out", "TimeoutError"); });
  assert.deepEqual(await provider.checkStatus("booking1", 75000), { status: "UNAVAILABLE" });
  lookup.mock.mockImplementationOnce(async () => Response.json(missing, { status: 404 }));
  assert.deepEqual(await provider.verifyNotification(notification, "booking1", 75000), { status: "UNAVAILABLE" });
});

test("an owner can check a DANA transaction from the merchant dashboard only for its exact booking and amount", async (t) => {
  const transactionId = "ATEST20261203DANA-001";
  const transfer = { ...settled, payment_type: "dana", transaction_id: transactionId, gross_amount: "175000.00" };
  let gateway = transfer;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, `https://api.sandbox.midtrans.com/v2/${transactionId}/status`);
    assert.equal(new Headers(options.headers).get("transaction-source"), "SNAP_API");
    return Response.json(gateway);
  });
  const provider = new MidtransProvider();
  const check = () => provider.checkStatus("booking1", 175000, transactionId);
  assert.deepEqual(await check(), { status: "PAID", amount: 175000, receivedAt: new Date("2026-10-03T17:15:00Z") });
  for (const mismatch of [
    { order_id: "NEXCAL-other" }, { transaction_id: "OTHER-REFERENCE" }, { payment_type: "bank_transfer" },
    { currency: "USD" }, { gross_amount: "350000.00" },
  ]) {
    gateway = { ...transfer, ...mismatch };
    assert.deepEqual(await check(), { status: "UNAVAILABLE" });
  }
});

test("an invalid DANA transaction reference is rejected before contacting Midtrans", async (t) => {
  const request = t.mock.method(globalThis, "fetch", async () => Response.error());
  const provider = new MidtransProvider();
  for (const id of ["", "not an id", "ABC/123", "A".repeat(129)]) {
    assert.deepEqual(await provider.checkStatus("booking1", 175000, id), { status: "REJECTED" });
  }
  assert.equal(request.mock.callCount(), 0);
});

test("a separate Signature Secret Key verifies the webhook and the Server Key authenticates Get Status", async (t) => {
  process.env.MIDTRANS_SIGNATURE_SECRET_KEY = "unit-test-signing-secret";
  t.after(() => { delete process.env.MIDTRANS_SIGNATURE_SECRET_KEY; });
  const lookup = t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    assert.equal(new Headers(options.headers).get("Authorization"),
      "Basic " + Buffer.from("SB-Mid-server-unit-test:").toString("base64"));
    return Response.json(settled);
  });
  const result = await new MidtransProvider().verifyNotification({
    ...notification,
    signature_key: "a21993808c620c56d132a862daaa875b9312bedabc617f7860b17ccc97c1e448f9f93a99ffd4a8b3baa2ec0211859274c56e74aa1b23e9a0646d9a13ad4fd024",
  }, "booking1", 75000);
  assert.equal(result.status, "PAID");
  assert.equal(lookup.mock.callCount(), 1);
});

test("configuring a Signature Secret Key prevents using the Server Key to sign a notification", async (t) => {
  process.env.MIDTRANS_SIGNATURE_SECRET_KEY = "unit-test-signing-secret";
  t.after(() => { delete process.env.MIDTRANS_SIGNATURE_SECRET_KEY; });
  const lookup = t.mock.method(globalThis, "fetch", async () => Response.json(settled));
  assert.deepEqual(await new MidtransProvider().verifyNotification(notification, "booking1", 75000), { status: "REJECTED" });
  assert.equal(lookup.mock.callCount(), 0);
});

test("requires a valid signed envelope and the booked charge", async (t) => {
  const lookup = t.mock.method(globalThis, "fetch", async () => Response.json(settled));
  const provider = new MidtransProvider();
  assert.equal(parseMidtransNotification({ order_id: null }), null);
  assert.deepEqual(await provider.verifyNotification({
    ...notification, signature_key: "0".repeat(128),
  }, "booking1", 75000), { status: "REJECTED" });
  assert.deepEqual(await provider.verifyNotification(notification, "booking2", 75000), { status: "REJECTED" });
  assert.deepEqual(await provider.verifyNotification(notification, "booking1", 1), { status: "REJECTED" });
  assert.equal(lookup.mock.callCount(), 0);
});

test("distinguishes confirmed receipts, transitions, and unavailable verification", async (t) => {
  const provider = new MidtransProvider();
  const lookup = t.mock.method(globalThis, "fetch", async () => Response.error());
  const verify = () => provider.verifyNotification(notification, "booking1", 75000);
  for (const [fields, expected] of [
    [{ order_id: "NEXCAL-other" }, "UNAVAILABLE"],
    [{ currency: "USD" }, "UNAVAILABLE"],
    [{ gross_amount: "75000.10" }, "UNAVAILABLE"],
    [{ transaction_status: "capture", fraud_status: "challenge" }, "PENDING"],
    [{ transaction_status: "capture" }, "UNAVAILABLE"],
    [{ transaction_status: "settlement", status_code: "201" }, "UNAVAILABLE"],
    [{ transaction_status: "pending" }, "PENDING"],
    [{ transaction_status: "deny", status_code: "500" }, "UNAVAILABLE"],
    [{ transaction_status: "deny" }, "DENIED_OR_CANCELLED"],
    [{ transaction_status: "cancel" }, "DENIED_OR_CANCELLED"],
    [{ transaction_status: "expire" }, "EXPIRED"],
    [{ transaction_status: "partial_refund" }, "REFUND_NOTICE"],
    [{ transaction_status: "refund" }, "REFUND_NOTICE"],
    [{ transaction_status: "reversal" }, "REVIEW"],
    [{ transaction_status: "chargeback" }, "REVIEW"],
    [{ transaction_status: "unrecognized" }, "IGNORED"],
  ] as const) {
    lookup.mock.mockImplementationOnce(async () => Response.json({ ...settled, ...fields }));
    assert.equal((await verify()).status, expected);
  }
  assert.equal((await verify()).status, "UNAVAILABLE");
  lookup.mock.mockImplementationOnce(async () => { throw new Error("network unavailable"); });
  assert.equal((await verify()).status, "UNAVAILABLE");
  lookup.mock.mockImplementationOnce(async () => Response.json({
    ...settled, transaction_status: "capture", fraud_status: "accept",
    transaction_time: "2020-01-01 00:00:00",
  }));
  const captured = await verify();
  assert.equal(captured.status, "PAID");
  assert.equal(captured.receivedAt, null);
});

test("DANA status uses the notification transaction ID and verifies the returned booking and charge", async (t) => {
  const transactionId = "ATEST20261202DANA001";
  const event = parseMidtransNotification({ ...notification, payment_type: "dana", transaction_id: transactionId });
  assert.ok(event);
  const status = { ...settled, transaction_id: transactionId, payment_type: "dana" };
  let response = status;
  const lookup = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, `https://api.sandbox.midtrans.com/v2/${transactionId}/status`);
    assert.equal(new Headers(options.headers).get("transaction-source"), "SNAP_API");
    return Response.json(response);
  });
  const provider = new MidtransProvider();
  assert.equal((await provider.verifyNotification(event, "booking1", 75000)).status, "PAID");
  for (const mismatch of [
    { order_id: "NEXCAL-other" }, { transaction_id: "another-id" },
    { gross_amount: "175000.00" }, { currency: "USD" }, { payment_type: "bank_transfer" },
  ]) {
    response = { ...status, ...mismatch };
    assert.equal((await provider.verifyNotification(event, "booking1", 75000)).status, "UNAVAILABLE");
  }
  assert.equal(parseMidtransNotification({ ...notification, payment_type: "dana" }), null);
  assert.equal(parseMidtransNotification({ ...notification, payment_type: "dana", transaction_id: ".." }), null);
  assert.equal(lookup.mock.callCount(), 6);
});

test("standard Snap looks up the whole order when a single attempt's ID is supplied", async (t) => {
  const transactionId = "00000000-0000-4000-8000-000000000001";
  const event = parseMidtransNotification({ ...notification, transaction_id: transactionId, payment_type: "bank_transfer" });
  assert.ok(event);
  const lookup = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://api.sandbox.midtrans.com/v2/NEXCAL-booking1/status");
    assert.equal(new Headers(options.headers).has("transaction-source"), false);
    return Response.json({ ...settled, transaction_id: "current-attempt" });
  });
  const provider = new MidtransProvider();
  assert.equal((await provider.verifyNotification(event, "booking1", 75000)).status, "PAID");
  lookup.mock.mockImplementationOnce(async () => Response.json({ ...settled, payment_type: "dana", transaction_id: transactionId }));
  assert.equal((await provider.verifyNotification(event, "booking1", 75000)).status, "UNAVAILABLE");
});
