import type { Metadata } from "next";
import { BrandMark } from "@/components/brand-mark";

export const metadata: Metadata = {
  title: "Cek pembayaran reservasi",
  robots: { index: false, follow: false },
};

export default function PaymentStatusPage() {
  return (
    <main className="pt-world pt-return">
      <section className="pt-sheet">
        <div className="pt-brand"><BrandMark size={32} /><span>{process.env.NEXT_PUBLIC_APP_NAME || "NexCal"}</span></div>
        <h1 className="pt-title">Cek pembayaran reservasi.</h1>
        <p>Buka tautan <strong>Kelola Reservasi</strong> dari ringkasan reservasi atau pesan WhatsApp Anda untuk melihat status pembayaran terbaru.</p>
        <p className="pt-note">Jika Anda sudah membayar tetapi statusnya belum berubah, hubungi pengelola dengan bukti pembayaran Anda.</p>
      </section>
    </main>
  );
}
