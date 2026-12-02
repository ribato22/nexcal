import Link from "next/link";
import type { FirstBookingGuide } from "@/lib/first-booking-guide";
import styles from "./first-booking.module.css";

const steps = ["Layanan aktif", "Jadwal tersedia", "Reservasi pertama"];
const day = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

function nextAction(guide: FirstBookingGuide) {
  switch (guide.step) {
    case "service":
      return { index: 0, href: "/admin/services", label: "Tambah layanan",
        detail: "Tambahkan layanan yang dapat dipilih pasien beserta durasi kunjungannya." };
    case "schedule":
      return { index: 1, href: guide.ownSchedule ? "/admin/schedule" : "/admin/staff",
        label: guide.ownSchedule ? "Atur jam praktik" : "Lihat staf",
        detail: guide.ownSchedule
          ? "Belum ada jam yang bisa dipesan dalam 30 hari ke depan. Sediakan sesi yang cukup panjang untuk satu kunjungan."
          : `Minta ${guide.providerName} mengatur jam praktik di akunnya agar pasien dapat memesan layanannya.` };
    case "calendar":
      return { index: 1, href: guide.ownSchedule ? "/admin/settings#calendar-feed-url" : "/admin/staff",
        label: guide.ownSchedule ? "Periksa kalender" : "Lihat staf",
        detail: guide.ownSchedule
          ? "Jam yang tersedia belum bisa dipastikan. Periksa sambungan kalender eksternal di pengaturan Anda."
          : `Minta ${guide.providerName} memeriksa sambungan kalender eksternal di akunnya agar jam yang tersedia dapat ditampilkan.` };
    case "preview":
      return { index: 2, href: "/", label: "Coba sebagai pasien",
        detail: `${guide.serviceName} bersama ${guide.providerName} dapat dipesan pada ${day.format(new Date(guide.date))}, pukul ${guide.startTime} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).` };
  }
}

export function FirstBookingPanel({ guide }: { guide: FirstBookingGuide }) {
  const action = nextAction(guide);
  return (
    <section className={styles.sheet} aria-labelledby="first-booking-heading">
      <div className={styles.content}>
        <div>
          <h2 id="first-booking-heading">Siap menerima reservasi</h2>
          <p>{action.detail}</p>
        </div>
        <Link href={action.href} className="nc-btn">{action.label}</Link>
      </div>
      <ol className={styles.steps} role="list">
        {steps.map((label, index) => (
          <li key={label} aria-current={index === action.index ? "step" : undefined}>
            <span className={styles.marker} data-done={index < action.index} aria-hidden="true">
              {index < action.index ? (
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3 8 3 3 7-7" />
                </svg>
              ) : index + 1}
            </span>
            {label}{index < action.index && <span className="sr-only">, selesai</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
