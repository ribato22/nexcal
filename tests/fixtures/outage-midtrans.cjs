// Only the external status API is simulated. The production worker, callback
// signature validation and receipt transaction all run inside the test image.
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return localFetch(input, options);
  if (url.href !== "https://api.sandbox.midtrans.com/v2/NEXCAL-outage-visit/status") {
    throw Error("External fetch disabled during outage rehearsal");
  }
  const headers = new Headers(options?.headers ?? input.headers);
  if (headers.get("authorization") !== "Basic " + Buffer.from("SB-Mid-server-outage-fixture:").toString("base64")) {
    return new Response(null, { status: 401 });
  }
  // Park the source worker after it persists the claim. The test destroys this
  // container while the request is in flight. Only the restored clinic gets a reply.
  if (process.env.NEXCAL_TEST_STALL_STATUS === "true") return new Promise(() => {});
  return Response.json({
    order_id: "NEXCAL-outage-visit", currency: "IDR", gross_amount: "175000.00", status_code: "200",
    payment_type: "bank_transfer", transaction_status: "settlement", settlement_time: process.env.NEXCAL_TEST_SETTLED_WIB,
  });
};
