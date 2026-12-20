"use client";

import Link from "next/link";
import { useState } from "react";
import { OperationsDialog } from "@/components/admin/operations-dialog";
import { useDeskSync } from "@/components/admin/use-desk-sync";
import { formatRupiah } from "@/components/booking/payment-details";
import type { TodaySnapshot } from "@/lib/desk-today";

type Visit = TodaySnapshot["visits"][number];
const sameViewer = (a: TodaySnapshot, b: TodaySnapshot) => a.viewer === b.viewer;
const visitLink = (v: Pick<Visit, "id">) => "/admin/bookings?visit=" + encodeURIComponent(v.id);
const queueLink = (o: TodaySnapshot["openings"][number]) => "/admin/waitlist?page=" + o.page + "#entry-" + o.entryId;
const zones: Record<string, string> = { "Asia/Jakarta": "WIB", "Asia/Makassar": "WITA", "Asia/Jayapura": "WIT" };
const depositNotes = {
  pending: "belum tercatat",
  expired: "belum tercatat · Reservasi kedaluwarsa",
  late: "masuk terlambat",
  check: "perlu ditinjau",
};

function followUps({ depositTasks, messages, openings, owner, timeZone }: TodaySnapshot) {
  const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone });
  return [
    ...messages.map(m => ({
      key: m.id, start: m.start, href: "/admin/notifications?page=" + m.page + "#case-" + m.id,
      title: m.reminder ? "Periksa pengingat WhatsApp" : "Periksa pesan WhatsApp",
      detail: m.patient + " · " + m.practitioner + (m.cancelled ? " · Dibatalkan" : ""), action: "Tinjau", mine: m.mine,
      note: m.mine ? "Anda tangani" : m.handler ? "Ditangani " + m.handler : m.expired ? "Perlu diambil alih" : "Belum ditangani",
    })),
    ...depositTasks.map(v => ({
      key: v.id, start: v.start, href: visitLink(v),
      title: v.state !== "pending" ? "Perlu pemeriksaan pemilik" :
        v.requestedByName !== null ? "Permintaan cek DP" : "Periksa status DP",
      detail: (v.today ? "" : day.format(v.start) + " · ") + v.patient + " · " + v.practitioner +
        " · DP " + formatRupiah(v.dpAmount) + " " + depositNotes[v.state],
      action: "Buka detail", mine: false,
      note: v.requestedByName !== null ? (owner ? "Ditandai oleh " + v.requestedByName : "Menunggu pemilik")
        : owner ? "Cek pembayaran di detail reservasi" : "Minta pemilik memeriksa pembayaran",
    })),
    ...openings.map(o => ({
      key: o.entryId, start: o.start, href: queueLink(o),
      title: "Tawarkan jam kosong", detail: o.practitioner + " · " + o.service,
      note: o.waiting + " pasien menunggu", action: "Lihat antrean", mine: false,
    })),
  ].sort((a, b) => a.start - b.start);
}

