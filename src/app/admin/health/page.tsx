import Link from "next/link";
import { redirect } from "next/navigation";
import { version } from "../../../../package.json";
import { auth } from "@/lib/auth";
import { readClinicHealth } from "@/lib/clinic-health";
import "@/components/admin/operations.css";
import "./health.css";

export const metadata = { title: "Kesehatan sistem" };

type Check = {
  title: string; status: string; detail: string; tone: "attention" | "ok" | "neutral";
  link?: { href: string; label: string };
};

const backupGuide = {
  href: "https://github.com/ribato22/nexcal/blob/main/docs/backup-and-restore.md#tampilkan-status-cadangan-kepada-pemilik",
  label: "Panduan cadangan",
};
const settings = { href: "/admin/settings", label: "Buka pengaturan" };
const reservations = { href: "/admin/bookings", label: "Lihat reservasi" };

function checks(data: NonNullable<Awaited<ReturnType<typeof readClinicHealth>>>): Check[] {
  const { backup, midtrans, calendar, whatsapp, webhook } = data;
  const when = (date: Date) => date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
  const backupStatus = {
    unknown: ["Belum dipantau", "Aktifkan laporan agar usia dan hasil pemeriksaan arsip terlihat di sini."],
    failed: ["Gagal diperiksa", "Periksa arsip dan laporan di server klinik. Buat cadangan baru jika arsip rusak."],
    stale: ["Lewat 26 jam", "Periksa jadwal pencadangan dan pastikan laporan terbaru sudah masuk."],
    ok: ["Cadangan valid", "Checksum arsip cocok. Uji pemulihan tetap dilakukan terpisah."],
  }[backup.state];
  const merchant = { invalid: "Kunci tidak sesuai", off: "Belum diatur", sandbox: "Sandbox", production: "Produksi" }[midtrans.mode];
  const review = midtrans.review > 0 || midtrans.overdue > 0;
  const paymentsPaused = midtrans.paused && midtrans.mode !== "off";
  const calendarPaused = calendar.paused && calendar.linked > 0;
  const remindersPaused = whatsapp.paused && whatsapp.mode === "configured";
  const webhookPaused = webhook.paused && webhook.configured;
  return [
    {
      title: "Cadangan lokal", status: backupStatus[0], tone: backup.state === "ok" ? "ok" : "attention",
      detail: [backupStatus[1], backup.startedAt && "Mulai " + when(backup.startedAt) + ".",
        backup.checkedAt && "Diperiksa " + when(backup.checkedAt) + "."].filter(Boolean).join(" "),
      link: backupGuide,
    },
    {
      title: "Midtrans", status: review ? "Perlu ditinjau" : merchant,
      tone: review || paymentsPaused || midtrans.mode === "invalid" ? "attention" : midtrans.mode === "off" ? "neutral" : "ok",
      detail: [
        review && merchant + ".",
        midtrans.mode === "invalid" && "Periksa kunci dan mode pembayaran.",
        midtrans.review > 0 && midtrans.review + " pembayaran perlu ditinjau.",
        midtrans.overdue > 0 && midtrans.overdue + " pemeriksaan terlambat lebih dari 10 menit.",
        paymentsPaused && "Pemeriksaan otomatis dijeda.",
        !review && midtrans.mode !== "invalid" && "Tidak ada pembayaran yang perlu ditinjau.",
      ].filter(Boolean).join(" "),
      link: midtrans.review ? { href: "/admin/bookings?payment=REVIEW", label: "Tinjau pembayaran" }
        : midtrans.overdue ? reservations : settings,
    },
    {
      title: "Basis data", status: "Terhubung", tone: "ok",
      detail: "NexCal berhasil membaca data klinik dari PostgreSQL.",
    },
    {
      title: "Google Calendar", status: calendar.linked + " dari " + calendar.total + " praktisi",
      tone: calendar.failed || calendarPaused ? "attention" : calendar.linked ? "ok" : "neutral",
      detail: [calendar.failed ? calendar.failed + " sinkronisasi perlu diperiksa." : "Jumlah praktisi aktif yang menautkan kalender.",
        calendarPaused && "Sinkronisasi dijeda."].filter(Boolean).join(" "),
      link: calendar.failed ? reservations : settings,
    },
    {
      title: "Pengingat WhatsApp", status: whatsapp.mode === "off" ? "Nonaktif"
        : whatsapp.mode === "incomplete" ? "Belum lengkap" : remindersPaused ? "Dijeda" : "Dikonfigurasi",
      tone: whatsapp.failed || remindersPaused || whatsapp.mode === "incomplete" ? "attention" : whatsapp.mode === "off" ? "neutral" : "ok",
      detail: whatsapp.failed ? whatsapp.failed + " pesan atau pengingat perlu diperiksa."
        : whatsapp.mode === "incomplete" ? "Lengkapi pengaturan MultiWA." : "Tidak ada notifikasi WhatsApp yang perlu ditinjau.",
      link: whatsapp.failed ? { href: "/admin/notifications", label: "Tinjau notifikasi" } : settings,
    },
    {
      title: "Webhook keluar", status: !webhook.configured ? "Belum diatur" : webhookPaused ? "Dijeda" : "Dikonfigurasi",
      tone: webhook.failed || webhookPaused ? "attention" : webhook.configured ? "ok" : "neutral",
      detail: webhook.failed ? webhook.failed + " pengiriman gagal. Periksa tujuan webhook."
        : webhook.configured ? "Tidak ada kegagalan pengiriman yang tercatat." : "Opsional untuk mengirim perubahan reservasi ke sistem lain.",
      link: settings,
    },
  ];
}

export default async function HealthPage() {
  const user = (await auth())?.user;
  if (!user?.id) redirect("/login");
  const data = await readClinicHealth(user.id);
  if (!data) redirect(user.role === "RECEPTIONIST" ? "/admin/bookings" : "/admin/dashboard");
  const rows = checks(data).sort((a, b) => Number(b.tone === "attention") - Number(a.tone === "attention"));
  const issues = rows.filter(row => row.tone === "attention").length;
  return <div className="nc-page ops-page health">
    <header className="ops-header">
      <div>
        <h1 className="nc-title">Kesehatan sistem</h1>
        <p>Diperiksa {data.checkedAt.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })} <span>· {Intl.DateTimeFormat().resolvedOptions().timeZone}</span></p>
      </div>
      <form action="/admin/health" method="get"><button className="ops-primary" type="submit">Periksa lagi</button></form>
    </header>
    <section className="ops-sheet" aria-labelledby="health-summary">
      <div className="ops-sheet-head">
        <h2 id="health-summary">{issues ? issues + " hal perlu diperiksa" : "Tidak ada peringatan"}</h2>
        <span className="ops-count">NexCal v{version}</span>
      </div>
      <ul>{rows.map(row => <li key={row.title} data-tone={row.tone}>
        <h3>{row.title}</h3>
        <div>
          <strong>{row.status}</strong>
          <p>{row.detail}</p>
        </div>
        {row.link && (row.link.href.startsWith("/") ?
          <Link href={row.link.href} aria-label={row.link.label + " untuk " + row.title}>{row.link.label}</Link> :
          <a href={row.link.href} rel="noreferrer">{row.link.label}</a>)}
      </li>)}</ul>
    </section>
    <p className="health-caption">Ringkasan ini membaca konfigurasi dan riwayat pemrosesan di server klinik.
      Pemeriksaan tidak mengirim pesan atau transaksi uji ke layanan luar.</p>
  </div>;
}
