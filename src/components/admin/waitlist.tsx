"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { addToWaitlist, bookFromWaitlist, removeFromWaitlist, resolveWaitlistPhone, updateWaitlistContact, waitlistTimes } from "@/actions/waitlist";
import { useWaitlistSync, type Queue } from "./use-waitlist-sync";
import { OperationsDialog } from "./operations-dialog";

type Entry = Queue["entries"][number];
type Choice = { kind: "add" } | { kind: "remove" | "book" | "decline"; entry: Entry };
type ContactAction = "claim" | "wait" | "release";
const labels = {
  available: "Tersedia", queued: "Menunggu giliran", waiting: "Masih penuh",
  overlap: "Bentrok dengan penanganan lain",
  inactive: "Jadwal tidak tersedia", expired: "Sudah lewat", unknown: "Gagal memuat jadwal",
};
const headings = { add: "Tambah pasien", book: "Buat reservasi", remove: "Keluarkan pasien?", decline: "Konfirmasi penolakan" };
const submitLabels = { add: "Masukkan ke daftar", book: "Simpan reservasi", remove: "Keluarkan dari daftar", decline: "Catat penolakan" };
const submitted = {
  add: "Pasien masuk daftar tunggu.", book: "Reservasi sudah dibuat.", remove: "Pasien keluar dari daftar tunggu.",
  claim: "Anda menangani pasien ini. Hubungi pasien untuk memastikan jadwal dan biaya.",
  wait: "Status diperbarui. Periksa batas waktu penanganan sebelum mengonfirmasi.",
  release: "Penanganan dilepas. Urutan pasien tetap sama.",
  decline: "Penolakan dicatat. Pasien keluar dari antrean untuk jam ini.",
};
const disconnected = "Koneksi terputus. Perbarui daftar sebelum mencoba lagi.";
const expired = "Waktu penanganan habis. Periksa daftar terbaru sebelum menghubungi pasien.";