export function DeskToday({ initial }: { initial: TodaySnapshot }) {
  const { data, syncError, retry } = useDeskSync(initial, false, "/api/admin/today", sameViewer);
  const [filter, setFilter] = useState("");
  const [handoff, setHandoff] = useState(false);
  const { timeZone, now, visits, openings } = data;
  const date = new Intl.DateTimeFormat("id-ID", { dateStyle: "full", timeZone });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const time = (at: number) => <time dateTime={new Date(at).toISOString()}>{clock.format(at).replace(":", ".")}</time>;
  const schedule = [...visits, ...openings].sort((a, b) => a.start - b.start);
  const providers = new Map(schedule.map(row => [row.practitionerId, row.practitioner]));
  const practitioner = providers.has(filter) ? filter : "";
  if (filter && !practitioner) setFilter("");
  const visible = schedule.filter(row => !practitioner || row.practitionerId === practitioner);
  const next = visits.find(v => v.end > now && (!practitioner || v.practitionerId === practitioner));
  const remaining = visible.filter(row => row !== next);
  const tasks = followUps(data);
  const mine = tasks.filter(t => t.mine).length;

  function taskList() {
    return <>
      {data.availabilityUnknown && <p className="today-note">Sebagian kalender belum bisa diperiksa. <Link href="/admin/waitlist" prefetch={false}>Periksa daftar tunggu</Link></p>}
      {tasks.length ? <ul className="today-tasks">{tasks.map(t => <li key={t.key}>
        {/* Native navigation applies :target to the exact case in the refreshed queue. */}
        <a href={t.href}>
          <strong>{time(t.start)} {t.title}</strong>
          <span>{t.detail}</span>
          <span className="today-task-action"><span>{t.note}</span><b>{t.action} <span aria-hidden="true">→</span></b></span>
        </a>
      </li>)}</ul> : <p className="today-note">{data.availabilityUnknown
        ? "Tidak ada tugas lain yang tercatat." : "Tidak ada tindak lanjut untuk hari ini."}</p>}
    </>;
  }

  return <div className="nc-page desk-today">
    <header className="nc-page-head">
      <div><h1 className="nc-title">Hari ini</h1>
        <p>{date.format(now)} · {time(now)} {zones[timeZone] ?? timeZone}</p>
      </div>
      <button type="button" className="today-button" aria-haspopup="dialog" onClick={() => setHandoff(true)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7h17l-4-4M21 17H4l4 4" /></svg>
        Serah terima
      </button>
    </header>
    {syncError && <p className="today-sync" role="status">{syncError} <button type="button" onClick={retry}>Coba lagi</button></p>}
    <div className="today-layout">
      {next && <section className="today-next">
        <header><h2>{next.start <= now ? "Kunjungan saat ini" : "Kunjungan berikutnya"}</h2>
          <span>{next.start <= now ? <>Hingga {time(next.end)}</> : Math.ceil((next.start - now) / 60000) + " menit lagi"}</span>
        </header>
        <Link href={visitLink(next)} prefetch={false}>
          {time(next.start)}
          <span><strong>{next.patient}</strong><span>{next.practitioner} · {next.service}</span>
            {next.status === "PENDING" && <span>{next.pendingDeposit ? "DP belum tercatat" : "Menunggu konfirmasi"}</span>}
          </span>
          <b>Buka detail</b>
        </Link>
      </section>}
      <section className="today-sheet today-follow">
        <header><h2>Tindak lanjut</h2><span>{tasks.length} terbuka</span></header>
        {practitioner && <p className="today-note">Tugas mencakup semua praktisi.</p>}
        {taskList()}
      </section>
      <section className="today-sheet today-agenda">
        <header><h2>Jadwal hari ini</h2>
          {providers.size > 1 && <select aria-label="Filter praktisi" value={practitioner} onChange={event => setFilter(event.target.value)}>
            <option value="">Semua praktisi</option>
            {[...providers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>}
        </header>
        {remaining.length ? <ol>{remaining.map(row => "patient" in row
          ? <li key={row.id}><Link href={visitLink(row)} prefetch={false}>
            {time(row.start)}
            <span><strong>{row.patient}</strong><span>{row.practitioner} · {row.service}</span></span>
            <b>{row.pendingDeposit ? "Periksa DP" : row.status === "PENDING" ? "Menunggu" : "Dikonfirmasi"}</b>
          </Link></li>
          : <li key={row.entryId} className="today-opening">
            <a href={queueLink(row)}>
              {time(row.start)}
              <span><strong>Jam kosong</strong><span>{row.practitioner} · {row.service}</span></span>
              <b>{row.waiting} menunggu</b>
            </a>
          </li>)}</ol> : <p className="today-note">{next ? "Tidak ada jadwal lain hari ini." : "Belum ada reservasi hari ini."}</p>}
        <Link className="today-more" href="/admin/bookings?day=today" prefetch={false}>Semua reservasi hari ini <span aria-hidden="true">→</span></Link>
      </section>
    </div>
    {handoff && <OperationsDialog label="Serah terima" className="today-handoff" onClose={() => setHandoff(false)}>
      <header><h2>Serah terima</h2><button className="today-button" type="button" onClick={() => setHandoff(false)}>Tutup</button></header>
      {syncError && <p className="today-sync" role="status">{syncError}</p>}
      <p className="today-note">{tasks.length} tugas terbuka di seluruh klinik.
        {data.depositTasks.some(v => !v.today) && " Termasuk permintaan cek DP untuk tanggal lain."}
        {mine > 0 && " Anda menangani " + mine + " notifikasi. Simpan hasil atau lepas penanganan sebelum berganti sif."}</p>
      {taskList()}
      <Link className="today-more" href="/admin/notifications?history=1" prefetch={false}>Riwayat notifikasi <span aria-hidden="true">→</span></Link>
    </OperationsDialog>}
  </div>;
}
