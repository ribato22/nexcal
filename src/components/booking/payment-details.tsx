interface PaymentDetailsProps {
  booking: {
    status: string;
    paymentStatus: string;
    paymentGateway?: string | null;
    totalPrice: number;
    amountReceived: number;
    amountRefunded?: number;
    dpAmount: number;
    paymentUrl?: string | null;
    midtransRecoveryChecks?: { needsReview: boolean }[];
  };
  showCheckout?: boolean;
}

const rupiah = new Intl.NumberFormat("id-ID", {
  style: "currency", currency: "IDR", maximumFractionDigits: 0, minimumFractionDigits: 0,
});

export const missingCheckoutMessage = "Hubungi klinik untuk meminta tautan pembayaran reservasi ini.";

export function formatRupiah(amount: number) {
  return rupiah.format(amount);
}

export const paymentLabels: Record<string, string> = {
  PAID: "Lunas",
  UNPAID: "Belum bayar",
  PARTIAL: "Dibayar sebagian",
  FAILED: "Pembayaran gagal",
  REVIEW: "Perlu rekonsiliasi",
  REFUNDED: "Dikembalikan",
};

export function Amount({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-[var(--nc-muted)]">{label}</dt>
      <dd className="whitespace-nowrap font-medium tabular-nums">{formatRupiah(value)}</dd>
    </div>
  );
}

export function PaymentDetails({ booking, showCheckout = false }: PaymentDetailsProps) {
  const { amountReceived, dpAmount, paymentStatus, status, totalPrice } = booking;
  if (totalPrice === 0 && amountReceived === 0) return <span>Gratis</span>;

  const needsReview = paymentStatus === "REVIEW";
  const refunded = paymentStatus === "REFUNDED";
  const amountRefunded = booking.amountRefunded ?? 0;
  const netReceived = amountReceived - amountRefunded;
  const overpaid = amountReceived > totalPrice;
  const cancelledReturn = status === "CANCELLED" && (needsReview || refunded) && amountRefunded > 0;
  const collectible = ["PENDING", "CONFIRMED", "COMPLETED"].includes(status);
  const isDeposit = dpAmount > 0 && dpAmount < totalPrice;
  const initialCharge = isDeposit ? dpAmount : totalPrice;
  const remaining = Math.max(0, totalPrice - amountReceived);
  const canCheckout = status === "PENDING" && paymentStatus === "UNPAID" && amountReceived === 0 && initialCharge > 0;
  const checkMidtrans = booking.midtransRecoveryChecks?.some(check => check.needsReview);
  const label = checkMidtrans && !amountReceived && !needsReview
    ? "Midtrans perlu diperiksa" : paymentLabels[paymentStatus] ?? paymentStatus;
  let reviewHint = "Jumlah akhir masih perlu diverifikasi.";
  if (showCheckout && status === "CANCELLED" && amountReceived > 0) {
    reviewHint = cancelledReturn
      ? "Klinik masih meninjau pengembalian dana Anda."
      : "Pembayaran Anda sudah tercatat. Hubungi klinik untuk menyepakati jadwal atau penyelesaian pembayaran sebelum memesan kembali.";
  }
  const statusColor = needsReview || paymentStatus === "FAILED"
    ? "text-[var(--nc-danger)]"
    : paymentStatus === "PAID" || paymentStatus === "PARTIAL" ? "text-[var(--nc-accent)]" : "text-[var(--nc-muted)]";

  return (
    <div className="space-y-2 text-[var(--nc-ink)]">
      <p className={`inline-flex items-center gap-2 font-semibold ${statusColor}`}><span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />{label}</p>
      {checkMidtrans && amountReceived > 0 && <p className="text-[var(--nc-danger)]">Midtrans perlu diperiksa</p>}
      <dl className="space-y-1.5">
        <Amount label="Total layanan" value={totalPrice} />
        {overpaid || cancelledReturn ? (
          <>
            <Amount label="Penerimaan bruto" value={amountReceived} />
            <Amount label="Pengembalian dana" value={amountRefunded} />
            <Amount label="Penerimaan bersih" value={netReceived} />
            {overpaid && (status === "CANCELLED"
              ? <Amount label="Sisa pengembalian" value={Math.max(0, netReceived)} />
              : <Amount label="Sisa kelebihan" value={Math.max(0, netReceived - totalPrice)} />)}
            {collectible && paymentStatus === "PAID" && <Amount label="Sisa pembayaran" value={remaining} />}
          </>
        ) : needsReview ? (
          amountReceived > 0 && <Amount label="Penerimaan tercatat" value={amountReceived} />
        ) : !refunded && (
          <>
            <Amount label="Sudah diterima" value={amountReceived} />
            {collectible && <Amount label="Sisa pembayaran" value={remaining} />}
            {canCheckout && isDeposit && <Amount label="DP yang ditagihkan" value={initialCharge} />}
          </>
        )}
      </dl>
      {needsReview && <p className="text-xs text-[var(--nc-muted)]">{reviewHint}</p>}
      {showCheckout && canCheckout && (
        booking.paymentUrl ? (
          <a href={booking.paymentUrl} target="_blank" rel="noopener noreferrer" className="pt-primary mt-3 w-full">
            {isDeposit ? "Bayar DP" : "Bayar sekarang"} {formatRupiah(initialCharge)}
          </a>
        ) : (
          <p className="text-sm text-[var(--nc-muted)]">{booking.paymentGateway === "MIDTRANS"
            ? missingCheckoutMessage : "Hubungi pengelola untuk membayar langsung."}</p>
        )
      )}
      {showCheckout && collectible && paymentStatus === "PARTIAL" && remaining > 0 && (
        <p className="text-sm text-[var(--nc-muted)]">Sisa pembayaran dapat dilunasi melalui kasir.</p>
      )}
      {showCheckout && collectible && paymentStatus === "FAILED" && remaining > 0 && (
        <p className="text-sm text-[var(--nc-muted)]">Hubungi pengelola untuk membayar melalui kasir.</p>
      )}
    </div>
  );
}
