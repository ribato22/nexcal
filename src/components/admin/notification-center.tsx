"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useDeskSync } from "./use-desk-sync";
import { eventLabels, notificationLabel } from "./notification-labels";
import { handleNotification, reviewNotification, type readNotifications } from "@/actions/notifications";

type List = NonNullable<Awaited<ReturnType<typeof readNotifications>>>;
type Incident = List["rows"][number];

const results = [
  ["verified", "Sudah diterima MultiWA"],
  ["manual", "Ditangani di luar NexCal"],
  ["skip", "Tidak perlu dikirim"],
] as const;

function guidance({ reason, canVerify }: Incident) {
  switch (reason) {
    case "restore_review": return ["Ditahan setelah pemulihan", canVerify
      ? "Cocokkan riwayat MultiWA dan persetujuan pasien dengan jadwal terbaru."
      : "Periksa riwayat MultiWA. Konfirmasikan nomor dan kode negara kepada pasien melalui saluran yang disepakati."];
    case "delivery_unknown": return ["Belum terverifikasi", "Periksa riwayat MultiWA sebelum menghubungi pasien. Pesan mungkin sudah diterima."];
    case "invalid_phone": return ["Nomor tidak valid", "Konfirmasikan nomor kepada pasien melalui saluran yang disepakati."];
    case "not_configured": return ["WhatsApp belum aktif", "Minta pemilik memeriksa pengaturan MultiWA klinik."];
    case "provider_rejected": return ["Ditolak MultiWA", "Periksa alasan penolakan di MultiWA dan pastikan nomor pasien benar."];
    default: return ["Pengiriman gagal", "Periksa koneksi dan riwayat MultiWA sebelum menghubungi pasien."];
  }
}

const sameViewer = (a: List, b: List) => a.viewer === b.viewer;

