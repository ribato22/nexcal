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
const recoveryGuide = {
  href: "https://github.com/ribato22/nexcal/blob/main/docs/backup-and-restore.md#pantau-server-pemulihan-dari-nexcal",
  label: "Panduan pemulihan",
};
const settings = { href: "/admin/settings", label: "Buka pengaturan" };
const reservations = { href: "/admin/bookings", label: "Lihat reservasi" };

function checks(data: NonNullable<Awaited<ReturnType<typeof readClinicHealth>>>): Check[] {
  const { backup, recovery, midtrans, calendar, whatsapp, webhook } = data;
  const { copy, weekly } = recovery;
  const when = (date: Date) => date.toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" });
  const backupStatus = {
    unknown: ["Belum dipantau", "Aktifkan laporan agar usia dan hasil pemeriksaan arsip terlihat di sini."],
    failed: ["Gagal diperiksa", "Periksa arsip dan laporan di server klinik. Buat cadangan baru jika arsip rusak."],
    stale: ["Lewat 26 jam", "Periksa jadwal pencadangan dan pastikan laporan terbaru sudah masuk."],
    ok: ["Cadangan valid", "Checksum arsip cocok. Uji pemulihan tetap dilakukan terpisah."],
  }[backup.state];
  const checked = recovery.checkedAt && "Laporan " + when(recovery.checkedAt) + ".";
  const offline = ["Laporan terlambat", "Lebih dari 26 jam tanpa kabar. Periksa jadwal dan koneksi ke server pemulihan."];
  const disconnected = ["Laporan tidak masuk", "Periksa koneksi ke server pemulihan dan ambil ulang laporan."];
  const copyStatus = {
    unknown: ["Belum dipantau", "Hubungkan laporan dari server pemulihan untuk memeriksa salinan di luar klinik."],
    failed: ["Gagal diperiksa", "Periksa salinan terbaru dan ulangi transfer jika arsip rusak atau belum lengkap."],
    invalid: ["Laporan tidak valid", "Periksa format dan waktu laporan dari server pemulihan."],
    stale: ["Lewat 26 jam", "Periksa pencadangan dan transfer ke server pemulihan."],
    ok: ["Salinan valid", "Checksum salinan cocok."],
    offline, disconnected,
  }[copy.state];
  const weeklyStatus = {
    unknown: recovery.checkedAt
      ? ["Belum diuji", "Jalankan uji pemulihan pertama di server pemulihan."]
      : ["Belum dipantau", "Hubungkan laporan agar hasil pemulihan mingguan terlihat di sini."],
    invalid: ["Laporan tidak valid", "Periksa catatan uji pemulihan dan jalankan ulang pengujian."],
    failed: ["Gagal", "Periksa log uji pemulihan di server, lalu ulangi dengan cadangan yang valid."],
    interrupted: ["Terputus", "Uji berhenti sebelum hasil tersimpan. Jalankan ulang uji pemulihan."],
    running: ["Sedang diuji", "Periksa lagi setelah pengujian selesai dan laporan berikutnya masuk."],
    stale: ["Lewat 8 hari", "Periksa jadwal mingguan dan jalankan uji pemulihan terbaru."],
    unverified: ["Riwayat belum terverifikasi", weekly.midtransVerified
      ? "Ulangi uji dengan pemeriksaan riwayat DP dan WhatsApp."
      : "Ulangi uji dengan cadangan baru yang menyertakan pembanding riwayat pemeriksaan Midtrans."],
    success: ["Lulus", "Riwayat DP dan WhatsApp terverifikasi. Pemeriksaan Midtrans juga cocok."],
    offline, disconnected,
  }[weekly.state];
  const merchant = { invalid: "Kunci tidak sesuai", off: "Belum diatur", sandbox: "Sandbox", production: "Produksi" }[midtrans.mode];
  const overdue = midtrans.overdue > 0;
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
      title: "Salinan di server pemulihan", status: copyStatus[0],
      tone: copy.state === "ok" ? "ok" : copy.state === "unknown" ? "neutral" : "attention",
      detail: [copyStatus[1], copy.startedAt && "Cadangan " + when(copy.startedAt) + ".", checked].filter(Boolean).join(" "),
      link: copy.state !== "ok" ? recoveryGuide : undefined,
    },
    {
      title: "Uji pemulihan mingguan", status: weeklyStatus[0],
      tone: weekly.state === "success" ? "ok" : !recovery.checkedAt && weekly.state === "unknown" ? "neutral" : "attention",
      detail: [weeklyStatus[1],
        weekly.state === "failed" && weekly.at && "Gagal pada " + when(weekly.at) + ".",
        (weekly.state === "running" || weekly.state === "interrupted") && weekly.at && "Mulai " + when(weekly.at) + ".",
        weekly.lastSuccessAt && (weekly.state === "unverified" ? "Pemulihan selesai " : "Terakhir lulus ")
          + when(weekly.lastSuccessAt) + ".",
        (weekly.state === "offline" || weekly.state === "running") && checked,
      ].filter(Boolean).join(" "),
      link: weekly.state !== "success" ? recoveryGuide : undefined,
    },
    {
      title: "Peninjauan pembayaran", status: midtrans.review ? "Perlu ditinjau" : "Selesai",
      tone: midtrans.review ? "attention" : "ok",
      detail: midtrans.review ? midtrans.review + " pembayaran perlu ditinjau. Cocokkan dengan kuitansi asal."
        : "Tidak ada pembayaran yang perlu ditinjau.",
      link: midtrans.review ? { href: "/admin/bookings?payment=REVIEW", label: "Tinjau pembayaran" } : undefined,
    },
    {
      title: "Midtrans", status: overdue ? "Perlu ditinjau" : merchant,
      tone: overdue || paymentsPaused || midtrans.mode === "invalid" ? "attention" : midtrans.mode === "off" ? "neutral" : "ok",
      detail: [
        overdue && merchant + ".",
        midtrans.mode === "invalid" && "Periksa kunci dan mode pembayaran.",
        overdue && midtrans.overdue + " pemeriksaan terlambat lebih dari 10 menit.",
        paymentsPaused && "Pemeriksaan otomatis dijeda.",
        !overdue && !paymentsPaused && midtrans.mode !== "invalid" && "Tidak ada pemeriksaan yang terlambat.",
      ].filter(Boolean).join(" "),
      link: overdue ? reservations : settings,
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
          <a href={row.link.href} rel="noreferrer" aria-label={row.link.label + " untuk " + row.title}>{row.link.label}</a>)}
      </li>)}</ul>
    </section>
    <p className="health-caption">Ringkasan ini membaca konfigurasi dan riwayat pemrosesan di server klinik.
      Pemeriksaan tidak mengirim pesan atau transaksi uji ke layanan luar.</p>
  </div>;
}