export function Waitlist({ data: initial }: { data: Queue }) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const { data, syncError, retry } = useWaitlistSync(initial, refreshing);
  const offline = !!syncError;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [notice, setNotice] = useState({ message: "", failed: false, handling: "" });
  const [expiredThrough, setExpiredThrough] = useState(0);
  const clockOffset = useRef(0);
  const calling = useRef(false);
  const serverTime = useCallback(() => Date.now() + clockOffset.current, []);
  const { entries, page, pageCount, past, total } = data;
  const href = (number: number) => "/admin/waitlist?page=" + number + (past ? "&past=1" : "");
  const relevant = !notice.handling || entries.some(entry => entry.id === notice.handling &&
    entry.state === "available" && entry.contact?.mine && entry.contact.expiresAt > expiredThrough);
  function refresh(message = "", failed = false, handling = "") {
    setChoice(null);
    setNotice({ message, failed, handling });
    startRefresh(() => router.refresh());
  }

  function contact(entry: Entry, action: ContactAction) {
    startRefresh(async () => {
      try {
        const result = await updateWaitlistContact({ entryId: entry.id, revision: entry.revision, action });
        if (result.success) refresh(submitted[action], false, action === "release" ? "" : entry.id);
        else refresh(result.error, true);
      } catch {
        refresh(disconnected, true);
      }
    });
  }

  function callPatient(entry: Entry, trigger: HTMLButtonElement) {
    if (calling.current || refreshing || offline || !entry.contact?.mine || entry.state !== "available") return;
    const { expiresAt } = entry.contact;
    if (serverTime() >= expiresAt) return refresh(expired, true);
    calling.current = true;
    startRefresh(async () => {
      try {
        // An operator can release the slot in another tab. Never cache an unmasked number.
        const result = await resolveWaitlistPhone({ entryId: entry.id, revision: entry.revision });
        if (!result.success) return refresh(result.error, true);
        if (!trigger.isConnected || document.hidden) return;
        if (serverTime() >= expiresAt) return refresh(expired, true);
        window.location.assign("tel:" + result.phone);
      } catch {
        refresh(disconnected, true);
      } finally {
        calling.current = false;
      }
    });
  }

  useEffect(() => {
    clockOffset.current = data.serverNow - Date.now();
  }, [data.serverNow]);

  // Hide expired contact data immediately, including on tabs whose timers were suspended.
  useEffect(() => {
    const next = Math.min(...entries.map(e => e.contact?.expiresAt ?? Infinity).filter(t => t > expiredThrough));
    if (!Number.isFinite(next)) return;
    function checkExpiry() {
      const now = serverTime();
      if (now < next) return;
      setExpiredThrough(now);
      setChoice(current => current && current.kind !== "add" && current.entry.contact &&
        current.entry.contact.expiresAt <= now ? null : current);
      setNotice({ message: expired, failed: true, handling: "" });
      if (!document.hidden && navigator.onLine) startRefresh(() => router.refresh());
    }
    const timer = window.setTimeout(checkExpiry, Math.max(0, next - serverTime()));
    document.addEventListener("visibilitychange", checkExpiry);
    window.addEventListener("pageshow", checkExpiry);
    window.addEventListener("focus", checkExpiry);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkExpiry);
      window.removeEventListener("pageshow", checkExpiry);
      window.removeEventListener("focus", checkExpiry);
    };
  }, [entries, expiredThrough, router, serverTime]);

  return <div className="nc-page ops-page waitlist">
    <header className="ops-header">
      <div>
        <h1 className="nc-title">Daftar tunggu</h1>
        <p>Pilih “Saya hubungi” sebelum menelepon pasien. Jadwal tetap terbuka sampai reservasi disimpan.</p>
      </div>
      <div className="waitlist-actions">
        <button className="ops-detail-trigger" disabled={refreshing} onClick={offline ? retry : () => refresh()}>
          {refreshing ? "Memeriksa…" : offline ? "Coba lagi" : "Perbarui"}
        </button>
        {!past && <button className="ops-primary" disabled={refreshing || offline || !data.services.length}
          onClick={() => setChoice({ kind: "add" })}>Tambah pasien</button>}
      </div>
    </header>
    {offline && <p role="alert" className="ops-notice danger">{syncError}</p>}
    {!offline && relevant && notice.message && <p className={notice.failed ? "ops-notice danger" : "ops-notice"}
      role={notice.failed ? "alert" : "status"}>{notice.message}</p>}
    {!past && !data.services.length && <p className="ops-notice">Belum ada layanan tatap muka yang aktif.</p>}
    <section className="ops-sheet" aria-label="Antrean pasien" aria-busy={refreshing}>
      <div className="ops-sheet-head">
        <h2>{past ? "Jadwal lewat" : "Jadwal mendatang"} <span className="ops-count">({total})</span></h2>
        <Link className="ops-detail-trigger" href={past ? "/admin/waitlist" : "/admin/waitlist?past=1"}>
          {past ? "Lihat mendatang" : "Lihat yang lewat"}
        </Link>
      </div>
      {!entries.length ? <div className="ops-empty">
        <strong>{past ? "Tidak ada jadwal yang lewat." : "Belum ada pasien yang menunggu."}</strong>
        {!past && <p>Pasien bisa masuk daftar tunggu saat jam pilihannya penuh.</p>}
      </div> : <ol>
        {entries.map(entry => <WaitlistRow key={entry.id} entry={entry} refreshing={refreshing || offline} onCall={callPatient}
          expiredThrough={expiredThrough} onContact={contact} onChoose={setChoice} />)}
      </ol>}
      {pageCount > 1 && <nav className="ops-booking-pages" aria-label="Halaman daftar tunggu">
        <span>Halaman {page} dari {pageCount}</span>
        {page > 1 && <Link rel="prev" href={href(page - 1)}>Sebelumnya</Link>}
        {page < pageCount && <Link rel="next" href={href(page + 1)}>Berikutnya</Link>}
      </nav>}
    </section>
    <section className="ops-sheet waitlist-history" aria-labelledby="waitlist-activity">
      <div className="ops-sheet-head"><h2 id="waitlist-activity">Aktivitas terbaru</h2></div>
      {!data.history.length ? <p className="ops-padded ops-inline-meta">Belum ada aktivitas daftar tunggu.</p> :
        <ol>{data.history.map(event => <li key={event.id}>
          <span>{event.when}</span>
          <div><strong>{event.label}</strong><span>{event.agent}</span></div>
          <div>Jadwal {event.slot}<span>{event.serviceName}</span></div>
        </li>)}</ol>}
    </section>
    {choice && <WaitlistDialog choice={choice} data={data} syncError={syncError} onCancel={() => setChoice(null)}
      onStale={message => refresh(message, true)}
      onSaved={() => refresh(submitted[choice.kind])} />}
  </div>;
}