export function NotificationCenter({ data: initial, handlingMinutes }: { data: List; handlingMinutes: number }) {
  const router = useRouter();
  const [open, setOpen] = useState<Pick<Incident, "id" | "revision"> | null>(null);
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const endpoint = initial.history ? null : `/api/admin/notifications?filter=${initial.filter}&page=${initial.page}`
    + (initial.caseId ? "&case=" + initial.caseId : "");
  const { data, syncError, retry } = useDeskSync(initial, pending, endpoint, sameViewer);
  const { rows, history, filter, page, pageCount, total, timeZone } = data;
  const blocked = pending || !!syncError;
  const [expiredThrough, setExpiredThrough] = useState(0);

  // Use server time for the next handoff. Stop edits while we wait for a fresh revision.
  useEffect(() => {
    if (history || pending) return;
    const next = Math.min(...rows.flatMap(({ handler }) =>
      handler && !handler.expired ? [new Date(handler.expiresAt).getTime()] : []));
    if (!Number.isFinite(next)) return;
    const timeout = window.setTimeout(() => {
      setExpiredThrough(next);
      retry();
    }, Math.max(0, next - new Date(data.serverNow).getTime()));
    return () => window.clearTimeout(timeout);
  }, [data, history, rows, pending, retry]);

  const stale = open && !rows.some(row => row.id === open.id && row.revision === open.revision);
  const clock = new Intl.DateTimeFormat("id-ID", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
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

  function update(row: Incident, action: "claim" | "release" | "takeover" | "review", form?: FormData) {
    if (blocked || ((action === "review" || action === "release") &&
      (open?.id !== row.id || open.revision !== row.revision))) return;
    const current = { id: row.id, revision: row.revision };
    setError("");
    setNotice("");
    start(async () => {
      try {
        const ok = action === "review"
          ? await reviewNotification({ ...current, outcome: form?.get("outcome") })
          : await handleNotification({ ...current, action });
        setOpen(null);
        if (!ok) setError("Notifikasi sudah ditinjau atau berubah. Periksa daftar terbaru.");
        else if (action === "review") setNotice("Hasil tersimpan di Riwayat. Tidak ada pesan yang dikirim.");
        else if (action === "release") setNotice("Notifikasi kembali ke antrean dan bisa ditangani petugas lain.");
        if (!ok || action === "review") heading.current?.focus();
        router.refresh();
      } catch {
        setError("Perubahan belum dapat dipastikan. Periksa riwayat penanganan sebelum mencoba lagi.");
        router.refresh();
      }
    });
  }

  return <div className="nc-page ops-page wa-center">
    <header className="ops-header"><div>
      <h1 className="nc-title" ref={heading} tabIndex={-1}>Notifikasi WhatsApp</h1>
      <p>{history ? "Lihat hasil pemeriksaan dan pergantian petugas untuk setiap pesan."
        : <>Pilih <strong>Saya tangani</strong> sebelum menghubungi pasien. Setelah {handlingMinutes} menit, petugas lain bisa mengambil alih.</>}</p>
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
        <p className="wa-feedback" role="status">{notice || (!error && !stale && (initial.caseMissing || data.caseMissing)
          && "Notifikasi ini tidak lagi tersedia di antrean. Periksa Riwayat atau pilih notifikasi lain.")}</p>
        {syncError ? <div className="wa-feedback" role="alert">
          <span>{syncError}</span>
          <button type="button" onClick={retry}>Perbarui daftar</button>
        </div> : (error || stale) && <p className="wa-feedback" role="alert">
          {error || "Jadwal atau penanganan berubah. Tinjau daftar terbaru."}
        </p>}
        {!rows.length && <div className="ops-empty">
          <h2>{history ? "Belum ada hasil tinjauan" : "Tidak ada notifikasi yang perlu ditinjau"}</h2>
          <p>{filter !== "all" ? <Link className="ops-detail-trigger" href={href(history, "all")}>Lihat semua jenis notifikasi</Link>
            : history ? "Hasil pemeriksaan petugas akan muncul di sini." : "Pesan yang gagal atau belum terverifikasi akan muncul di sini."}</p>
        </div>}
        {rows.map(row => {
          const [why, next] = guidance(row);
          const { handler } = row;
          const expired = handler && (handler.expired || new Date(handler.expiresAt).getTime() <= expiredThrough);
          const mine = handler?.mine && !expired;
          const expanded = mine && open?.id === row.id && !stale;
          // The initial page uses React dates, while the polling response contains ISO strings.
          const visitAt = new Date(row.startTime);
          return <article id={"case-" + row.id} key={row.id} className="wa-item">
            <div className={row.reviewedAt ? "wa-line wa-reviewed" : "wa-line"}>
              <div className="wa-visit">
                <h2>{row.patient}</h2>
                <p><time dateTime={visitAt.toISOString()}>{date.format(visitAt)}</time> · {row.practitioner}</p>
                {!history && row.status === "CANCELLED" && <strong>Reservasi dibatalkan</strong>}
              </div>
              <div className="wa-message">
                <strong>{notificationLabel(row.kind)}</strong>
                <p>{why}</p>
              </div>
              {row.reviewedAt ? <div className="wa-result">
                <strong>{results.find(([key]) => key === row.outcome)?.[1]}</strong>
                <p>{row.actor} · {date.format(new Date(row.reviewedAt))}</p>
              </div> : <>
                <div className="wa-handler">
                  {handler ? <>
                    <strong>{expired ? "Terakhir ditangani" : "Ditangani"} {handler.mine ? "Anda" : handler.name}</strong>
                    <p>{expired ? "Waktu penanganan habis" : "Hingga " + clock.format(new Date(handler.expiresAt))}</p>
                  </> : <span>Belum ditangani</span>}
                </div>
                {mine ? <button type="button" disabled={blocked} className="wa-review"
                  aria-expanded={!!expanded} aria-controls={expanded ? row.id : undefined}
                  onClick={() => { setNotice(""); setError(""); setOpen(expanded ? null : { id: row.id, revision: row.revision }); }}>
                  {expanded ? "Tutup" : "Tinjau"}
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <path d="m3 6 5 5 5-5" />
                  </svg>
                </button> : (!handler || expired) && <button type="button" className="wa-review"
                  disabled={blocked || (!!expired && !handler?.expired)}
                  onClick={() => update(row, handler ? "takeover" : "claim")}>
                  {handler ? "Ambil alih" : "Saya tangani"}
                </button>}
              </>}
            </div>
            {row.events.length > 0 && <details className="wa-events">
              <summary>Riwayat penanganan</summary>
              <ol>
                {row.events.map(event => <li key={event.id}>
                  <time dateTime={new Date(event.at).toISOString()}>{date.format(new Date(event.at))}</time>
                  <span>{event.actor} {eventLabels[event.action]}</span>
                </li>)}
              </ol>
            </details>}
            {expanded && <form id={row.id} onSubmit={e => { e.preventDefault(); update(row, "review", new FormData(e.currentTarget)); }}>
              <p>{next}</p>
              <fieldset disabled={blocked}>
                <legend>Hasil pemeriksaan</legend>
                {results.filter(([value]) => row.canVerify || value !== "verified")
                  .map(([value, title]) => <label key={value}><input type="radio" name="outcome" value={value} required />{title}</label>)}
              </fieldset>
              <p>Menyimpan hasil tidak mengirim pesan atau mengubah status pengiriman.</p>
              <div className="wa-save">
                <button type="button" disabled={blocked} className="wa-handoff"
                  onClick={() => update(row, "release")}>Serahkan ke antrean</button>
                <button type="submit" disabled={blocked} className="ops-primary">Simpan hasil</button>
              </div>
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
