// Mounted only in the disposable upgrade clinic. The callback still verifies the
// signature, order, amount and merchant credentials through the application.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return originalFetch(input, options);
  const order = "NEXCAL-upgrade-booking";
  if (url.href !== "https://api.sandbox.midtrans.com/v2/" + order + "/status") {
    throw Error("External fetch disabled in upgrade rehearsal");
  }
  const headers = new Headers(options?.headers ?? input.headers);
  if (headers.get("authorization") !== "Basic " + Buffer.from("SB-Mid-server-upgrade-fixture:").toString("base64")) {
    return new Response(null, { status: 401 });
  }
  return Response.json({ order_id: order, currency: "IDR", gross_amount: "175000.00",
    transaction_status: "settlement", status_code: "200", payment_type: "bank_transfer" });
};