function WaitlistRow({ entry, refreshing, expiredThrough, onCall, onContact, onChoose }: {
  entry: Entry; refreshing: boolean; expiredThrough: number;
  onCall: (entry: Entry, trigger: HTMLButtonElement) => void;
  onContact: (entry: Entry, action: ContactAction) => void; onChoose: (choice: Choice) => void;
}) {
  const { contact, state } = entry;
  const stale = contact && contact.expiresAt <= expiredThrough;
  const mine = contact?.mine && !contact.otherEntry && !stale;
  const available = state === "available";
  return <li id={"entry-" + entry.id} className="waitlist-row">
    <div className="waitlist-when"><strong>{entry.time}</strong><span>{entry.date}</span></div>
    <div><strong>{entry.patientName}</strong>
      <span>{entry.patientPhone}</span>
      <small>Masuk {entry.joined}</small>
      {available && mine && <button type="button" key={entry.revision} className="ops-detail-trigger"
        disabled={refreshing} onClick={event => {
          if (event.detail < 2) onCall(entry, event.currentTarget);
        }}>Telepon pasien</button>}
    </div>
    <div><strong>{entry.providerName}</strong><span>{entry.serviceName} · {entry.duration} menit</span></div>
    <div className="waitlist-status">
      <span className={"ops-pill " + (available && (!contact || mine) ? "good" : state === "unknown" || state === "overlap" ? "warn" : "")}>
        {labels[state]}
      </span>
      {available && !contact && <button className="ops-primary" disabled={refreshing} onClick={() => onContact(entry, "claim")}>
        {entry.takeover ? "Ambil alih" : "Saya hubungi"}
      </button>}
      {available && mine && <button className="ops-primary" disabled={refreshing}
        onClick={() => onChoose({ kind: "book", entry })}>Buat reservasi</button>}
      {available && contact?.otherEntry && !stale &&
        <small>Jadwal lain ditangani {contact.agent} hingga {contact.until}.</small>}
    </div>
    {!contact && <button className="waitlist-remove" aria-label={"Keluarkan " + entry.patientName} disabled={refreshing}
      onClick={() => onChoose({ kind: "remove", entry })}>Keluarkan</button>}
    {mine && <button className="ops-detail-trigger" disabled={refreshing}
      onClick={() => onContact(entry, "release")}>Lepaskan</button>}
    {contact && !contact.otherEntry && !stale && <div className="waitlist-handling">
      <div>
        <strong>{mine ? "Anda menangani · " + contact.agent : "Ditangani " + contact.agent}</strong>
        {contact.waiting && <span className="ops-pill warn">Menunggu jawaban</span>}
        <small>Mulai {contact.started} · Batas waktu {contact.until}</small>
      </div>
      {available && mine && <div className="waitlist-actions">
        {!contact.waiting && <button className="ops-detail-trigger" disabled={refreshing}
          onClick={() => onContact(entry, "wait")}>Menunggu jawaban</button>}
        <button className="waitlist-remove" disabled={refreshing}
          onClick={() => onChoose({ kind: "decline", entry })}>Pasien menolak</button>
      </div>}
    </div>}
  </li>;
}

function selectionChanged(choice: Choice, queue: Queue) {
  if (choice.kind === "add") return false;
  const old = choice.entry;
  const current = queue.entries.find(row => row.id === old.id);
  if (!current || current.revision !== old.revision) return true;
  if (choice.kind === "remove") return !!current.contact;
  if (!current.contact?.mine || current.state !== "available") return true;
  return current.price !== old.price || current.providerId !== old.providerId ||
    current.serviceName !== old.serviceName || current.providerName !== old.providerName ||
    current.duration !== old.duration || current.time !== old.time || current.date !== old.date;
}

