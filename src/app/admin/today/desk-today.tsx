"use client";

import Link from "next/link";
import { useState } from "react";
import { OperationsDialog } from "@/components/admin/operations-dialog";
import { useDeskSync } from "@/components/admin/use-desk-sync";
import { formatRupiah } from "@/components/booking/payment-details";
import { cashierMethodLabel } from "@/lib/payment/receipt-report";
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

function paymentTask(v: TodaySnapshot["depositTasks"][number]) {
  if (v.state === "late" && v.refund) {
    const payment = v.fullPayment ? "Pembayaran penuh" : "DP Midtrans";
    return `Reservasi kedaluwarsa · ${payment} ${formatRupiah(v.refund.gross)} · Sisa pengembalian ${formatRupiah(v.refund.remaining)}`;
  }
  const cancelled = v.cancelledByClinic ? "Dibatalkan oleh klinik" : "Dibatalkan oleh pasien";
  if (v.refund) {
    const method = v.cashierMethod ? " · Kasir · " + cashierMethodLabel(v.cashierMethod) : "";
    return `${cancelled}${method} · Bruto ${formatRupiah(v.refund.gross)} · Sisa pengembalian ${formatRupiah(v.refund.remaining)}`;
  }
  if (v.state === "cancelled") return `${v.showDepositOnly ? "DP" : "Pembayaran"} ${formatRupiah(v.dpAmount)} · ${cancelled}`;
  const note = v.state === "cancelledPending" ? "belum tercatat · " + cancelled : depositNotes[v.state];
  return `DP ${formatRupiah(v.dpAmount)} ${note}`;
}

function paymentNote(v: TodaySnapshot["depositTasks"][number], owner: boolean) {
  if (v.state === "late" && v.refund) {
    const action = v.refund.remaining === 0 ? "Cocokkan bukti pengembalian" : "Periksa kuitansi Midtrans";
    return v.requestedByName ? `Ditandai oleh ${v.requestedByName} · ${action}` : action;
  }
  if (v.requestedByName !== null) return owner ? "Ditandai oleh " + v.requestedByName : "Menunggu pemilik";
  if (v.refund?.remaining === 0) return v.cashierMethod ? "Cocokkan bukti pengembalian" : "Cocokkan kedua kuitansi";
  return owner ? "Cek pembayaran di detail reservasi" : "Minta pemilik memeriksa pembayaran";
}

function followUps({ depositTasks, messages, openings, owner, timeZone, now }: TodaySnapshot, expanded = false) {
  const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone });
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return [
    ...messages.map(m => ({
      key: m.id, start: m.start, href: "/admin/notifications?case=" + m.id + "#case-" + m.id,
      title: m.reminder ? "Periksa pengingat WhatsApp" : "Periksa pesan WhatsApp",
      detail: (expanded ? day.format(m.start) + " · " : "") + m.patient + " · " + m.practitioner +
        (m.cancelled ? " · Dibatalkan" : ""), action: "Tinjau", mine: m.mine,
      note: m.expiresAt ? (m.mine ? "Anda tangani" : "Ditangani " + m.handler) +
        " hingga " + clock.format(m.expiresAt).replace(":", ".") + " · " + Math.ceil((m.expiresAt - now) / 60000) + " menit lagi"
        : m.expired ? "Perlu diambil alih" : "Belum ditangani",
    })),
    ...depositTasks.map(v => ({
      key: v.id, start: v.start, href: visitLink(v),
      title: v.state !== "pending" ? "Perlu pemeriksaan pemilik" :
        v.requestedByName !== null ? "Permintaan cek DP" : "Periksa status DP",
      detail: (v.today ? "" : day.format(v.start) + " · ") + v.patient + " · " + v.practitioner + " · " + paymentTask(v),
      action: "Buka detail", mine: false,
      note: paymentNote(v, owner),
    })),
    ...openings.map(o => ({
      key: o.entryId, start: o.start, href: queueLink(o),
      title: "Tawarkan jam kosong", detail: o.practitioner + " · " + o.service,
      note: o.waiting + " pasien menunggu", action: "Lihat antrean", mine: false,
    })),
  ].sort((a, b) => a.start - b.start);
}

