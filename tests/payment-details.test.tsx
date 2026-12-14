import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PaymentDetails } from "../src/components/booking/payment-details";
import PaymentStatusPage from "../src/app/booking/payment-status/page";
import { activeSnapUrl } from "../src/lib/payment/checkout-link";

const booking = {
  status: "PENDING",
  paymentStatus: "UNPAID",
  paymentGateway: "MIDTRANS",
  totalPrice: 300000,
  dpAmount: 90000,
  amountReceived: 0,
  amountRefunded: 0,
  paymentUrl: "https://example.test/checkout",
};

function receipt(changes: Partial<typeof booking> = {}) {
  return renderToStaticMarkup(<PaymentDetails booking={{ ...booking, ...changes }} showCheckout />)
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

test("the unpaid deposit is the checkout amount, not money already received", () => {
  const result = receipt();
  assert.match(result, /Total layanan Rp\s*300\.000/);
  assert.match(result, /Sudah diterima Rp\s*0/);
  assert.match(result, /Bayar DP Rp\s*90\.000/);
});

test("a received deposit shows its remaining balance and cannot be charged again", () => {
  const result = receipt({ paymentStatus: "PARTIAL", amountReceived: 90000 });
  assert.match(result, /Sudah diterima Rp\s*90\.000/);
  assert.match(result, /Sisa pembayaran Rp\s*210\.000/);
  assert.doesNotMatch(result, /Bayar DP/);
});

test("a cancelled visit shows the actual deposit and returns without offering a new payment", () => {
  const late = { status: "CANCELLED", totalPrice: 350000, dpAmount: 175000, amountReceived: 175000, paymentStatus: "REVIEW" };
  assert.match(receipt(late), /Penerimaan tercatat Rp\s*175\.000/);
  const partial = receipt({ ...late, amountRefunded: 100000 });
  assert.match(partial, /Pengembalian dana Rp\s*100\.000/);
  assert.match(partial, /Penerimaan bersih Rp\s*75\.000/);
  const pending = receipt({ ...late, amountRefunded: 175000 });
  assert.match(pending, /Perlu rekonsiliasi/);
  assert.doesNotMatch(pending, /menyepakati jadwal/);
  for (const showCheckout of [false, true]) {
    const closed = { ...booking, ...late, paymentStatus: "REFUNDED", amountRefunded: 175000 };
    const html = renderToStaticMarkup(<PaymentDetails booking={closed} showCheckout={showCheckout} />);
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    assert.match(text, /Dikembalikan/);
    assert.match(text, /Penerimaan bruto Rp\s*175\.000/);
    assert.match(text, /Pengembalian dana Rp\s*175\.000/);
    assert.match(text, /Penerimaan bersih Rp\s*0\b/);
    assert.doesNotMatch(html, /href=|Sisa pembayaran|Sisa kelebihan|Bayar DP|Bayar sekarang|Hubungi klinik|rekonsiliasi|diverifikasi/);
  }
});

test("a missing Midtrans checkout directs the patient to request a link from the clinic", () => {
  assert.match(receipt({ paymentUrl: "" }), /Hubungi klinik untuk meminta tautan pembayaran/);
  assert.match(receipt({ paymentGateway: "MANUAL", paymentUrl: "" }), /Hubungi pengelola untuk membayar langsung/);
});

test("closed checkouts are never offered, and unknown amounts stay unknown", () => {
  for (const changes of [
    { status: "CANCELLED" },
    { status: "COMPLETED" },
    { paymentStatus: "FAILED" },
    { paymentStatus: "REFUNDED" },
    { paymentStatus: "PAID", amountReceived: 300000 },
    { paymentStatus: "REVIEW" },
  ]) {
    const html = renderToStaticMarkup(<PaymentDetails booking={{ ...booking, ...changes }} showCheckout />);
    assert.doesNotMatch(html, /href=|Bayar DP/);
  }
  const unresolved = receipt({ paymentStatus: "REVIEW" });
  assert.match(unresolved, /Perlu rekonsiliasi/);
  assert.doesNotMatch(unresolved, /Sudah diterima|Sisa pembayaran/);
});

test("the passive gateway return page only directs patients to their private portal", () => {
  const html = renderToStaticMarkup(<PaymentStatusPage />);
  assert.match(html, /Kelola Reservasi/);
  assert.doesNotMatch(html, /href=|Dibayar sebagian|Lunas|Belum bayar|Bayar sekarang/);
});

test("fresh checkout redirects use only the two Midtrans HTTPS Snap origins on unpaid orders", () => {
  for (const origin of ["https://app.midtrans.com", "https://app.sandbox.midtrans.com"]) {
    const paymentUrl = origin + "/snap/v4/redirection/example";
    const order = { ...booking, paymentGateway: "MIDTRANS", paymentUrl };
    assert.equal(activeSnapUrl(order, false), paymentUrl);
    assert.equal(activeSnapUrl(order, true), null);
    for (const paymentStatus of ["PAID", "PARTIAL", "FAILED", "REFUNDED", "REVIEW"]) {
      assert.equal(activeSnapUrl({ ...order, paymentStatus }, false), null);
    }
    for (const status of ["CANCELLED", "COMPLETED", "CONFIRMED", "NO_SHOW"]) {
      assert.equal(activeSnapUrl({ ...order, status }, false), null);
    }
  }
  for (const paymentUrl of [
    "https://example.invalid/snap/v4/redirection/example",
    "https://app.midtrans.com:444/snap/example",
    "http://app.midtrans.com/snap/example",
    "https://name@app.midtrans.com/snap/example",
    "https://app.midtrans.com/other",
    "invalid",
  ]) {
    assert.equal(activeSnapUrl({ ...booking, paymentGateway: "MIDTRANS", paymentUrl }, false), null);
  }
});

test("overpayments show the excess separately and never create a negative amount due", () => {
  const result = receipt({ paymentStatus: "PAID", amountReceived: 390000 });
  assert.match(result, /Sisa pembayaran Rp\s*0/);
  assert.match(result, /Sisa kelebihan Rp\s*90\.000/);
  const disputed = receipt({ paymentStatus: "REVIEW", amountReceived: 390000 });
  assert.match(disputed, /Penerimaan bruto Rp\s*390\.000/);
  assert.match(disputed, /Sisa kelebihan Rp\s*90\.000/);
  assert.doesNotMatch(disputed, /Sisa pembayaran|Bayar DP/);
});

test("a return reduces the excess without erasing either receipt or offering another payment", () => {
  const overpaid = { totalPrice: 350000, dpAmount: 175000, amountReceived: 525000 };
  const partial = receipt({ ...overpaid, paymentStatus: "REVIEW", amountRefunded: 100000 });
  assert.match(partial, /Sisa kelebihan Rp\s*75\.000/);
  for (const paymentStatus of ["REVIEW", "PAID"]) {
    const result = receipt({ ...overpaid, paymentStatus, amountRefunded: 175000 });
    assert.match(result, /Penerimaan bruto Rp\s*525\.000/);
    assert.match(result, /Pengembalian dana Rp\s*175\.000/);
    assert.match(result, /Penerimaan bersih Rp\s*350\.000/);
    assert.match(result, /Sisa kelebihan Rp\s*0\b/);
    assert.doesNotMatch(result, /Bayar DP|Bayar sekarang/);
  }
});
