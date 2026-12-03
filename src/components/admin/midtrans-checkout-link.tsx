"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { retryMidtransCheckoutAction, type BookingWithService } from "@/actions/admin-bookings";

export function MidtransCheckoutLink({ booking, keepInDetail }: {
  booking: BookingWithService;
  keepInDetail: (row: BookingWithService) => void;
}) {
  const [pending, start] = useTransition();
  const [link, setLink] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const address = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (link) copyButton.current?.focus();
  }, [link]);
  if (!booking.canRetryMidtransCheckout && !booking.hasActiveMidtransCheckout) return null;

  function requestLink() {
    if (pending) return;
    keepInDetail(booking);
    setMessage("");
    setError("");
    start(async () => {
      try {
        const result = await retryMidtransCheckoutAction(booking.id);
        if (!result.success) {
          setError(result.error);
          return;
        }
        keepInDetail(result.booking);
        setLink(new URL(result.paymentPath, window.location.origin).href);
        setMessage(result.message);
      } catch {
        setError("Hasil permintaan belum diterima. Buka kembali detail reservasi untuk memeriksa tautan.");
      }
    });
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Tautan pembayaran disalin.");
    } catch {
      address.current?.focus();
      address.current?.select();
      setMessage("Tautan dipilih. Gunakan perintah Salin pada perangkat ini.");
    }
  }

  return <div className="mt-3" aria-label="Tautan pembayaran Midtrans" role="group">
    {link ? <>
      <label className="block text-sm font-medium">
        Tautan pembayaran pasien
        <input ref={address} type="url" readOnly value={link} onFocus={event => event.currentTarget.select()}
          className="mt-1 block w-full rounded-lg border border-[var(--nc-line)] px-3 py-2 text-sm" />
      </label>
      <div className="flex flex-wrap items-center gap-x-4">
        <button ref={copyButton} type="button" className="ops-detail-trigger" onClick={copyLink}>Salin tautan pembayaran</button>
        <a href={link} className="ops-detail-trigger" target="_blank" rel="noopener noreferrer">Buka tautan pembayaran</a>
      </div>
    </> : <>
      {booking.canRetryMidtransCheckout && <p>{booking.status === "CANCELLED"
        ? "NexCal akan memeriksa ketersediaan jadwal sebelum membuka kembali reservasi ini."
        : "Tautan untuk pembayaran pasien belum tersedia."}</p>}
      <button type="button" className="ops-detail-trigger disabled:opacity-60" disabled={pending} onClick={requestLink}>
        {booking.hasActiveMidtransCheckout ? "Tampilkan tautan pembayaran" : "Buat ulang tautan pembayaran"}
      </button>
    </>}
    <p role="status">{pending ? "Menyiapkan tautan pembayaran…" : message}</p>
    {error && <p role="alert">{error}</p>}
  </div>;
}