export function DeskToday({ initial }: { initial: TodaySnapshot }) {
  const [pages, setPages] = useState<{ previous: number; upcoming: number } | null>(null);
  const openHandoff = () => setPages({ previous: 1, upcoming: 1 });
  const endpoint = "/api/admin/today" + (pages ? `?handoff=1&previous=${pages.previous}&upcoming=${pages.upcoming}` : "");
  const { data, syncError, retry } = useDeskSync(initial, false, endpoint, sameViewer, !!pages);
  const [filter, setFilter] = useState("");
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
  const total = tasks.length + data.otherCount;

  const calendarNotice = data.availabilityUnknown && <p className="today-note">Sebagian kalender belum bisa diperiksa. <Link href="/admin/waitlist" prefetch={false}>Periksa daftar tunggu</Link></p>;
  function taskList(rows: typeof tasks) {
    return <ul className="today-tasks">{rows.map(t => <li key={t.key}>
        {/* Native navigation applies :target to the exact case in the refreshed queue. */}
        <a href={t.href}>
          <strong>{time(t.start)} {t.title}</strong>
          <span>{t.detail}</span>
          <span className="today-task-action"><span>{t.note}</span><b>{t.action} <span aria-hidden="true">→</span></b></span>
        </a>
      </li>)}</ul>;
  }

  function handoffGroups() {
    if (!pages) return null;
    const { handoff, messages, dayStart, dayEnd } = data;
    const all = followUps({ ...data, messages: [...(handoff?.previous.items ?? []), ...messages,
      ...(handoff?.upcoming.items ?? [])] }, true);
    const periods = [
      ["previous", "Sebelumnya", all.filter(t => t.start < dayStart)],
      ["today", "Hari ini", all.filter(t => t.start >= dayStart && t.start < dayEnd)],
      ["upcoming", "Mendatang", all.filter(t => t.start >= dayEnd)],
    ] as const;
    return <>
      <p className="today-note" role="status">{total} tugas terbuka di seluruh klinik.
        {all.some(t => t.mine) && " Simpan hasil atau lepas penanganan Anda sebelum berganti sif."}
      </p>
      {calendarNotice}
      {!handoff && !syncError && <p className="today-note">Memeriksa WhatsApp untuk tanggal lain…</p>}
      {periods.map(([key, label, rows]) => {
        const group = key === "today" ? null : handoff?.[key];
        if (!rows.length) return null;
        const count = rows.length + (group ? group.total - group.items.length : 0);
        return <section key={key} className="shift-group" aria-labelledby={"shift-" + key}>
          <header><h3 id={"shift-" + key}>{label}</h3><span>{count} tugas</span></header>
          {group && group.pageCount > 1 && <nav aria-label={"WhatsApp · " + label}>
            <span>WhatsApp {group.page} dari {group.pageCount}</span>
            <button className="today-button" type="button" disabled={group.page === 1}
              onClick={() => setPages({ ...pages, [key]: group.page - 1 })}>Sebelumnya</button>
            <button className="today-button" type="button" disabled={group.page === group.pageCount}
              onClick={() => setPages({ ...pages, [key]: group.page + 1 })}>Berikutnya</button>
          </nav>}
          {taskList(rows)}
        </section>;
      })}
    </>;
  }

  return <div className="nc-page desk-today">
    <header className="nc-page-head">
      <div><h1 className="nc-title">Hari ini</h1>
        <p>{date.format(now)} · {time(now)} {zones[timeZone] ?? timeZone}</p>
      </div>
      <button type="button" className="today-button" aria-haspopup="dialog" onClick={openHandoff}>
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
        {calendarNotice}
        {data.otherCount > 0 && <button type="button" className="today-cross-day" aria-haspopup="dialog" onClick={openHandoff}>
          {data.otherCount} tugas WhatsApp di tanggal lain <span aria-hidden="true">→</span>
        </button>}
        {tasks.length ? taskList(tasks) : <p className="today-note">{data.availabilityUnknown
          ? "Tidak ada tugas lain yang tercatat." : "Tidak ada tindak lanjut untuk hari ini."}</p>}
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
    {pages && <OperationsDialog label="Serah terima" className="today-handoff" onClose={() => setPages(null)}>
      <header><h2>Serah terima</h2><button className="today-button" type="button" onClick={() => setPages(null)}>Tutup</button></header>
      {syncError && <p className="today-sync" role="status">{syncError} <button type="button" onClick={retry}>Coba lagi</button></p>}
      {handoffGroups()}
      <Link className="today-more" href="/admin/notifications?history=1" prefetch={false}>Riwayat notifikasi <span aria-hidden="true">→</span></Link>
    </OperationsDialog>}
  </div>;
}
