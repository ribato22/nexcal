// Test-only Midtrans responses for the release rehearsal and owner status check.
// The application still verifies credentials, payloads and webhook signatures.
const originalFetch = globalThis.fetch;
let recoveredBooking;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return originalFetch(input, options);
  const order = "NEXCAL-" + (process.env.NEXCAL_TEST_MIDTRANS_BOOKING || "upgrade-booking");
  const danaBooking = process.env.NEXCAL_TEST_MIDTRANS_DANA_BOOKING;
  const danaOrder = "NEXCAL-" + danaBooking;
  const danaTransaction = "DANA-STATUS-FIXTURE";
  const isLookup = id => url.href === "https://api.sandbox.midtrans.com/v2/" + id + "/status";
  const unreceived = isLookup("NEXCAL-upgrade-no-receipt") && !isLookup(order);
  const missingBooking = process.env.NEXCAL_TEST_MIDTRANS_MISSING_CHECKOUT;
  const missingOrder = missingBooking && isLookup("NEXCAL-" + missingBooking);
  const lateBooking = process.env.NEXCAL_TEST_MIDTRANS_OVERPAYMENT;
  const lateOrder = lateBooking && isLookup("NEXCAL-" + lateBooking);
  const seriesBooking = process.env.NEXCAL_TEST_MIDTRANS_SERIES;
  const fullOrders = ["NEXCAL-upgrade-cash-before-full", "NEXCAL-upgrade-transfer-after-full", "NEXCAL-upgrade-expired-full"];
  const mixedOrder = ["NEXCAL-upgrade-cancelled-paid", "NEXCAL-upgrade-cash-before-dp",
    "NEXCAL-upgrade-transfer-after-dp", ...fullOrders].find(isLookup);
  const seriesOrder = seriesBooking && isLookup("NEXCAL-" + seriesBooking);
  const checkout = process.env.NEXCAL_TEST_MIDTRANS_CHECKOUT === "1" &&
    url.href === "https://app.sandbox.midtrans.com/snap/v1/transactions" &&
    (options?.method ?? input.method) === "POST";
  if (!checkout && !missingOrder && !lateOrder && !mixedOrder && !seriesOrder && !unreceived && !isLookup(order) && !(danaBooking && (isLookup(danaOrder) || isLookup(danaTransaction)))) {
    throw Error("External fetch disabled in upgrade rehearsal");
  }
  const headers = new Headers(options?.headers ?? input.headers);
  if (headers.get("authorization") !== "Basic " + Buffer.from("SB-Mid-server-upgrade-fixture:").toString("base64")) {
    return new Response(null, { status: 401 });
  }
  if (checkout) {
    const { transaction_details, item_details } = JSON.parse(await new Request(input, options).text());
    const item = item_details?.[0];
    if (!item || transaction_details?.order_id !== "NEXCAL-" + item.id ||
        item.price !== 175000 || transaction_details.gross_amount !== 175000) {
      return new Response(null, { status: 400 });
    }
    const token = "upgrade-checkout-" + item.id;
    if (item.id === missingBooking) recoveredBooking = item.id;
    return Response.json({ token, redirect_url: "https://app.sandbox.midtrans.com/snap/v4/redirection/" + token });
  }
  if (unreceived || (missingOrder && recoveredBooking !== missingBooking) || isLookup(danaOrder)) {
    return Response.json({ status_code: "404" }, { status: 404 });
  }
  const transferOrder = missingOrder ? "NEXCAL-" + missingBooking : lateOrder ? "NEXCAL-" + lateBooking
    : mixedOrder || (seriesOrder ? "NEXCAL-" + seriesBooking : order);
  const payment = isLookup(danaTransaction)
    ? { payment_type: "dana", order_id: danaOrder, transaction_id: danaTransaction }
    : { payment_type: "bank_transfer", order_id: transferOrder };
  const full = fullOrders.includes(payment.order_id) || payment.order_id === "NEXCAL-" + process.env.NEXCAL_TEST_MIDTRANS_FULL_BOOKING;
  return Response.json({ ...payment, currency: "IDR", gross_amount: full ? "350000.00" : "175000.00",
    transaction_status: "settlement", status_code: "200" });
};
