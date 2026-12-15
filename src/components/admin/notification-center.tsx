"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { reviewNotification, type readNotifications } from "@/actions/notifications";

type List = NonNullable<Awaited<ReturnType<typeof readNotifications>>>;
type Incident = List["rows"][number];

const results = [
  ["verified", "Sudah diterima MultiWA"],
  ["manual", "Ditangani di luar NexCal"],
  ["skip", "Tidak perlu dikirim"],
] as const;

function label(kind: string) {
  switch (kind) {
    case "reminder": return "Pengingat kunjungan";
    case "confirmed": return "Konfirmasi reservasi";
    case "cancelled": return "Pembatalan reservasi";
    case "rescheduled": return "Perubahan jadwal";
    default: return "Reservasi masuk";
  }
}

function guidance(reason: string | null) {
  switch (reason) {
    case "restore_review": return ["Ditahan setelah pemulihan", "Cocokkan riwayat MultiWA dan persetujuan pasien dengan jadwal terbaru."];
    case "delivery_unknown": return ["Belum terverifikasi", "Periksa riwayat MultiWA sebelum menghubungi pasien. Pesan mungkin sudah diterima."];
    case "invalid_phone": return ["Nomor tidak valid", "Konfirmasikan nomor kepada pasien melalui saluran yang disepakati."];
    case "not_configured": return ["WhatsApp belum aktif", "Minta pemilik memeriksa pengaturan MultiWA klinik."];
    case "provider_rejected": return ["Ditolak MultiWA", "Periksa alasan penolakan di MultiWA dan pastikan nomor pasien benar."];
    default: return ["Pengiriman gagal", "Periksa koneksi dan riwayat MultiWA sebelum menghubungi pasien."];
  }
}

export function NotificationCenter({ data }: { data: List }) {
  const router = useRouter();
  const [open, setOpen] = useState<Incident | null>(null);
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const { rows, history, filter, page, pageCount, total, timeZone } = data;
  const date = new Intl.DateTimeFormat("id-ID", {
    timeZone, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  function href(past: boolean, type: string, number = 1) {
    const query = new URLSearchParams();
    if (past) query.set("history", "1");
    if (type !== "all") query.set("filter", type);
    if (number > 1) query.set("page", String(number));
    return "/admin/notifications" + (query.size ? "?" + query : "");
  }

  function save(row: Incident, form: FormData) {
    if (pending || !open || open.id !== row.id) return;
    const request = { id: open.id, revision: open.revision, outcome: form.get("outcome") };
    setError("");
    start(async () => {
      try {
        const ok = await reviewNotification(request);
        setOpen(null);
        setNotice(ok ? "Hasil tersimpan di Riwayat. Tidak ada pesan yang dikirim."
          : "Notifikasi sudah ditinjau atau berubah. Periksa daftar terbaru.");
        heading.current?.focus();
        router.refresh();
      } catch {
        setError("Hasil belum dapat dipastikan. Periksa Riwayat sebelum mencoba lagi.");
      }
    });
  }

  return <div className="nc-page ops-page wa-center">
    <header className="ops-header"><div>
      <h1 className="nc-title" ref={heading} tabIndex={-1}>Notifikasi WhatsApp</h1>
      <p>Periksa pesan reservasi dan pengingat kunjungan yang perlu ditindaklanjuti.</p>
    </div></header>

    <div className="wa-register">
      <nav className="wa-tabs" aria-label="Status tindak lanjut">
        <Link href={href(false, filter)} aria-current={!history ? "page" : undefined}>Perlu ditinjau</Link>
        <Link href={href(true, filter)} aria-current={history ? "page" : undefined}>Riwayat</Link>
      </nav>
      <section aria-label={history ? "Riwayat tindak lanjut" : "Antrean notifikasi"} className="ops-sheet" aria-busy={pending}>
        <div className="wa-tools">
          <nav aria-label="Jenis notifikasi">
            {[["all","Semua"],["message","Reservasi"],["reminder","Pengingat"]].map(([type, title]) =>
              <Link key={type} href={href(history, type)} aria-current={filter === type ? "page" : undefined}>{title}</Link>)}
          </nav>
          <span>{total} notifikasi · {timeZone}</span>
        </div>
        <p className="wa-feedback" role="status">{notice}</p>
        {!rows.length && <div className="ops-empty">
          <h2>{history ? "Belum ada hasil tinjauan" : "Tidak ada notifikasi yang perlu ditinjau"}</h2>
          <p>{filter !== "all" ? <Link className="ops-detail-trigger" href={href(history, "all")}>Lihat semua jenis notifikasi</Link>
            : history ? "Hasil pemeriksaan petugas akan muncul di sini." : "Pesan yang gagal atau belum terverifikasi akan muncul di sini."}</p>
        </div>}
        {rows.map(row => {
          const [why, next] = guidance(row.reason);
          const expanded = open?.id === row.id;
          return <article key={row.id} className="wa-item">
            <div className={row.reviewedAt ? "wa-line wa-reviewed" : "wa-line"}>
              <div className="wa-visit">
                <h2>{row.patient}</h2>
                <p><time dateTime={row.startTime.toISOString()}>{date.format(row.startTime)}</time> · {row.practitioner}</p>
                {!history && row.status === "CANCELLED" && <strong>Reservasi dibatalkan</strong>}
              </div>
              <div className="wa-message">
                <strong>{label(row.kind)}</strong>
                <p>{why}</p>
              </div>
              {row.reviewedAt ? <div className="wa-result">
                <strong>{results.find(([key]) => key === row.outcome)?.[1]}</strong>
                <p>{row.actor} · {date.format(row.reviewedAt)}</p>
              </div> : <button type="button" disabled={pending} className="wa-review"
                aria-expanded={expanded} aria-controls={expanded ? row.id : undefined}
                onClick={() => { setNotice(""); setError(""); setOpen(expanded ? null : row); }}>
                {expanded ? "Tutup" : "Tinjau"}
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
                  <path d="m3 6 5 5 5-5" />
                </svg>
              </button>}
            </div>
            {expanded && <form id={row.id} onSubmit={e => { e.preventDefault(); save(row, new FormData(e.currentTarget)); }}>
              <p>{next}</p>
              <fieldset disabled={pending}>
                <legend>Hasil pemeriksaan</legend>
                {results.map(([value, title]) => <label key={value}><input type="radio" name="outcome" value={value} required />{title}</label>)}
              </fieldset>
              <div className="wa-save">
                <p>Menyimpan hasil tidak mengirim pesan atau mengubah status pengiriman.</p>
                <button type="submit" disabled={pending} className="ops-primary">{pending ? "Menyimpan…" : "Simpan hasil"}</button>
              </div>
              {error && <p role="alert">{error}</p>}
            </form>}
          </article>;
        })}
        {pageCount > 1 && <nav className="ops-booking-pages" aria-label="Halaman notifikasi">
          <span>Halaman {page} dari {pageCount}</span>
          {page > 1 && <Link href={href(history, filter, page - 1)}>Sebelumnya</Link>}
          {page < pageCount && <Link href={href(history, filter, page + 1)}>Berikutnya</Link>}
        </nav>}
      </section>
    </div>
  </div>;
}
