interface SnapBooking {
  status: string;
  paymentStatus: string;
  totalPrice: number;
  paymentGateway: string | null;
  paymentUrl: string | null;
  paymentDueAt?: Date | null;
}

export function activeSnapUrl(booking: SnapBooking, hasReceipts: boolean): string | null {
  if (booking.status !== "PENDING" || booking.paymentStatus !== "UNPAID" || (booking.paymentDueAt && +booking.paymentDueAt <= Date.now()) ||
      booking.totalPrice <= 0 || hasReceipts || booking.paymentGateway !== "MIDTRANS" || !booking.paymentUrl) {
    return null;
  }

  try {
    const url = new URL(booking.paymentUrl);
    const snapHost = url.origin === "https://app.midtrans.com" || url.origin === "https://app.sandbox.midtrans.com";
    return snapHost && !url.username && !url.password && url.pathname.startsWith("/snap/") ? url.href : null;
  } catch {
    return null;
  }
}