function WaitlistDialog({ data, choice, syncError, onCancel, onSaved, onStale }: {
  data: Queue; choice: Choice; syncError: string; onCancel: () => void; onSaved: () => void; onStale: (message: string) => void;
}) {
  const offline = !!syncError;
  const [saving, startSaving] = useTransition();
  const [error, setError] = useState("");
  const [agreed, setAgreed] = useState(false);
  // A slot becoming free again must never revive a previously checked consent.
  const [stale, setStale] = useState(false);
  if (!stale && selectionChanged(choice, data)) setStale(true);
  const [serviceId, setServiceId] = useState("");
  const missingService = !!serviceId && !data.services.some(service => service.id === serviceId);
  const [date, setDate] = useState(data.today);
  const [time, setTime] = useState("");
  const [slots, setSlots] = useState<Awaited<ReturnType<typeof waitlistTimes>> | null>(null);
  const entry = choice.kind === "add" ? null : choice.entry;
  useEffect(() => {
    if (!serviceId || !date) return;
    let active = true;
    waitlistTimes(serviceId, date).then(result => {
      if (active) setSlots(result);
    }).catch(() => {
      if (active) setSlots({ success: false, error: "Gagal memuat jam. Pilih tanggal kembali." });
    });
    return () => { active = false; };
  }, [serviceId, date]);

  function clearTimes() {
    setTime("");
    setSlots(null);
    setError("");
  }
  const times = !missingService && slots?.success ? slots.times : [];
  const loading = serviceId && date && !slots;
  const title = headings[choice.kind];
  return <OperationsDialog label={title} onClose={onCancel}>
    <div className="ops-visit ops-transfer">
      <header><h2>{title}</h2></header>
      <section>
        <form onSubmit={event => {
          event.preventDefault();
          if (stale || offline || saving || missingService) return;
          const form = new FormData(event.currentTarget);
          setError("");
          startSaving(async () => {
            try {
              const result = choice.kind === "add"
                ? await addToWaitlist({ serviceTypeId: serviceId, date, startTime: time,
                  patientName: String(form.get("name")), patientPhone: String(form.get("phone")) })
                : choice.kind === "remove" ? await removeFromWaitlist(choice.entry.id, choice.entry.revision)
                : choice.kind === "decline" ? await updateWaitlistContact({
                  entryId: choice.entry.id, revision: choice.entry.revision, action: "decline",
                })
                : await bookFromWaitlist({ entryId: choice.entry.id, revision: choice.entry.revision, expectedPrice: choice.entry.price,
                  expectedServiceName: choice.entry.serviceName, expectedProviderName: choice.entry.providerName,
                  expectedDuration: choice.entry.duration, expectedProviderId: choice.entry.providerId, patientAgreed: agreed });
              if (result.success) onSaved();
              else if (choice.kind === "add") setError(result.error);
              else onStale(result.error);
            } catch {
              if (choice.kind === "add") setError(disconnected);
              else onStale(disconnected);
            }
          });
        }}>
          {choice.kind === "add" && <>
            <p>Pilih jam yang penuh untuk layanan tatap muka. Pasien belum mendapat reservasi.</p>
            <label className="ops-transfer-field">Nama pasien
              <input type="text" name="name" autoComplete="off" required minLength={2} maxLength={100} disabled={saving} />
            </label>
            <label className="ops-transfer-field">Nomor telepon
              <input type="tel" name="phone" autoComplete="off" required maxLength={32} disabled={saving} aria-describedby="wait-phone-hint" />
            </label>
            <small id="wait-phone-hint">Awali dengan 08 untuk Indonesia atau + dan kode negara untuk nomor luar negeri.</small>
            <label className="ops-transfer-field">Praktisi dan layanan
              <select value={serviceId} required disabled={saving} onChange={event => {
                setServiceId(event.target.value); clearTimes();
              }}>
                <option value="">Pilih layanan</option>
                {data.services.map(service => <option key={service.id} value={service.id}>{service.user.name} · {service.name}</option>)}
              </select>
            </label>
            <div className="ops-transfer-schedule">
              <label className="ops-transfer-field">Tanggal
                <input type="date" min={data.today} required value={date} disabled={saving}
                  onChange={event => { setDate(event.target.value); clearTimes(); }} />
              </label>
              <label className="ops-transfer-field">Jam yang penuh
                <select required value={time} disabled={saving || !times.length} onChange={event => setTime(event.target.value)}>
                  <option value="">{loading ? "Memuat…" : "Pilih jam"}</option>
                  {times.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>
            </div>
            {slots && !times.length && <p role="status">{slots.success ? "Tidak ada jam penuh pada tanggal ini." : slots.error}</p>}
          </>}
          {entry && <div className="waitlist-choice">
            <strong>{entry.patientName}</strong><p>{entry.patientPhone}</p>
            <p>{entry.date} · {entry.time}</p>
            <p>{entry.providerName} · {entry.serviceName} · {entry.duration} menit</p>
          </div>}
          {entry && choice.kind === "book" && <>
            <strong className="ops-transfer-payment">{entry.price > 0 ? "Bayar di kasir Rp" + entry.price.toLocaleString("id-ID") : "Gratis"}</strong>
            <label className="ops-transfer-consent">
              <input type="checkbox" checked={!stale && agreed} required disabled={saving || offline || stale} onChange={event => setAgreed(event.target.checked)} />
              Pasien menyetujui jadwal dan biaya ini.
            </label>
          </>}
          {choice.kind === "remove" && <p>Pasien akan kehilangan urutan antrean. Reservasi lain tetap berlaku.</p>}
          {choice.kind === "decline" && <p>Catat hanya jika pasien sudah menolak jam ini. Pasien akan keluar dari antrean ini dan giliran beralih ke pasien berikutnya.</p>}
          {(offline || stale || missingService || error) && <p role="alert" className="ops-notice danger">
            {syncError || (stale ? "Jadwal atau penanganan berubah. Tutup formulir dan periksa antrean terbaru."
              : missingService ? "Layanan tidak tersedia lagi. Pilih layanan lain." : error)}
          </p>}
          <div className="waitlist-actions">
            <button type="button" className="ops-detail-trigger" onClick={onCancel} disabled={saving}>Batal</button>
            <button type="submit" className="ops-primary" disabled={saving || offline || stale || missingService || (choice.kind === "add" && !time) || (choice.kind === "book" && !agreed)}>
              {saving ? "Menyimpan…" : submitLabels[choice.kind]}
            </button>
          </div>
        </form>
      </section>
    </div>
  </OperationsDialog>;
}
